import {
  Media,
  Project,
  ProjectReport,
  ProjectUser,
  Site,
  SrpReport
} from "@terramatch-microservices/database/entities";
import { formFrameworkKey } from "./form-framework-key";
import { ExportAllOptions, FuzzySearchMatch, matchingFuzzyNames, ReportProcessor } from "./entity-processor";
import { escapeLikeTerm, FUZZY_SEARCH_LIMIT } from "@terramatch-microservices/common/util/fuzzy-search-query.builder";
import { EntityQueryDto } from "../dto/entity-query.dto";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Includeable, Op, WhereOptions, col, fn } from "sequelize";
import { ReportUpdateAttributes } from "../dto/entity-update.dto";
import { SrpReportFullDto, SrpReportLightDto, SrpReportMedia } from "../dto/srp-report.dto";
import { FrameworkKey } from "@terramatch-microservices/database/constants/framework";
import { DateTime } from "luxon";
import { Dictionary } from "lodash";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { Archiver } from "archiver";
import { Response } from "express";
import { normalizedFileName, timestampFileName } from "@terramatch-microservices/common/util/fileNames";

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

const ADMIN_CSV_COLUMNS: Dictionary<string> = {
  id: "ID",
  uuid: "UUID",
  projectUuid: "Project UUID",
  projectName: "Project Name",
  status: "Status",
  otherRestorationPartnersDescription: "Other Restoration Partners Description",
  totalUniqueRestorationPartners: "Total Unique Restoration Partners",
  year: "Year",
  createdAt: "Created At",
  updatedAt: "Updated At",
  submittedAt: "Submitted At"
};

const PD_CSV_COLUMNS: Dictionary<string> = {
  projectName: "Project Name",
  status: "Status",
  year: "Year",
  createdAt: "Created At",
  updatedAt: "Updated At",
  submittedAt: "Submitted At"
};

const CSV_EXPORT_INCLUDES = [
  {
    association: "project",
    attributes: ["id", "uuid", "name"]
  }
];

export class SrpReportProcessor extends ReportProcessor<
  SrpReport,
  SrpReportLightDto,
  SrpReportFullDto,
  ReportUpdateAttributes
> {
  readonly LIGHT_DTO = SrpReportLightDto;
  readonly FULL_DTO = SrpReportFullDto;

  async fuzzySearchMatches(search: string, projectUuid?: string): Promise<FuzzySearchMatch[]> {
    const access = this.fuzzySearchAccessWhere();
    // Matches the same fields as the index search: the report's title, its project and the project's organisation.
    const term = `%${escapeLikeTerm(search)}%`;
    const reports = await SrpReport.findAll({
      where: {
        [Op.and]: [
          ...(access == null ? [] : [access]),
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
      order: [
        [fn("length", col("SrpReport.title")), "ASC"],
        [col("SrpReport.title"), "ASC"]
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

  /** Limits a fuzzy search to the reports the current user may read, the same rules the index uses. */
  private fuzzySearchAccessWhere(): WhereOptions<SrpReport> | undefined {
    const permissions = this.entitiesService.permissions;
    const frameworkPermissions =
      permissions
        ?.filter(name => name.startsWith("framework-"))
        .map(name => name.substring("framework-".length) as FrameworkKey) ?? [];
    if (frameworkPermissions.length > 0) return { frameworkKey: { [Op.in]: frameworkPermissions } };
    if (permissions?.includes("manage-own")) {
      return { projectId: { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) } };
    }
    if (permissions?.includes("projects-manage")) {
      return { projectId: { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) } };
    }
    return undefined;
  }

  async findOne(uuid: string) {
    return await SrpReport.findOne({
      where: { uuid },
      include: [
        {
          association: "project",
          attributes: ["id", "uuid", "name", "country", "status", "cohort", "frameworkKey"],
          include: [{ association: "organisation", attributes: ["uuid", "name"] }]
        },
        { association: "task", attributes: ["uuid"] },
        { association: "createdByUser", attributes: ["id", "uuid", "firstName", "lastName"] }
      ]
    });
  }

  async findMany(query: EntityQueryDto) {
    const projectAssociation: Includeable = {
      association: "project",
      attributes: ["id", "uuid", "name"],
      include: [{ association: "organisation", attributes: ["uuid", "name"] }]
    };

    const associations = [projectAssociation];
    const builder = await this.entitiesService.buildQuery(SrpReport, query, associations);

    if (query.sort?.field != null) {
      if (
        ["title", "status", "updateRequestStatus", "createdAt", "dueAt", "updatedAt", "submittedAt", "year"].includes(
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
          { "$project.name$": { [Op.like]: `%${query.search}%` } },
          { "$project.organisation.name$": { [Op.like]: `%${query.search}%` } },
          { title: { [Op.like]: `%${query.search}%` } }
        ]
      });
    }

    if (query.projectUuid != null) {
      builder.where({ projectId: Project.forUuid(query.projectUuid) });
    }

    return { models: await builder.execute(), paginationTotal: await builder.paginationTotal() };
  }

  async getFullDto(srpReport: SrpReport) {
    const mediaCollection = await Media.for(srpReport).findAll();
    const reportTitle = await this.getReportTitle(srpReport);
    const projectReportUuid =
      srpReport.taskId == null
        ? null
        : ((await ProjectReport.findOne({ where: { taskId: srpReport.taskId }, attributes: ["uuid"] }))?.uuid ?? null);
    const dto = new SrpReportFullDto(srpReport, {
      analyticsFrameworkKey:
        srpReport.frameworkKey ?? srpReport.project?.frameworkKey ?? (await formFrameworkKey(srpReport)),
      cohort: srpReport.project?.cohort ?? null,
      ...(await this.getFeedback(srpReport)),
      projectReportUuid,
      ...(this.entitiesService.mapMediaCollection(
        mediaCollection,
        SrpReport.MEDIA,
        "srpReports",
        srpReport.uuid
      ) as SrpReportMedia),
      reportTitle
    });

    await this.entitiesService.removeHiddenValues(srpReport, dto);

    return { id: srpReport.uuid, dto };
  }

  async getLightDto(srpReport: SrpReport) {
    return {
      id: srpReport.uuid,
      dto: new SrpReportLightDto(srpReport, {
        reportId: srpReport.id
      })
    };
  }

  async export(uuid: string, target: Response | Archiver) {
    const report = await SrpReport.findOne({ where: { uuid }, include: CSV_EXPORT_INCLUDES });
    if (report == null) throw new NotFoundException();

    const reportLabel = await this.entitiesService.localizeText("SRP Report");
    const fileName = normalizedFileName(
      `${report.projectName} - ${reportLabel} - ${DateTime.now().toFormat("yyyy-MM-dd HH:mm:ss")}`
    );
    await this.entitiesService.entityExport("srpReports", PD_CSV_COLUMNS, [report], {
      target,
      fileName,
      ability: "export"
    });
  }

  async exportAll({ target, uuids, fileNamePrefix }: ExportAllOptions = {}) {
    if (uuids != null && uuids.length > 0) {
      const reports = await SrpReport.findAll({ where: { uuid: { [Op.in]: uuids } }, include: CSV_EXPORT_INCLUDES });
      if (reports.length === 0) return;
      await this.entitiesService.authorize("read", reports);
      const reportsLabel = await this.entitiesService.localizeText("SRP reports");
      await this.entitiesService.entityExport("srpReports", PD_CSV_COLUMNS, reports, {
        target,
        frameworkKey: reports.find(report => report.frameworkKey != null)?.frameworkKey ?? undefined,
        fileName: fileNamePrefix == null ? undefined : normalizedFileName(`${fileNamePrefix} - ${reportsLabel}`),
        ability: "read"
      });
      return;
    }

    const fileName = timestampFileName(
      await this.entitiesService.localizeText("Annual Socio Economic Restoration Reports Export")
    );
    const where: WhereOptions<Site> = { "$project.is_test$": false };
    const permissions = this.entitiesService.permissions;
    if (permissions?.includes("manage-own")) {
      where["projectId"] = { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) };
    } else if (permissions?.includes("projects-manage")) {
      where["projectId"] = { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) };
    }

    const builder = new PaginatedQueryBuilder(SrpReport, 10, CSV_EXPORT_INCLUDES).where(where);
    await this.entitiesService.entityExport("srpReports", ADMIN_CSV_COLUMNS, builder, {
      target,
      fileName,
      ability: "export"
    });
  }

  protected async getReportTitle(srpReport: SrpReport) {
    return await this.getReportTitleBase(
      srpReport.dueAt,
      srpReport.title ?? (await this.entitiesService.localizeText("SRP Report")),
      srpReport.frameworkKey ?? undefined
    );
  }
}
