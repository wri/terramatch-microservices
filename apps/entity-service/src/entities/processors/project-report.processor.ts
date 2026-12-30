import { Response } from "express";
import { ProjectReport } from "@terramatch-microservices/database/entities/project-report.entity";
import { ExportAllOptions, ReportProcessor, FuzzySearchMatch, matchingFuzzyNames } from "./entity-processor";
import { ProjectReportFullDto, ProjectReportLightDto, ProjectReportMedia } from "../dto/project-report.dto";
import { EntityQueryDto, SideloadType } from "../dto/entity-query.dto";
import { Includeable, Op, WhereOptions } from "sequelize";
import { BadRequestException, InternalServerErrorException, NotFoundException } from "@nestjs/common";
import { FrameworkKey } from "@terramatch-microservices/database/constants/framework";
import {
  Media,
  NurseryReport,
  Project,
  ProjectUser,
  Seeding,
  SiteReport,
  Tracking,
  TrackingEntry,
  TreeSpecies
} from "@terramatch-microservices/database/entities";
import { ProcessableAssociation, ProgressTick } from "../entities.service";
import { DocumentBuilder } from "@terramatch-microservices/common/util";
import { ReportUpdateAttributes } from "../dto/entity-update.dto";
import { Literal } from "sequelize/types/utils";
import {
  DIRECT_OTHER,
  INDIRECT_OTHER,
  PAID_OTHER,
  VOLUNTEER_OTHER
} from "@terramatch-microservices/database/constants/demographic-collections";
import { Dictionary } from "lodash";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { Subquery } from "@terramatch-microservices/database/util/subquery.builder";
import { Archiver } from "archiver";
import { isoForFilename, normalizedFileName, timestampFileName } from "@terramatch-microservices/common/util/fileNames";
import { ServerResponse } from "node:http";
import { escapeLikeTerm, FUZZY_SEARCH_LIMIT } from "@terramatch-microservices/common/util/fuzzy-search-query.builder";

const SUPPORTED_ASSOCIATIONS: ProcessableAssociation[] = ["trackings", "seedings", "treeSpecies"];

const SIMPLE_FILTERS: (keyof EntityQueryDto)[] = [
  "status",
  "updateRequestStatus",
  "frameworkKey",
  "organisationUuid",
  "projectUuid"
];

const ASSOCIATION_FIELD_MAP = {
  organisationUuid: "$project.organisation.uuid$",
  projectUuid: "$project.uuid$"
};

function resolvePlantingStatus(
  plantingStatus: string | null | undefined,
  landscapeCommunityContribution: string | null | undefined,
  communityProgress: string | null | undefined
) {
  if (plantingStatus != null) return plantingStatus;

  const candidate = landscapeCommunityContribution ?? communityProgress;
  if (candidate == null) return null;
  const normalized = candidate.trim().toLowerCase();
  if (["yes", "true", "completed"].includes(normalized)) return "completed";
  return null;
}

const PD_CSV_COLUMNS: Dictionary<string> = {
  organisationReadableType: "organization-readable_type",
  organisationName: "organization-name",
  projectName: "project_name",
  status: "status",
  updateRequestStatus: "update_request_status",
  dueAt: "due_date",
  createdAt: "created_at",
  updatedAt: "updated_at"
};

const ADMIN_CSV_COLUMNS: Dictionary<string> = {
  id: "id",
  uuid: "uuid",
  organisationReadableType: "organization-readable_type",
  organisationName: "organization-name",
  projectName: "project_name",
  status: "status",
  updateRequestStatus: "update_request_status",
  dueAt: "due_date",
  createdAt: "created_at",
  updatedAt: "updated_at",
  projectExportId: "project_id",
  projectUuid: "project_uuid"
};

const CSV_EXPORT_INCLUDES: Includeable[] = [
  {
    association: "project",
    attributes: ["name", "id", "uuid", "ppcExternalId"],
    include: [{ association: "organisation", attributes: ["name", "type"] }]
  }
];

const CSV_ATTRIBUTES = ["id", "uuid", "projectId", "status", "updateRequestStatus", "createdAt", "updatedAt", "dueAt"];

export class ProjectReportProcessor extends ReportProcessor<
  ProjectReport,
  ProjectReportLightDto,
  ProjectReportFullDto,
  ReportUpdateAttributes
> {
  async fuzzySearchMatches(search: string, projectUuid?: string): Promise<FuzzySearchMatch[]> {
    const accessWhere = this.fuzzySearchAccessWhere();
    if (accessWhere == null) return [];

    // Matches the same fields as the index search: the report's title, its project and the project's organisation.
    const term = `%${escapeLikeTerm(search)}%`;
    const reports = await ProjectReport.findAll({
      where: {
        [Op.and]: [
          accessWhere,
          ...(projectUuid == null ? [] : [{ "$project.uuid$": projectUuid }]),
          {
            [Op.or]: [
              { title: { [Op.like]: term } },
              { "$project.name$": { [Op.like]: term } },
              { "$project.organisation.name$": { [Op.like]: term } }
            ]
          }
        ]
      },
      attributes: ["uuid", "title"],
      include: [
        {
          association: "project",
          attributes: ["uuid", "name"],
          include: [{ association: "organisation", attributes: ["uuid", "name"] }]
        }
      ],
      limit: FUZZY_SEARCH_LIMIT
    });
    return matchingFuzzyNames(
      search,
      reports.flatMap(report => [
        { uuid: report.uuid, name: report.title },
        report.project,
        report.project?.organisation
      ])
    );
  }

  /** Limits a fuzzy search to the project reports the current user may read, based on their permissions. */
  private fuzzySearchAccessWhere(): WhereOptions<ProjectReport> | undefined {
    const permissions = this.entitiesService.permissions;
    const frameworkPermissions =
      permissions
        ?.filter(name => name.startsWith("framework-"))
        .map(name => name.substring("framework-".length) as FrameworkKey) ?? [];
    if (frameworkPermissions.length > 0) {
      return { frameworkKey: { [Op.in]: frameworkPermissions } };
    } else if (permissions?.includes("manage-own")) {
      return { projectId: { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) } };
    } else if (permissions?.includes("projects-manage")) {
      return { projectId: { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) } };
    }
  }

  readonly LIGHT_DTO = ProjectReportLightDto;
  readonly FULL_DTO = ProjectReportFullDto;

  async findOne(uuid: string) {
    return await ProjectReport.findOne({
      where: { uuid },
      include: [
        {
          association: "project",
          attributes: ["uuid", "name", "country", "cohort", "frameworkKey"],
          include: [{ association: "organisation", attributes: ["uuid", "name"] }]
        },
        { association: "user", attributes: ["uuid", "firstName", "lastName"] },
        { association: "createdByUser", attributes: ["id", "uuid", "firstName", "lastName"] },
        { association: "task", attributes: ["uuid"] }
      ]
    });
  }

  async findMany(query: EntityQueryDto) {
    const projectAssociation: Includeable = {
      association: "project",
      attributes: ["uuid", "name"],
      include: [{ association: "organisation", attributes: ["uuid", "name"] }]
    };
    const associations = [projectAssociation];
    const builder = await this.entitiesService.buildQuery(ProjectReport, query, associations);
    if (query.sort?.field != null) {
      if (
        ["title", "status", "updateRequestStatus", "createdAt", "dueAt", "updatedAt", "submittedAt"].includes(
          query.sort.field
        )
      ) {
        builder.order([[query.sort.field, query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field === "projectName") {
        builder.order([["project", "name", query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field === "organisationName") {
        builder.order([["project", "organisation", "name", query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field !== "id") {
        throw new BadRequestException(`Invalid sort field: ${query.sort.field}`);
      }
    }

    const permissions = this.entitiesService.permissions;
    const frameworkPermissions =
      permissions
        ?.filter(name => name.startsWith("framework-"))
        .map(name => name.substring("framework-".length) as FrameworkKey) ?? [];
    if (frameworkPermissions.length > 0) {
      builder.where({ frameworkKey: { [Op.in]: frameworkPermissions } });
    } else if (permissions?.includes("manage-own")) {
      builder.where({
        projectId: { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) }
      });
    } else if (permissions?.includes("projects-manage")) {
      builder.where({
        projectId: { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) }
      });
    }

    for (const term of SIMPLE_FILTERS) {
      if (query[term] != null) {
        const field = ASSOCIATION_FIELD_MAP[term as keyof typeof ASSOCIATION_FIELD_MAP] ?? term;
        builder.where({ [field]: query[term] });
      }
    }

    if (query.country != null) {
      builder.where({ projectId: { [Op.in]: Project.forCountry(query.country) } });
    }
    if (query.cohort != null && query.cohort.length > 0) {
      builder.where({ projectId: { [Op.in]: Project.forCohort(query.cohort) } });
    }

    if (query.taskIds != null && query.taskIds.length > 0) {
      builder.where({ taskId: query.taskIds });
    }

    if (query.search != null) {
      builder.where({
        [Op.or]: [
          { title: { [Op.like]: `%${query.search}%` } },
          { "$project.name$": { [Op.like]: `%${query.search}%` } },
          { "$project.organisation.name$": { [Op.like]: `%${query.search}%` } }
        ]
      });
    }

    if (query.projectUuid != null) {
      const project = await Project.findOne({ where: { uuid: query.projectUuid }, attributes: ["id"] });
      if (project == null) {
        throw new BadRequestException(`Project with uuid ${query.projectUuid} not found`);
      }
      builder.where({ projectId: project.id });
    }

    return { models: await builder.execute(), paginationTotal: await builder.paginationTotal() };
  }

  async processSideload(document: DocumentBuilder, model: ProjectReport, entity: SideloadType): Promise<void> {
    if (SUPPORTED_ASSOCIATIONS.includes(entity as ProcessableAssociation)) {
      const processor = this.entitiesService.createAssociationProcessor(
        "projectReports",
        model.uuid,
        entity as ProcessableAssociation
      );
      await processor.addDtos(document);
    } else {
      throw new BadRequestException(`Project reports only support sideloading: ${SUPPORTED_ASSOCIATIONS.join(", ")}`);
    }
  }

  async getFullDto(projectReport: ProjectReport) {
    const reportTitle = await this.getReportTitle(projectReport);
    const plantingStatus = resolvePlantingStatus(
      projectReport.plantingStatus,
      projectReport.landscapeCommunityContribution,
      projectReport.communityProgress
    );

    const dto = new ProjectReportFullDto(projectReport, {
      analyticsFrameworkKey: projectReport.frameworkKey ?? projectReport.project?.frameworkKey ?? null,
      cohort: projectReport.project?.cohort ?? null,
      ...(await this.getFeedback(projectReport)),
      ...(await this.getTaskDependentAggregates(projectReport.id, projectReport.taskId)),
      ...(await this.getDemographicDescriptions(projectReport)),
      reportTitle,
      seedlingsGrown: await this.getSeedlingsGrown(projectReport),
      ...(this.entitiesService.mapMediaCollection(
        await Media.for(projectReport).findAll(),
        ProjectReport.MEDIA,
        "projectReports",
        projectReport.uuid
      ) as ProjectReportMedia)
    });
    dto.plantingStatus = plantingStatus;

    await this.entitiesService.removeHiddenValues(projectReport, dto);
    if (dto.plantingStatus == null) {
      dto.plantingStatus = resolvePlantingStatus(
        projectReport.plantingStatus,
        projectReport.landscapeCommunityContribution,
        projectReport.communityProgress
      );
    }
    if (
      dto.landscapeCommunityContribution == null &&
      dto.plantingStatus === "completed" &&
      projectReport.plantingStatus === "completed"
    ) {
      dto.landscapeCommunityContribution = "completed";
    }

    return { id: projectReport.uuid, dto };
  }

  async getTaskDependentAggregates(projectReportId: number, taskId: number | null) {
    if (taskId == null) {
      return {
        seedsPlantedCount: 0,
        treesPlantedCount: 0,
        regeneratedTreesCount: 0,
        treesRegeneratingSpeciesCount: 0,
        nonTreeTotal: 0,
        taskTotalWorkdays: 0,
        siteReportsCount: 0,
        nurseryReportsCount: 0
      };
    }

    const siteReportsIdsTask = SiteReport.approvedIdsForTaskSubquery(taskId);
    return {
      seedsPlantedCount: (await Seeding.visible().siteReports(siteReportsIdsTask).sum("amount")) ?? 0,
      treesPlantedCount:
        (await TreeSpecies.visible().collection("tree-planted").siteReports(siteReportsIdsTask).sum("amount")) ?? 0,
      regeneratedTreesCount: await SiteReport.approved().task(taskId).sum("numTreesRegenerating"),
      treesRegeneratingSpeciesCount:
        (await TreeSpecies.visible().collection("anr").siteReports(siteReportsIdsTask).sum("amount")) ?? 0,
      nonTreeTotal: (await Seeding.visible().siteReports(siteReportsIdsTask).sum("amount")) ?? 0,
      taskTotalWorkdays: await this.getTaskTotalWorkdays(projectReportId, siteReportsIdsTask),
      siteReportsCount: await SiteReport.task(taskId).count(),
      nurseryReportsCount: await NurseryReport.task(taskId).count()
    };
  }

  async getLightDto(projectReport: ProjectReport) {
    return { id: projectReport.uuid, dto: new ProjectReportLightDto(projectReport) };
  }

  async export(uuid: string, target: Response | Archiver) {
    const report = await ProjectReport.findOne({ where: { uuid }, include: CSV_EXPORT_INCLUDES });
    if (report == null) throw new NotFoundException();
    if (report.frameworkKey == null) throw new InternalServerErrorException("Cannot export without a framework key");

    const reportLabel = await this.entitiesService.localizeText("Project Report");
    const fileName = timestampFileName(`${report.projectName} - ${reportLabel}`);
    await this.exportReports(report.frameworkKey, target, [report], fileName);
  }

  async exportAll({ target, frameworkKey, projectUuid, fileNamePrefix, uuids }: ExportAllOptions = {}) {
    if (uuids != null && uuids.length > 0) {
      const reports = await ProjectReport.findAll({
        where: { uuid: { [Op.in]: uuids } },
        include: CSV_EXPORT_INCLUDES
      });
      if (reports.length === 0) return;
      await this.entitiesService.authorize("read", reports);
      frameworkKey ??= reports.find(report => report.frameworkKey != null)?.frameworkKey ?? undefined;
      if (frameworkKey == null) throw new InternalServerErrorException("Framework key not found");
      const reportsLabel = await this.entitiesService.localizeText("project reports");
      await this.exportReports(
        frameworkKey,
        target,
        reports,
        fileNamePrefix == null ? undefined : normalizedFileName(`${fileNamePrefix} - ${reportsLabel}`)
      );
      return;
    }

    if (frameworkKey == null && projectUuid != null) {
      frameworkKey =
        (await Project.findOne({ where: { uuid: projectUuid }, attributes: ["frameworkKey"] }))?.frameworkKey ??
        undefined;
    }
    if (frameworkKey == null) throw new InternalServerErrorException("Framework key not found");

    const where: WhereOptions<ProjectReport> = {};
    if (projectUuid != null) {
      where["$project.uuid$"] = projectUuid;
    } else {
      const permissions = this.entitiesService.permissions;
      where.frameworkKey = frameworkKey;
      where["$project.is_test$"] = false;
      if (permissions?.includes("manage-own")) {
        where["projectId"] = { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) };
      } else if (permissions?.includes("projects-manage")) {
        where["projectId"] = { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) };
      }
    }

    const reportsLabel = await this.entitiesService.localizeText("project reports");
    await this.exportReports(
      frameworkKey,
      target,
      new PaginatedQueryBuilder(ProjectReport, 10, CSV_EXPORT_INCLUDES).where(where),
      fileNamePrefix == null ? undefined : normalizedFileName(`${fileNamePrefix} - ${reportsLabel}`)
    );
  }

  async exportMedia(uuids: string[] | Literal, archive: Archiver, progressTick?: ProgressTick) {
    const reports = await ProjectReport.findAll({
      where: { uuid: { [Op.in]: uuids } },
      attributes: ["dueAt", "id"],
      include: [{ association: "project", attributes: ["name"] }]
    });
    if (reports.length === 0) return;

    const dirName = await this.entitiesService.localizeText("Project Reports");
    const defaultName = await this.entitiesService.localizeText("Unnamed");
    const publicLabel = await this.entitiesService.localizeText("public");
    const privateLabel = await this.entitiesService.localizeText("private");
    await this.entitiesService.exportMedia(
      reports,
      archive,
      (report, media) => {
        const prefix = report.dueAt == null ? "" : `${isoForFilename(report.dueAt, true)} - `;
        const projectName = report.project?.name ?? defaultName;
        return `${dirName}/${media.isPublic ? publicLabel : privateLabel}/${projectName}/${prefix}${media.fileName}`;
      },
      progressTick
    );
  }

  protected async exportReports(
    frameworkKey: FrameworkKey,
    target: Archiver | Response | undefined,
    source: PaginatedQueryBuilder<ProjectReport> | ProjectReport[],
    fileName?: string
  ) {
    const permissions = this.entitiesService.permissions;
    const adminExport = permissions == null || permissions.includes(`framework-${frameworkKey}`);
    const columns = {
      ...(adminExport ? ADMIN_CSV_COLUMNS : PD_CSV_COLUMNS),
      ...(frameworkKey === "ppc"
        ? { totalSeedlingsGrownReport: "total_seedlings_grown_report", totalSeedlingsGrown: "total_seedlings_grown" }
        : {})
    };

    const additionalDataForPage =
      frameworkKey === "ppc"
        ? async (page: ProjectReport[]) =>
            (
              await Promise.all(
                page.map(async ({ id, projectId, createdAt }) => {
                  // PPC requires two values that are more efficient to get with two SQL queries per
                  // row than by pulling all tree species records and doing it in memory.
                  const totalSeedlingsGrownReport = await TreeSpecies.projectReports([id]).visible().sum("amount");
                  const previousReports = Subquery.select(ProjectReport, "id")
                    .eq("projectId", projectId)
                    .lt("createdAt", createdAt).literal;
                  const previousSum = await TreeSpecies.projectReports(previousReports).visible().sum("amount");
                  const totalSeedlingsGrown =
                    totalSeedlingsGrownReport == null ? previousSum : totalSeedlingsGrownReport + previousSum;
                  return { id, totalSeedlingsGrownReport, totalSeedlingsGrown };
                })
              )
            ).reduce(
              (acc, { id, ...rest }) => ({ ...acc, [id]: rest }),
              {} as Record<
                number,
                { totalSeedlingsGrownReport: number | undefined | null; totalSeedlingsGrown: number | undefined | null }
              >
            )
        : undefined;

    await this.entitiesService.entityExport("projectReports", columns, source, {
      attributes: CSV_ATTRIBUTES,
      target,
      frameworkKey,
      additionalDataForPage,
      ability: target instanceof ServerResponse ? "read" : undefined,
      fileName
    });
  }

  protected async getReportTitle(projectReport: ProjectReport) {
    if (projectReport.frameworkKey == "ppc" || projectReport.dueAt == null) {
      return projectReport.title ?? "";
    } else {
      const dueAt = new Date(projectReport.dueAt);
      dueAt.setMonth(dueAt.getMonth() - 1);
      const wEnd = dueAt.toLocaleString(projectReport.user?.locale ?? "en-GB", { month: "long", year: "numeric" });

      dueAt.setMonth(dueAt.getMonth() - 5);
      const wStart = dueAt.toLocaleString(projectReport.user?.locale ?? "en-GB", { month: "long" });

      const title = await this.entitiesService.localizeText("Project Report");
      return await this.entitiesService.localizeText(`{title} for {startDate} - {endDate}`, {
        title,
        startDate: wStart,
        endDate: wEnd
      });
    }
  }

  protected async getSeedlingsGrown(projectReport: ProjectReport) {
    if (projectReport.frameworkKey == "ppc") {
      return (
        (await TreeSpecies.visible().collection("nursery-seedling").projectReports([projectReport.id]).sum("amount")) ??
        0
      );
    }

    if (projectReport.frameworkKey == "terrafund-non-profits" && projectReport.taskId != null) {
      return (await NurseryReport.task(projectReport.taskId).sum("seedlingsYoungTrees")) ?? 0;
    }

    return 0;
  }

  protected async getTaskTotalWorkdays(projectReportId: number, siteIds: Literal) {
    const projectReportDemographics = Tracking.idsSubquery([projectReportId], ProjectReport.LARAVEL_TYPE, {
      domain: "demographics",
      type: Tracking.WORKDAYS_TYPE
    });
    const siteReportDemographics = Tracking.idsSubquery(siteIds, SiteReport.LARAVEL_TYPE, {
      domain: "demographics",
      type: Tracking.WORKDAYS_TYPE
    });
    return (
      (await TrackingEntry.gender().sum("amount", {
        where: {
          trackingId: {
            [Op.or]: [{ [Op.in]: projectReportDemographics }, { [Op.in]: siteReportDemographics }]
          }
        }
      })) ?? 0
    );
  }

  protected async getDemographicDescriptions(projectReport: ProjectReport) {
    const demographics = await Tracking.for(projectReport)
      .domain("demographics")
      .findAll({
        where: {
          description: { [Op.not]: null },
          [Op.or]: [
            { type: Tracking.WORKDAYS_TYPE, collection: [PAID_OTHER, VOLUNTEER_OTHER] },
            { type: Tracking.RESTORATION_PARTNERS_TYPE, collection: [DIRECT_OTHER, INDIRECT_OTHER] }
          ]
        },
        attributes: ["type", "description"]
      });
    const paidOtherActivityDescription =
      demographics.find(({ type }) => type === Tracking.WORKDAYS_TYPE)?.description ?? null;
    const otherRestorationPartnersDescription =
      demographics.find(({ type }) => type === Tracking.RESTORATION_PARTNERS_TYPE)?.description ?? null;
    return { paidOtherActivityDescription, otherRestorationPartnersDescription };
  }
}
