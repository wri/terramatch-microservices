import { escapeLikeTerm, FUZZY_SEARCH_LIMIT } from "@terramatch-microservices/common/util/fuzzy-search-query.builder";
import {
  Media,
  Nursery,
  NurseryReport,
  Project,
  ProjectReport,
  ProjectUser
} from "@terramatch-microservices/database/entities";
import { ExportAllOptions, ReportProcessor, FuzzySearchMatch, matchingFuzzyNames } from "./entity-processor";
import { EntityQueryDto } from "../dto/entity-query.dto";
import { Includeable, literal, Op, WhereOptions, col, fn } from "sequelize";
import { BadRequestException, InternalServerErrorException, NotFoundException } from "@nestjs/common";
import { FrameworkKey } from "@terramatch-microservices/database/constants/framework";
import { NurseryReportFullDto, NurseryReportLightDto, NurseryReportMedia } from "../dto/nursery-report.dto";
import { ReportUpdateAttributes } from "../dto/entity-update.dto";
import { Dictionary } from "lodash";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { Archiver } from "archiver";
import { Response } from "express";
import { isoForFilename, normalizedFileName, timestampFileName } from "@terramatch-microservices/common/util/fileNames";
import { ServerResponse } from "node:http";
import { Literal } from "sequelize/types/utils";
import { ProgressTick } from "../entities.service";

const SIMPLE_FILTERS: (keyof EntityQueryDto)[] = [
  "status",
  "updateRequestStatus",
  "frameworkKey",
  "nurseryUuid",
  "organisationUuid",
  "projectUuid",
  "nothingToReport"
];

const ASSOCIATION_FIELD_MAP = {
  nurseryUuid: "$nursery.uuid$",
  organisationUuid: "$nursery.project.organisation.uuid$",
  projectUuid: "$nursery.project.uuid$"
};

const PD_CSV_COLUMNS: Dictionary<string> = {
  organisationReadableType: "organization-readable_type",
  organisationName: "organization-name",
  projectName: "project_name",
  status: "status",
  updateRequestStatus: "update_request_status",
  dueAt: "due_date",
  createdAt: "created_at",
  updatedAt: "updated_at",
  nurseryName: "nursery-name"
};

const ADMIN_CSV_COLUMNS: Dictionary<string> = {
  id: "id",
  uuid: "uuid",
  linkToTerramatch: "link_to_terramatch",
  organisationReadableType: "organization-readable_type",
  organisationName: "organization-name",
  projectName: "project_name",
  status: "status",
  updateRequestStatus: "update_request_status",
  dueAt: "due_date",
  createdAt: "created_at",
  updatedAt: "updated_at",
  projectExportId: "project_id",
  nurseryId: "nursery-id",
  nurseryName: "nursery-name"
};

const CSV_EXPORT_INCLUDES = [
  {
    association: "nursery",
    attributes: ["name", "id"],
    include: [
      {
        association: "project",
        attributes: ["name", "id", "ppcExternalId"],
        include: [
          {
            association: "organisation",
            attributes: ["name", "type"]
          }
        ]
      }
    ]
  }
];

const CSV_ATTRIBUTES = ["id", "uuid", "nurseryId", "status", "updateRequestStatus", "createdAt", "updatedAt", "dueAt"];

export class NurseryReportProcessor extends ReportProcessor<
  NurseryReport,
  NurseryReportLightDto,
  NurseryReportFullDto,
  ReportUpdateAttributes
> {
  async fuzzySearchMatches(search: string, projectUuid?: string): Promise<FuzzySearchMatch[]> {
    // The report is listed under its nursery, so the search matches the nursery, its project and the project's organisation.
    const accessWhere = this.fuzzySearchAccessWhere();
    if (accessWhere == null) return [];

    const term = `%${escapeLikeTerm(search)}%`;
    const reports = await NurseryReport.findAll({
      where: {
        [Op.and]: [
          accessWhere,
          ...(projectUuid == null ? [] : [{ "$nursery.project.uuid$": projectUuid }]),
          {
            [Op.or]: [
              { "$nursery.name$": { [Op.like]: term } },
              { "$nursery.project.name$": { [Op.like]: term } },
              { "$nursery.project.organisation.name$": { [Op.like]: term } }
            ]
          }
        ]
      },
      include: [
        {
          model: Nursery,
          attributes: ["uuid", "name"],
          required: true,
          include: [
            {
              association: "project",
              attributes: ["uuid", "name"],
              include: [{ association: "organisation", attributes: ["uuid", "name"] }]
            }
          ]
        }
      ],
      order: [
        [fn("length", col("nursery.name")), "ASC"],
        [col("nursery.name"), "ASC"]
      ],
      limit: FUZZY_SEARCH_LIMIT
    });
    return matchingFuzzyNames(
      search,
      reports.flatMap(report => [report.nursery, report.nursery?.project, report.nursery?.project?.organisation])
    );
  }

  /** Limits a fuzzy search to the nursery reports the current user may read, based on their permissions. */
  private fuzzySearchAccessWhere(): WhereOptions<NurseryReport> | undefined {
    const permissions = this.entitiesService.permissions;
    const frameworkPermissions =
      permissions
        ?.filter(name => name.startsWith("framework-"))
        .map(name => name.substring("framework-".length) as FrameworkKey) ?? [];
    if (frameworkPermissions.length > 0) {
      return { frameworkKey: { [Op.in]: frameworkPermissions } };
    } else if (permissions?.includes("manage-own")) {
      return {
        "$nursery.project.id$": { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) }
      };
    } else if (permissions?.includes("projects-manage")) {
      return {
        "$nursery.project.id$": { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) }
      };
    }
  }

  readonly LIGHT_DTO = NurseryReportLightDto;
  readonly FULL_DTO = NurseryReportFullDto;

  async findOne(uuid: string) {
    return await NurseryReport.findOne({
      where: { uuid },
      include: [
        {
          association: "nursery",
          attributes: ["id", "uuid", "name"],
          include: [
            {
              association: "project",
              attributes: ["id", "uuid", "name", "cohort", "frameworkKey"],
              include: [{ association: "organisation", attributes: ["uuid", "name"] }]
            }
          ]
        },
        { association: "task", attributes: ["uuid"] },
        { association: "createdByUser", attributes: ["id", "uuid", "firstName", "lastName"] },
        { association: "approvedByUser", attributes: ["id", "uuid", "firstName", "lastName"] }
      ]
    });
  }

  async findMany(query: EntityQueryDto) {
    const nurseryAssociation: Includeable = {
      association: "nursery",
      attributes: ["id", "uuid", "name"],
      include: [
        {
          association: "project",
          attributes: ["id", "uuid", "name"],
          include: [{ association: "organisation", attributes: ["id", "uuid", "name"] }]
        }
      ]
    };

    const builder = await this.entitiesService.buildQuery(NurseryReport, query, [nurseryAssociation]);
    if (query.sort?.field != null) {
      const direction = query.sort.direction ?? "ASC";
      if (["dueAt", "updatedAt", "status", "updateRequestStatus", "submittedAt"].includes(query.sort.field)) {
        if (query.sort.field === "submittedAt") {
          if (direction === "ASC") {
            builder.order([literal("submitted_at IS NULL, submitted_at ASC")]);
          } else {
            // NULLs last, newest first
            builder.order([literal("submitted_at IS NULL ASC, submitted_at DESC")]);
          }
        } else {
          builder.order([[query.sort.field, direction]]);
        }
      } else if (query.sort.field === "organisationName") {
        builder.order([["nursery", "project", "organisation", "name", query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field === "projectName") {
        builder.order([["nursery", "project", "name", query.sort.direction ?? "ASC"]]);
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
        "$nursery.project.id$": { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) }
      });
    } else if (permissions?.includes("projects-manage")) {
      builder.where({
        "$nursery.project.id$": { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) }
      });
    }

    SIMPLE_FILTERS.forEach(term => {
      const field = ASSOCIATION_FIELD_MAP[term as keyof typeof ASSOCIATION_FIELD_MAP] ?? term;
      if (query[term] != null) {
        builder.where({
          [field]: term === "nothingToReport" ? this.nothingToReportConditions(query[term]) : query[term]
        });
      }
    });

    if (query.country != null) {
      builder.where({ "$nursery.project.id$": { [Op.in]: Project.forCountry(query.country) } });
    }
    if (query.cohort != null && query.cohort.length > 0) {
      builder.where({ "$nursery.project.id$": { [Op.in]: Project.forCohort(query.cohort) } });
    }

    if (query.taskIds != null && query.taskIds.length > 0) {
      builder.where({ taskId: query.taskIds });
    }

    if (query.search != null) {
      builder.where({
        [Op.or]: [
          { "$nursery.project.name$": { [Op.like]: `%${query.search}%` } },
          { "$nursery.project.organisation.name$": { [Op.like]: `%${query.search}%` } }
        ]
      });
    }

    if (query.nurseryUuid != null) {
      const nursery = await Nursery.findOne({ where: { uuid: query.nurseryUuid }, attributes: ["id"] });
      if (nursery == null) {
        throw new BadRequestException(`Nursery with uuid ${query.nurseryUuid} not found`);
      }
      builder.where({ nurseryId: nursery.id });
    }

    return { models: await builder.execute(), paginationTotal: await builder.paginationTotal() };
  }

  async getFullDto(nurseryReport: NurseryReport) {
    const mediaCollection = await Media.for(nurseryReport).findAll();
    const reportTitle = await this.getReportTitle(nurseryReport);
    const projectReportTitle = await this.getProjectReportTitle(nurseryReport);
    const projectReportUuid =
      (await ProjectReport.findOne({ where: { taskId: nurseryReport.taskId }, attributes: ["uuid"] }))?.uuid ?? null;
    const dto = new NurseryReportFullDto(nurseryReport, {
      analyticsFrameworkKey: nurseryReport.frameworkKey ?? nurseryReport.nursery?.project?.frameworkKey ?? null,
      cohort: nurseryReport.nursery?.project?.cohort ?? null,
      ...(await this.getFeedback(nurseryReport)),

      reportTitle,
      projectReportTitle,
      projectReportUuid,
      ...(this.entitiesService.mapMediaCollection(
        mediaCollection,
        NurseryReport.MEDIA,
        "nurseryReports",
        nurseryReport.uuid
      ) as NurseryReportMedia)
    });

    await this.entitiesService.removeHiddenValues(nurseryReport, dto);

    return { id: nurseryReport.uuid, dto };
  }

  async getLightDto(nurseryReport: NurseryReport) {
    const reportTitle = await this.getReportTitle(nurseryReport);
    const projectReportUuid =
      (await ProjectReport.findOne({ where: { taskId: nurseryReport.taskId }, attributes: ["uuid"] }))?.uuid ?? null;
    return {
      id: nurseryReport.uuid,
      dto: new NurseryReportLightDto(nurseryReport, { reportTitle, projectReportUuid })
    };
  }

  async export(uuid: string, target: Response | Archiver) {
    const report = await NurseryReport.findOne({ where: { uuid }, include: CSV_EXPORT_INCLUDES });
    if (report == null) throw new NotFoundException();
    if (report.frameworkKey == null) throw new InternalServerErrorException("Cannot export without a framework key");

    const reportLabel = await this.entitiesService.localizeText("Nursery Report");
    const fileName = timestampFileName(`${report.projectName} - ${report.nurseryName} - ${reportLabel}`);
    await this.exportReports(report.frameworkKey, target, [report], fileName);
  }

  async exportAll({
    target,
    frameworkKey,
    projectUuid,
    nurseryId,
    fileNamePrefix,
    uuids
  }: ExportAllOptions & { nurseryId?: number } = {}) {
    if (uuids != null && uuids.length > 0) {
      const reports = await NurseryReport.findAll({
        where: { uuid: { [Op.in]: uuids } },
        include: CSV_EXPORT_INCLUDES
      });
      if (reports.length === 0) return;
      await this.entitiesService.authorize("read", reports);
      frameworkKey ??= reports.find(report => report.frameworkKey != null)?.frameworkKey ?? undefined;
      if (frameworkKey == null) throw new InternalServerErrorException("Framework key not found");
      const reportsLabel = await this.entitiesService.localizeText("nursery reports");
      await this.exportReports(
        frameworkKey,
        target,
        reports,
        fileNamePrefix == null ? undefined : normalizedFileName(`${fileNamePrefix} - ${reportsLabel}`)
      );
      return;
    }

    const where: WhereOptions<NurseryReport> = {};
    if (nurseryId != null) {
      where["nurseryId"] = nurseryId;
    } else if (projectUuid != null) {
      frameworkKey ??=
        (await Project.findOne({ where: { uuid: projectUuid }, attributes: ["frameworkKey"] }))?.frameworkKey ??
        undefined;
      where["$nursery.project.uuid$"] = projectUuid;
    } else {
      const permissions = this.entitiesService.permissions;
      where.frameworkKey = frameworkKey;
      where["$nursery.project.is_test$"] = false;
      if (permissions?.includes("manage-own")) {
        where["$nursery.project.id$"] = {
          [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number)
        };
      } else if (permissions?.includes("projects-manage")) {
        where["$nursery.project.id$"] = {
          [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number)
        };
      }
    }
    if (frameworkKey == null) throw new InternalServerErrorException("Framework key not found");

    const reportsLabel = await this.entitiesService.localizeText("nursery reports");
    await this.exportReports(
      frameworkKey,
      target,
      new PaginatedQueryBuilder(NurseryReport, 10, CSV_EXPORT_INCLUDES).where(where),
      fileNamePrefix == null ? undefined : normalizedFileName(`${fileNamePrefix} - ${reportsLabel}`)
    );
  }

  async exportMedia(uuids: string[] | Literal, archive: Archiver, progressTick?: ProgressTick) {
    const reports = await NurseryReport.findAll({
      where: { uuid: { [Op.in]: uuids } },
      attributes: ["dueAt", "id"],
      include: [{ association: "nursery", attributes: ["name"] }]
    });
    if (reports.length === 0) return;

    const dirName = await this.entitiesService.localizeText("Nursery Reports");
    const defaultName = await this.entitiesService.localizeText("Unnamed");
    const publicLabel = await this.entitiesService.localizeText("public");
    const privateLabel = await this.entitiesService.localizeText("private");
    await this.entitiesService.exportMedia(
      reports,
      archive,
      (report, media) => {
        const prefix = report.dueAt == null ? "" : `${isoForFilename(report.dueAt, true)} - `;
        const nurseryName = report.nursery?.name ?? defaultName;
        return `${dirName}/${media.isPublic ? publicLabel : privateLabel}/${nurseryName}/${prefix}${media.fileName}`;
      },
      progressTick
    );
  }

  protected async exportReports(
    frameworkKey: FrameworkKey,
    target: Archiver | Response | undefined,
    source: PaginatedQueryBuilder<NurseryReport> | NurseryReport[],
    fileName?: string
  ) {
    const permissions = this.entitiesService.permissions;
    const adminExport = permissions == null || permissions.includes(`framework-${frameworkKey}`);
    const columns = adminExport ? ADMIN_CSV_COLUMNS : PD_CSV_COLUMNS;

    await this.entitiesService.entityExport("nurseryReports", columns, source, {
      attributes: CSV_ATTRIBUTES,
      target,
      frameworkKey,
      ability: target instanceof ServerResponse ? "read" : undefined,
      fileName
    });
  }

  protected async getReportTitle(nurseryReport: NurseryReport) {
    return await this.getReportTitleBase(
      nurseryReport.dueAt,
      nurseryReport.title ?? (await this.entitiesService.localizeText("Nursery Report"))
    );
  }

  protected async getProjectReportTitle(nurseryReport: NurseryReport) {
    const projectReportTitle = await this.entitiesService.localizeText("Project Report");
    const { taskId } = nurseryReport;
    if (taskId == null) return projectReportTitle;

    const projectReport = await ProjectReport.findOne({ where: { taskId }, attributes: ["dueAt", "title"] });
    if (projectReport == null) return projectReportTitle;

    return await this.getReportTitleBase(projectReport.dueAt, projectReport.title ?? projectReportTitle);
  }
}
