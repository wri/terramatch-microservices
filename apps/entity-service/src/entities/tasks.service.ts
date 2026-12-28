import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  Action,
  AuditStatus,
  Nursery,
  NurseryReport,
  ProjectReport,
  ProjectUser,
  Site,
  SiteReport,
  SrpReport,
  Task,
  TreeSpecies,
  User
} from "@terramatch-microservices/database/entities";
import { DocumentBuilder, ResourceBuilder } from "@terramatch-microservices/common/util";
import { EntitiesService } from "./entities.service";
import { ReportModel } from "@terramatch-microservices/database/constants/entities";
import { TMLogger } from "@terramatch-microservices/common/util/tm-logger";
import { TASK_SIDELOADS, TaskQueryDto, TaskSideload } from "./dto/task-query.dto";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { Attributes, Op } from "sequelize";
import { PolicyService } from "@terramatch-microservices/common";
import { APPROVED, PENDING_APPROVAL } from "@terramatch-microservices/database/constants/status";
import { laravelType } from "@terramatch-microservices/database/types/util";
import { ModelCtor } from "sequelize-typescript";
import { TaskUpdateAttributes } from "./dto/task-update.dto";
import { filter, groupBy, uniq } from "lodash";
import { TaskFullDto, TaskLightDto } from "@terramatch-microservices/common/dto/task.dto";
import { isNotNull } from "@terramatch-microservices/database/types/array";
import { filteredTasksSubquery, reportNeedsAction } from "./report-filters";

const FILTER_PROPS = {
  status: "status",
  frameworkKey: "$project.framework_key$",
  projectUuid: "$project.uuid$"
};

const getNeedsActionCount = ({ projectReport, siteReports, nurseryReports }: Task) =>
  [projectReport, ...(siteReports ?? []), ...(nurseryReports ?? [])].filter(isNotNull).filter(reportNeedsAction).length;

@Injectable()
export class TasksService {
  private logger = new TMLogger(TasksService.name);

  constructor(
    private readonly entitiesService: EntitiesService,
    private readonly policyService: PolicyService
  ) {}

  async getTasks(query: TaskQueryDto) {
    let { projectUuid } = query;
    const { siteUuid, nurseryUuid } = query;
    if ([projectUuid, siteUuid, nurseryUuid].filter(isNotNull).length > 1) {
      throw new BadRequestException("Only one of projectUuid, siteUuid and nurseryUuid may be provided");
    }

    if (siteUuid != null) {
      projectUuid = (
        await Site.findOne({ where: { uuid: siteUuid }, include: [{ association: "project", attributes: ["uuid"] }] })
      )?.projectUuid;
    } else if (nurseryUuid != null) {
      projectUuid = (
        await Nursery.findOne({
          where: { uuid: nurseryUuid },
          include: [{ association: "project", attributes: ["uuid"] }]
        })
      )?.projectUuid;
    }

    const builder = PaginatedQueryBuilder.forNumberPage(Task, query.page, [
      // required: true avoids loading tasks attached to deleted projects or orgs
      { association: "organisation", attributes: ["name"], required: true },
      // Project framework key is required for the policy (see task.policy.ts `frameworkKey` checks,
      // and the `get frameworkKey` method in task.entity.ts
      { association: "project", attributes: ["uuid", "name", "frameworkKey"], required: true }
    ]);

    const permissions = this.policyService.permissions;
    const frameworkPermissions = permissions
      ?.filter(name => name.startsWith("framework-"))
      ?.map(name => name.substring("framework-".length) as string);
    if (frameworkPermissions?.length > 0) {
      builder.where({ "$project.framework_key$": { [Op.in]: frameworkPermissions } });
    } else {
      if (projectUuid == null) {
        const userId = this.policyService.userId;
        if (userId == null) throw new BadRequestException("Cannot get tasks without a user");
        // non-admin users should typically be filtering on a project, but to cover our bases,
        // return all tasks they have direct access to if they aren't.
        if (permissions?.includes("manage-own")) {
          builder.where({ projectId: { [Op.in]: ProjectUser.userProjectsSubquery(userId) } });
        } else if (permissions?.includes("projects-manage")) {
          builder.where({ projectId: { [Op.in]: ProjectUser.projectsManageSubquery(userId) } });
        }
      }

      if (query.sort == null) {
        // For non-admins, the default sort is dueAt descending
        builder.order([["dueAt", "DESC"]]);
      }
    }

    for (const [filterProp, sqlProp] of Object.entries(FILTER_PROPS) as [keyof typeof FILTER_PROPS, string][]) {
      if (filterProp === "projectUuid" && projectUuid != null) {
        // In this case we have to use our local projectUuid that might have been calculated from a
        // siteUuid or nurseryUuid query param.
        builder.where({ [sqlProp]: projectUuid });
      } else if (query[filterProp] != null) {
        builder.where({ [sqlProp]: query[filterProp] });
      }
    }

    if (query.needsAction === true) {
      const reportFilter = this.entitiesService.reportFilter({ needsAction: true });
      if (reportFilter == null) return { tasks: [], total: 0 };
      builder.where({ id: { [Op.in]: filteredTasksSubquery(reportFilter).literal } });
    }

    if (query.sort?.field != null) {
      if (["dueAt", "updatedAt", "status"].includes(query.sort.field)) {
        builder.order([[query.sort.field, query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field === "organisationName") {
        builder.order([["organisation", "name", query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field === "projectName") {
        builder.order([["project", "name", query.sort.direction ?? "ASC"]]);
      }
    }

    return { tasks: await builder.execute(), total: await builder.paginationTotal() };
  }

  async getTask(uuid: string) {
    const task = await Task.findOne({
      where: { uuid },
      include: [
        { association: "organisation", attributes: ["name"], required: true },
        // Project framework key is required for the policy (see task.policy.ts `frameworkKey` checks,
        // and the `get frameworkKey` method in task.entity.ts
        { association: "project", attributes: ["uuid", "name", "frameworkKey"], required: true }
      ]
    });
    if (task == null) throw new NotFoundException();

    return task;
  }

  async addLightTaskDto(document: DocumentBuilder, task: Task, sideloads: TaskSideload[]) {
    await this.loadReports([task]);
    const needsActionCount = getNeedsActionCount(task);
    const resource = document.addData(task.uuid, new TaskLightDto(task, { needsActionCount }));
    await this.sideloadReports(document, resource, task, uniq(sideloads));

    return document;
  }

  async addFullTaskDto(document: DocumentBuilder, task: Task) {
    const treesPlantedCount =
      (await TreeSpecies.visible()
        .collection("tree-planted")
        .siteReports(SiteReport.approvedIdsForTaskSubquery(task.id))
        .sum("amount")) ?? 0;

    await this.loadReports([task]);
    const needsActionCount = getNeedsActionCount(task);
    const taskResource = document.addData(task.uuid, new TaskFullDto(task, { treesPlantedCount, needsActionCount }));
    await this.sideloadReports(document, taskResource, task);

    return document;
  }

  async submitForApproval(task: Task) {
    if (task.status === "pending-approval") return;

    if (!task.statusCanBe("pending-approval")) {
      throw new BadRequestException('Task cannot transition to "pending-approval" status.');
    }

    await this.loadReports([task]);

    // First, make sure all the reports are either complete or are completable
    const reports: ReportModel[] = [...(task.siteReports ?? []), ...(task.nurseryReports ?? [])];
    if (task.projectReport != null) reports.unshift(task.projectReport);
    if (reports.find(report => !report.isCompletable) != null) {
      throw new BadRequestException("Task is not submittable due to incomplete reports");
    }

    // Then, ensure all reports are in a complete state. This is done after checking all reports to avoid
    // submitting a report if other reports in the task aren't yet submittable.
    for (const report of reports) {
      if (report.isComplete) continue;

      if (report.completion === 0 && !(report instanceof ProjectReport)) {
        report.nothingToReport = true;
      } else {
        report.completion = 100;
      }

      if (report.submittedAt == null) {
        report.submittedAt = new Date();
      }

      report.status = PENDING_APPROVAL;
      await Action.destroy({ where: { targetableType: laravelType(report), targetableId: report.id } });
      await report.save();
    }

    task.status = PENDING_APPROVAL;
  }

  async approveBulkReports(
    { siteReportApprovalUuids, nurseryReportApprovalUuids, feedback }: TaskUpdateAttributes,
    task: Task
  ): Promise<void> {
    const user = await User.findOne({
      where: { id: this.entitiesService.userId },
      attributes: ["id", "firstName", "lastName", "emailAddress"]
    });
    const taskId = task.id;

    const siteReportStatuses = await this.updateReportsStatus(
      SiteReport,
      siteReportApprovalUuids ?? [],
      APPROVED,
      taskId
    );
    const nurseryReportStatuses = await this.updateReportsStatus(
      NurseryReport,
      nurseryReportApprovalUuids ?? [],
      APPROVED,
      taskId
    );

    await this.loadReports([task]);

    const siteReports = filter(
      (siteReportApprovalUuids ?? []).map(uuid => task.siteReports?.find(siteReport => siteReport.uuid === uuid))
    ) as SiteReport[];
    const nurseryReports = filter(
      (nurseryReportApprovalUuids ?? []).map(uuid =>
        task.nurseryReports?.find(nurseryReport => nurseryReport.uuid === uuid)
      )
    ) as NurseryReport[];

    const auditStatusRecords = [
      ...this.createAuditStatusRecords(siteReports, siteReportStatuses, user, feedback ?? ""),
      ...this.createAuditStatusRecords(nurseryReports, nurseryReportStatuses, user, feedback ?? "")
    ] as Array<Attributes<AuditStatus>>;

    if (auditStatusRecords.length > 0) {
      await AuditStatus.bulkCreate(auditStatusRecords);
    }
  }

  async nothingToReportBulk(
    { siteReportNothingToReportUuids, nurseryReportNothingToReportUuids }: TaskUpdateAttributes,
    task: Task
  ) {
    await this.loadReports([task]);

    const siteReports = filter(
      (siteReportNothingToReportUuids ?? []).map(uuid => task.siteReports?.find(siteReport => siteReport.uuid === uuid))
    ) as SiteReport[];
    const nurseryReports = filter(
      (nurseryReportNothingToReportUuids ?? []).map(uuid =>
        task.nurseryReports?.find(nurseryReport => nurseryReport.uuid === uuid)
      )
    ) as NurseryReport[];

    // These need to all be processed individually so that the state machine checks trigger, as well
    // as follow on status events
    await Promise.all(
      [...siteReports, ...nurseryReports].map(async report => {
        if (report.nothingToReport) return;

        report.nothingToReport = true;
        report.status = "pending-approval";
        if (report.submittedAt == null) {
          report.completion = 100;
          report.submittedAt = new Date();
        }

        await report.save();
      })
    );
  }

  async loadReports(tasks: Task[]) {
    const unloadedTasks = tasks.filter(({ projectReport }) => projectReport == null);
    if (unloadedTasks.length === 0) return;

    const taskIds = unloadedTasks.map(({ id }) => id);
    for (const entityType of ["projectReports", "siteReports", "nurseryReports", "srpReports"] as const) {
      const processor = this.entitiesService.createEntityProcessor(entityType);
      const { models } = await processor.findMany({ taskIds });
      const byTask = groupBy(models, "taskId");
      for (const task of unloadedTasks) {
        const modelsForTask = byTask[task.id];
        if (modelsForTask == null) continue;

        if (entityType === "projectReports") {
          if (modelsForTask.length > 0) this.logger.error(`More than one project report found for task ${task.id}`);
          task.projectReport = modelsForTask[0] as ProjectReport;
        } else {
          task[entityType] = modelsForTask as NurseryReport[] & SiteReport[] & SrpReport[];
        }
      }
    }
  }

  private async sideloadReports(
    document: DocumentBuilder,
    taskResource: ResourceBuilder,
    task: Task,
    sideloadTypes?: TaskSideload[]
  ) {
    const getRelations = async (entityType: TaskSideload) => {
      const relations: { id: string; type: string }[] = [];
      const reports = ((entityType === "projectReports" ? [task.projectReport] : task[entityType]) ?? []).filter(
        isNotNull
      );

      if (sideloadTypes == null || sideloadTypes.includes(entityType)) {
        const processor = this.entitiesService.createEntityProcessor(entityType);
        for (const report of reports) {
          const { id, dto } = await processor.getLightDto(report);
          relations.push(document.addData(id, dto));
        }
      } else {
        // If the request doesn't ask for this sideload type, don't generate the DTO and add it to the
        // document. We do still want the list of relations to be sent to the client though.
        for (const report of reports) {
          relations.push({ id: report.uuid, type: entityType });
        }
      }

      return relations;
    };

    for (const entityType of TASK_SIDELOADS) {
      for (const relation of await getRelations(entityType)) {
        if (entityType === "projectReports") {
          taskResource.relateTo("projectReport", relation);
        } else {
          taskResource.relateTo(entityType, relation, { forceMultiple: true });
        }
      }
    }
  }

  /** Returns the status each report had before the update, by report id. */
  private async updateReportsStatus<T extends ReportModel>(
    modelClass: ModelCtor<T>,
    uuids: string[],
    status: string,
    taskId: number
  ): Promise<Map<number, string>> {
    if (uuids.length === 0) return new Map();

    const where = { uuid: { [Op.in]: uuids }, taskId };
    const previousReports = (await modelClass.findAll({ where, attributes: ["id", "status"] })) as ReportModel[];
    await modelClass.update({ status: status }, { where });
    return new Map(previousReports.map(({ id, status }) => [id, status]));
  }

  private createAuditStatusRecords(
    reports: ReportModel[],
    previousStatuses: Map<number, string>,
    user: User | null,
    feedback: string | null
  ): Array<Partial<AuditStatus>> {
    return reports.map(report => ({
      auditableType: laravelType(report),
      auditableId: report.id,
      userId: user?.id ?? null,
      createdBy: user?.emailAddress ?? null,
      firstName: user?.firstName ?? null,
      lastName: user?.lastName ?? null,
      status: APPROVED,
      oldStatus: previousStatuses.get(report.id) ?? null,
      newStatus: APPROVED,
      comment: feedback ?? null
    }));
  }
}
