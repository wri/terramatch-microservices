import {
  DisturbanceReport,
  DisturbanceReportEntry,
  Media,
  Project,
  ProjectUser
} from "@terramatch-microservices/database/entities";
import { ExportAllOptions, FuzzySearchMatch, matchingFuzzyNames, ReportProcessor } from "./entity-processor";
import { escapeLikeTerm, FUZZY_SEARCH_LIMIT } from "@terramatch-microservices/common/util/fuzzy-search-query.builder";
import { EntityQueryDto } from "../dto/entity-query.dto";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { CreationAttributes, Includeable, Op, WhereOptions, col, fn } from "sequelize";
import { DisturbanceReportUpdateAttributes } from "../dto/entity-update.dto";
import {
  DisturbanceReportFullDto,
  DisturbanceReportLightDto,
  DisturbanceReportMedia
} from "../dto/disturbance-report.dto";
import { DisturbanceReportEntryDto } from "@terramatch-microservices/common/dto/disturbance-report-entry.dto";
import { FrameworkKey } from "@terramatch-microservices/database/constants/framework";
import { EntityCreateAttributes } from "../dto/entity-create.dto";
import { Dictionary, flatten } from "lodash";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { batchFindAll } from "@terramatch-microservices/common/util/batch-find-all";
import { isNotNull } from "@terramatch-microservices/database/types/array";
import { normalizedFileName, timestampFileName } from "@terramatch-microservices/common/util/fileNames";
import { Archiver } from "archiver";
import { Response } from "express";

const REPORT_ENTRIES = [
  {
    name: "disturbance-type",
    inputType: "select",
    title: "Disturbance Type"
  },
  {
    name: "disturbance-subtype",
    inputType: "select-multi",
    title: "Disturbance Subtype"
  },
  {
    name: "intensity",
    inputType: "select",
    title: "Intensity"
  },
  {
    name: "extent",
    inputType: "select",
    title: "Extent"
  },
  {
    name: "people-affected",
    inputType: "number",
    title: "People Affected"
  },
  {
    name: "financial-loss",
    inputType: "number",
    title: "Financial Loss"
  },
  {
    name: "property-affected",
    inputType: "select-multi",
    title: "Property Affected"
  },
  {
    name: "disturbance-start-date",
    inputType: "date",
    title: "Disturbance Start Date"
  },
  {
    name: "disturbance-end-date",
    inputType: "date",
    title: "Disturbance End Date"
  },
  {
    name: "site-affected",
    inputType: "disturbanceAffectedSite",
    title: "Site Affected"
  },
  {
    name: "polygon-affected",
    inputType: "disturbanceAffectedPolygon",
    title: "Polygon Affected"
  },
  {
    name: "nursery-affected",
    inputType: "disturbanceAffectedSite",
    title: "Nursery Affected"
  }
];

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

const CSV_COLUMNS: Dictionary<string> = {
  id: "ID",
  uuid: "UUID",
  projectUuid: "Project UUID",
  projectName: "Project Name",
  status: "Status",
  disturbanceStartDate: "Disturbance Start Date",
  disturbanceEndDate: "Disturbance End Date",
  extent: "Extent",
  propertyAffected: "Property Affected",
  peopleAffected: "People Affected",
  financialLoss: "Financial Loss",
  description: "Description",
  actionDescription: "Action Description",
  disturbanceType: "Disturbance Type",
  disturbanceSubtype: "Disturbance Subtype",
  intensity: "Intensity",
  siteAffected: "Site Affected",
  polygonAffected: "Polygon Affected",
  nurseryAffected: "Nursery Affected",
  mediaFiles: "Media Files",
  createdAt: "Created At",
  updatedAt: "Updated At",
  submittedAt: "Submitted At"
};

const CSV_EXPORT_INCLUDES = [
  {
    association: "project",
    attributes: ["uuid", "name"]
  }
];

const ENTRY_EXPORT_COLUMN_MAP: Record<string, keyof typeof CSV_COLUMNS> = {
  "disturbance-type": "disturbanceType",
  "disturbance-subtype": "disturbanceSubtype",
  intensity: "intensity",
  extent: "extent",
  "people-affected": "peopleAffected",
  "financial-loss": "financialLoss",
  "property-affected": "propertyAffected",
  "disturbance-start-date": "disturbanceStartDate",
  "disturbance-end-date": "disturbanceEndDate",
  "site-affected": "siteAffected",
  "polygon-affected": "polygonAffected",
  "nursery-affected": "nurseryAffected"
};

const decodeValue = (value: string | null) => {
  if (value == null) return value;

  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const formatEntriesForExport = (entries: DisturbanceReportEntry[], name: string) => {
  return entries
    .filter(entry => entry.name === name)
    .map(entry => {
      if (name === "site-affected") {
        const affected = decodeValue(entry.value);
        if (!Array.isArray(affected)) return "";
        return affected
          .map(site => site["siteName"])
          .filter(isNotNull)
          .join("; ");
      } else if (name === "nursery-affected") {
        const affected = decodeValue(entry.value);
        if (!Array.isArray(affected)) return "";
        return affected
          .map(nursery => nursery["nurseryName"])
          .filter(isNotNull)
          .join("; ");
      } else if (name === "polygon-affected") {
        const affected = decodeValue(entry.value);
        if (!Array.isArray(affected)) return "";
        return flatten(
          affected.map(group => (!Array.isArray(group) ? null : group.map(poly => poly["polyName"]))).filter(isNotNull)
        ).join("; ");
      } else {
        return decodeValue(entry.value);
      }
    });
};

export class DisturbanceReportProcessor extends ReportProcessor<
  DisturbanceReport,
  DisturbanceReportLightDto,
  DisturbanceReportFullDto,
  DisturbanceReportUpdateAttributes
> {
  readonly LIGHT_DTO = DisturbanceReportLightDto;
  readonly FULL_DTO = DisturbanceReportFullDto;

  async fuzzySearchMatches(search: string, projectUuid?: string): Promise<FuzzySearchMatch[]> {
    const access = this.fuzzySearchAccessWhere();
    // Matches the same fields as the index search: the report's title, its project and the project's organisation.
    const term = `%${escapeLikeTerm(search)}%`;
    const reports = await DisturbanceReport.findAll({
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
        [fn("length", col("DisturbanceReport.title")), "ASC"],
        [col("DisturbanceReport.title"), "ASC"]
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
  private fuzzySearchAccessWhere(): WhereOptions<DisturbanceReport> | undefined {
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
    return await DisturbanceReport.findOne({
      where: { uuid },
      include: [
        {
          association: "project",
          attributes: ["id", "uuid", "name", "country", "cohort", "frameworkKey"],
          include: [{ association: "organisation", attributes: ["uuid", "name"] }]
        },
        { association: "createdByUser", attributes: ["id", "uuid", "firstName", "lastName"] }
      ]
    });
  }

  async create(createPayload: EntityCreateAttributes) {
    const project = await Project.findOne({
      where: { uuid: createPayload.parentUuid },
      attributes: ["frameworkKey", "id"],
      include: [{ association: "organisation", attributes: ["currency"] }]
    });
    if (project == null) {
      throw new BadRequestException(`Project with UUID ${createPayload.parentUuid} not found`);
    }

    const disturbanceReport = await this.authorizedCreation(DisturbanceReport, {
      frameworkKey: project.frameworkKey,
      projectId: project.id,
      status: "draft",
      updateRequestStatus: null,
      title: "Disturbance Report",
      createdBy: this.entitiesService.userId,
      currency: project.organisation?.currency ?? null
    });

    await DisturbanceReportEntry.bulkCreate(
      REPORT_ENTRIES.map(entry => ({
        ...entry,
        disturbanceReportId: disturbanceReport.id
      })) as CreationAttributes<DisturbanceReportEntry>[]
    );

    // Load the full report with necessary associations.
    return (await this.findOne(disturbanceReport.uuid)) as DisturbanceReport;
  }

  async findMany(query: EntityQueryDto) {
    const projectAssociation: Includeable = {
      association: "project",
      attributes: ["id", "uuid", "name"],
      include: [{ association: "organisation", attributes: ["uuid", "name"] }]
    };

    const associations = [projectAssociation];
    const builder = await this.entitiesService.buildQuery(DisturbanceReport, query, associations);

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

  async getFullDto(disturbanceReport: DisturbanceReport) {
    const entries = await this.getDisturbanceReportEntries(disturbanceReport);
    const intensity = entries.find(entry => entry.name === "intensity")?.value ?? null;
    const disturbanceStartDate = entries.find(entry => entry.name === "disturbance-start-date")?.value;
    const disturbanceEndDate = entries.find(entry => entry.name === "disturbance-end-date")?.value;
    const mediaCollection = await Media.for(disturbanceReport).findAll();
    const dto = new DisturbanceReportFullDto(disturbanceReport, {
      analyticsFrameworkKey: disturbanceReport.frameworkKey ?? disturbanceReport.project?.frameworkKey ?? null,
      cohort: disturbanceReport.project?.cohort ?? null,
      ...(await this.getFeedback(disturbanceReport)),
      reportId: disturbanceReport.id,
      entries,
      intensity,
      disturbanceStartDate: disturbanceStartDate != null ? new Date(disturbanceStartDate) : null,
      disturbanceEndDate: disturbanceEndDate != null ? new Date(disturbanceEndDate) : null,
      ...(this.entitiesService.mapMediaCollection(
        mediaCollection,
        DisturbanceReport.MEDIA,
        "disturbanceReports",
        disturbanceReport.uuid
      ) as DisturbanceReportMedia)
    });

    await this.entitiesService.removeHiddenValues(disturbanceReport, dto);

    return { id: disturbanceReport.uuid, dto };
  }

  async getDisturbanceReportEntries(disturbanceReport: DisturbanceReport) {
    const entries = await DisturbanceReportEntry.findAll({
      where: { disturbanceReportId: disturbanceReport.id }
    });
    return entries.map(
      entry =>
        new DisturbanceReportEntryDto(entry, {
          entityType: "disturbanceReports" as const,
          entityUuid: disturbanceReport.uuid
        })
    );
  }

  async getLightDto(disturbanceReport: DisturbanceReport) {
    const entries = await this.getDisturbanceReportEntries(disturbanceReport);
    const intensity = entries.find(entry => entry.name === "intensity")?.value ?? null;
    const disturbanceStartDate = entries.find(entry => entry.name === "disturbance-start-date")?.value;
    const disturbanceEndDate = entries.find(entry => entry.name === "disturbance-end-date")?.value;

    return {
      id: disturbanceReport.uuid,
      dto: new DisturbanceReportLightDto(disturbanceReport, {
        reportId: disturbanceReport.id,
        entries,
        intensity,
        disturbanceStartDate: disturbanceStartDate != null ? new Date(disturbanceStartDate) : null,
        disturbanceEndDate: disturbanceEndDate != null ? new Date(disturbanceEndDate) : null
      })
    };
  }

  async export(uuid: string, target: Response | Archiver) {
    const report = await DisturbanceReport.findOne({ where: { uuid }, include: CSV_EXPORT_INCLUDES });
    if (report == null) throw new NotFoundException();

    await this.entitiesService.authorize("export", report);

    const entries = await DisturbanceReportEntry.findAll({
      where: { disturbanceReportId: report.id }
    });
    const media = await Media.for(report).collection("media").findAll();

    const projectLabel = await this.entitiesService.localizeText("Project");
    const reportLabel = await this.entitiesService.localizeText("Disturbance Report");
    const fileName = timestampFileName(`${report.projectName ?? projectLabel} - ${reportLabel}`);
    await this.entitiesService.writeCsv(fileName, target, CSV_COLUMNS, async addRow => {
      addRow(report, this.buildExportAdditionalData(report, entries, media));
    });
  }

  async exportAll({ target, frameworkKey, uuids, fileNamePrefix }: ExportAllOptions = {}) {
    const reportsLabel = await this.entitiesService.localizeText("Disturbance Reports Export");
    const fileName =
      fileNamePrefix == null
        ? timestampFileName(reportsLabel)
        : normalizedFileName(`${fileNamePrefix} - ${reportsLabel}`);
    await this.entitiesService.writeCsv(fileName, target, CSV_COLUMNS, async addRow => {
      const builder = new PaginatedQueryBuilder(DisturbanceReport, 10, [
        {
          association: "project",
          attributes: ["uuid", "name"]
        }
      ]);
      if (uuids != null && uuids.length > 0) {
        builder.where({ uuid: { [Op.in]: uuids } });
      }
      if (frameworkKey != null) {
        builder.where({ frameworkKey });
      }

      for await (const page of batchFindAll(builder)) {
        await this.entitiesService.authorize(uuids != null && uuids.length > 0 ? "read" : "export", page);
        const entries = await DisturbanceReportEntry.findAll({
          where: { disturbanceReportId: page.map(({ id }) => id) }
        });
        const media = await Media.for(page).collection("media").findAll();

        for (const report of page) {
          addRow(report, this.buildExportAdditionalData(report, entries, media));
        }
      }
    });
  }

  private buildExportAdditionalData(report: DisturbanceReport, entries: DisturbanceReportEntry[], media: Media[]) {
    const rowEntries = entries.filter(entry => entry.disturbanceReportId === report.id);
    const rowMedia = media.filter(({ modelId }) => modelId === report.id);

    return {
      ...REPORT_ENTRIES.reduce(
        (acc, { name }) => ({
          ...acc,
          [ENTRY_EXPORT_COLUMN_MAP[name]]: formatEntriesForExport(rowEntries, name)
        }),
        {} as Dictionary<unknown>
      ),
      mediaFiles: rowMedia.map(m => `${this.entitiesService.fullUrl(m)} (${m.name})`)
    };
  }
}
