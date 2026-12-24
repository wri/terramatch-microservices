import { Aggregate, aggregateColumns, EntityProcessor, ExportAllOptions, FuzzySearchMatch } from "./entity-processor";
import { FuzzySearchQueryBuilder } from "@terramatch-microservices/common/util/fuzzy-search-query.builder";
import {
  Application,
  AuditStatus,
  Form,
  Media,
  Nursery,
  NurseryReport,
  Organisation,
  Project,
  ProjectPitch,
  ProjectReport,
  ProjectUser,
  Seeding,
  Site,
  SitePolygon,
  SiteReport,
  Tracking,
  TrackingEntry,
  TreeSpecies,
  User
} from "@terramatch-microservices/database/entities";
import { difference, Dictionary, groupBy, mapKeys, sumBy, uniq } from "lodash";
import { Attributes, col, CreationAttributes, fn, Op, Sequelize, WhereOptions } from "sequelize";
import { ANRDto, ProjectApplicationDto, ProjectFullDto, ProjectLightDto, ProjectMedia } from "../dto/project.dto";
import { EntityQueryDto } from "../dto/entity-query.dto";
import { FrameworkKey, HBF } from "@terramatch-microservices/database/constants/framework";
import { EntityType } from "@terramatch-microservices/database/constants/entities";
import {
  mapLandscapeCodesToNames,
  PLANTING_STATUSES,
  PlantingStatus
} from "@terramatch-microservices/database/constants";
import { DIRECT, FULL_TIME } from "@terramatch-microservices/database/constants/demographic-collections";
import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException
} from "@nestjs/common";
import { ProcessableEntity, ProgressTick } from "../entities.service";
import { DocumentBuilder, getDtoType, getStableRequestQuery } from "@terramatch-microservices/common/util";
import { ProjectUpdateAttributes } from "../dto/entity-update.dto";
import { populateDto } from "@terramatch-microservices/common/dto/json-api-attributes";
import { ProjectCreateAttributes } from "../dto/entity-create.dto";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { Archiver } from "archiver";
import { Response } from "express";
import { normalizedFileName } from "@terramatch-microservices/common/util/fileNames";
import {
  AuditStatusType,
  POLYGON_DATA_SUBMISSION_AUDIT_TYPE,
  PROJECT_QA_STATUS_FIELD_AUDIT_TYPE,
  ProjectQaStatusField,
  READY_FOR_BASELINE_AUDIT_TYPE
} from "@terramatch-microservices/database/constants/audit-status";
import { ServerResponse } from "node:http";
import { streamZipToResponse } from "@terramatch-microservices/common/util/zip-stream";
import { Literal } from "sequelize/types/utils";
import { ProjectReportMetaDto, ReportMetaDto } from "../dto/project-report-meta.dto";
import { ReportsMetaQueryDto } from "../dto/report-counts-query.dto";
import {
  NurseriesMetaQueryDto,
  ProjectNurseriesMetaDto,
  ProjectSitesMetaDto,
  SitesMetaQueryDto
} from "../dto/nurseries-meta.dto";
import {
  PLANTING_STATUS_NOT_AVAILABLE,
  PlantingStatusFilter,
  ProjectMetaDto,
  ProjectMetaFilterOptionsDto,
  ProjectsMetaQueryDto
} from "../dto/project-meta.dto";
import { SiteProcessor } from "./site.processor";
import { TrackingType } from "@terramatch-microservices/database/types/tracking";
import { ModelCtor } from "sequelize-typescript";
import { Subquery } from "@terramatch-microservices/database/util/subquery.builder";
import { isNotNull } from "@terramatch-microservices/database/types/array";
import {
  filteredProjectsSubquery,
  filteredReportsSubquery,
  REPORT_FILTER_MODELS,
  ReportFilter
} from "../report-filters";
import { entityNeedsAction, entityNeedsActionWhere } from "../entity-needs-action";

const PROJECT_QA_STATUS_FIELDS = Object.keys(PROJECT_QA_STATUS_FIELD_AUDIT_TYPE) as ProjectQaStatusField[];

const SIMPLE_FILTERS: (keyof EntityQueryDto)[] = [
  "status",
  "updateRequestStatus",
  "frameworkKey",
  "projectUuid",
  "organisationUuid",
  "polygonDataSubmission",
  "readyForBaseline",
  "projectQaStatus1",
  "projectQaStatus2",
  "projectQaStatus3",
  "projectQaStatus4",
  "projectQaStatus5"
];

const ASSOCIATION_FIELD_MAP = {
  projectUuid: "uuid",
  organisationUuid: "$organisation.uuid$",
  organisationType: "$organisation.type$"
};

function resolveReportPlantingStatus(
  report?: {
    plantingStatus?: string | null;
    landscapeCommunityContribution?: string | null;
    communityProgress?: string | null;
  } | null
): PlantingStatus | null {
  if (report?.plantingStatus != null) return report.plantingStatus as PlantingStatus;
  const candidate = report?.landscapeCommunityContribution ?? report?.communityProgress ?? null;
  if (candidate == null) return null;
  const normalized = candidate.trim().toLowerCase();
  if (["yes", "true", "completed"].includes(normalized)) return "completed" as PlantingStatus;
  return null;
}

type SharedPitchAttributes = keyof Attributes<Project> & keyof Attributes<ProjectPitch>;
const PITCH_COPY_ATTRIBUTES: SharedPitchAttributes[] = [
  "environmentalGoals",
  "projectCountyDistrict",
  "descriptionOfProjectTimeline",
  "landholderCommEngage",
  "projPartnerInfo",
  "projSuccessRisks",
  "seedlingsSource",
  "pctEmployeesMen",
  "pctEmployeesWomen",
  "pctEmployees18To35",
  "pctEmployeesOlder35",
  "pctEmployeesMarginalised",
  "projBeneficiaries",
  "pctBeneficiariesMen",
  "pctBeneficiariesWomen",
  "pctBeneficiariesSmall",
  "pctBeneficiariesLarge",
  "pctBeneficiariesYouth",
  "pctBeneficiariesMarginalised",
  "detailedInterventionTypes",
  "projImpactFoodsec",
  "proposedGovPartners",
  "proposedNumNurseries",
  "projBoundary",
  "proposedGovPartners",
  "states",
  "waterSource",
  "baselineBiodiversity",
  "goalTreesRestoredPlanting",
  "goalTreesRestoredAnr",
  "goalTreesRestoredDirectSeeding",
  "directSeedingSurvivalRate",
  "landownerAgreement",
  "indirectEntities",
  "gliComponents",
  "incomeGeneratingActivities"
];

const ADMIN_CSV_COLUMNS: Dictionary<string> = {
  exportId: "id",
  uuid: "uuid",
  organisationReadableType: "organization-readable_type",
  organisationName: "organization-name",
  name: "project_name",
  status: "status",
  updateRequestStatus: "update_request_status",
  createdAt: "created_at",
  updatedAt: "updated_at"
};

const PD_CSV_COLUMNS: Dictionary<string> = {
  organisationReadableType: "organization-readable_type",
  organisationName: "organization-name",
  name: "project_name",
  status: "status",
  updateRequestStatus: "update_request_status",
  createdAt: "created_at",
  updatedAt: "updated_at"
};

export const CHILD_ENTITIES_FOR_EXPORT: EntityType[] = [
  "projectReports",
  "sites",
  "siteReports",
  "nurseries",
  "nurseryReports"
];

const CSV_EXPORT_INCLUDES = [{ association: "organisation", attributes: ["name", "type"] }];

const plantingStatusWhere = (status: PlantingStatusFilter): WhereOptions =>
  status === PLANTING_STATUS_NOT_AVAILABLE
    ? {
        [Op.and]: PLANTING_STATUSES.map(available => ({
          uuid: { [Op.notIn]: ProjectReport.projectUuidsForLatestApprovedPlantingStatus(available) }
        }))
      }
    : { uuid: { [Op.in]: ProjectReport.projectUuidsForLatestApprovedPlantingStatus(status) } };

const RESTORATION_GOAL_TYPES: TrackingType[] = [
  Tracking.HECTARES_GOAL_TYPE,
  Tracking.TREES_GOAL_TYPE,
  Tracking.TREES_PLANTED_GOAL_TYPE
];

const REPORTS_META_TYPES = ["nurseryReports", "projectReports", "siteReports"] as const;

const SITES_META_PROJECT_INCLUDE = [{ association: "project", attributes: [] }];

const NURSERIES_META_PROJECT_INCLUDE = [
  { association: "project", attributes: [], include: [{ association: "organisation", attributes: [] }] }
];

// Returns a map of site / nursery id to the number of matching reports
const countReportsByParent = async (
  type: "projectReports" | "siteReports" | "nurseryReports",
  filter: ReportFilter
) => {
  const { model, parentAttribute } = REPORT_FILTER_MODELS[type];
  const rows = (await model.findAll({
    where: { id: { [Op.in]: filteredReportsSubquery(type, "id", filter).literal } },
    attributes: [parentAttribute, [fn("COUNT", col("id")), "count"]],
    group: [parentAttribute],
    raw: true
  })) as unknown as Record<string, number>[];
  return new Map(rows.map(row => [row[parentAttribute], Number(row.count)]));
};

const reportMetaMap = (
  entities: (Site | Nursery)[] | undefined,
  counts: Map<number, number>
): Dictionary<ReportMetaDto> =>
  Object.fromEntries(
    (entities ?? []).map(({ id, uuid, name }) => [uuid, { name, reportsRequiringAttention: counts.get(id) ?? 0 }])
  );

const CSV_ATTRIBUTES = [
  "id",
  "ppcExternalId",
  "uuid",
  "name",
  "status",
  "updateRequestStatus",
  "createdAt",
  "updatedAt"
];

export class ProjectProcessor extends EntityProcessor<
  Project,
  ProjectLightDto,
  ProjectFullDto,
  ProjectUpdateAttributes,
  ProjectCreateAttributes
> {
  readonly LIGHT_DTO = ProjectLightDto;
  readonly FULL_DTO = ProjectFullDto;

  async fuzzySearchMatches(search: string): Promise<FuzzySearchMatch[]> {
    const accessWhere = this.fuzzySearchAccessWhere();
    if (accessWhere == null) return [];

    const builder = new FuzzySearchQueryBuilder(Project, "name")
      .matchAnywhere()
      .attributes(["uuid", "name"])
      .where(accessWhere);
    const projects = await builder.execute(search);

    // The My Projects search also matches the organisation names, so their names are suggested too.
    const organisationIds = (
      await Project.findAll({ attributes: ["organisationId"], where: accessWhere, group: ["organisationId"] })
    )
      .map(({ organisationId }) => organisationId)
      .filter(isNotNull);
    const organisations =
      organisationIds.length === 0
        ? []
        : await new FuzzySearchQueryBuilder(Organisation, "name")
            .matchAnywhere()
            .attributes(["uuid", "name"])
            .where({ id: { [Op.in]: organisationIds } })
            .execute(search);

    return [...projects, ...organisations].map(({ uuid, name }) => ({ uuid, name }));
  }

  /** Limits a fuzzy search to the projects the current user may read, based on their permissions. */
  private fuzzySearchAccessWhere(): WhereOptions<Project> | undefined {
    const permissions = this.entitiesService.permissions;
    const frameworkPermissions =
      permissions
        ?.filter(name => name.startsWith("framework-"))
        .map(name => name.substring("framework-".length) as FrameworkKey) ?? [];
    if (frameworkPermissions.length > 0) {
      return { frameworkKey: { [Op.in]: frameworkPermissions } };
    } else if (permissions?.includes("manage-own")) {
      return { id: { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) } };
    } else if (permissions?.includes("projects-manage")) {
      return { id: { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) } };
    }
  }

  async findOne(uuid: string) {
    return await Project.findOne({
      where: { uuid },
      include: [
        { association: "organisation", attributes: ["uuid", "name", "type"] },
        {
          association: "application",
          include: [{ association: "fundingProgramme" }, { association: "formSubmissions" }]
        }
      ]
    });
  }

  async findMany(query: EntityQueryDto) {
    const builder = await this.entitiesService.buildQuery(Project, query, [
      { association: "organisation", attributes: ["uuid", "name", "type"] }
    ]);

    if (query.sort?.field != null) {
      if (["name", "plantingStartDate", "country", "level0Project", "shortName"].includes(query.sort.field)) {
        builder.order([[query.sort.field, query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field === "organisationName") {
        builder.order([["organisation", "name", query.sort.direction ?? "ASC"]]);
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
      builder.where({ id: { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) } });
    } else if (permissions?.includes("projects-manage")) {
      builder.where({ id: { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) } });
    }

    for (const term of SIMPLE_FILTERS) {
      const field = ASSOCIATION_FIELD_MAP[term as keyof typeof ASSOCIATION_FIELD_MAP] ?? term;
      if (query[term] != null) builder.where({ [field]: query[term] });
    }

    if (query.country != null) {
      builder.where({ id: { [Op.in]: Project.forCountry(query.country) } });
    }

    if (query.landscape != null && query.landscape.length > 0) {
      const landscapeNames = mapLandscapeCodesToNames(query.landscape);
      builder.where({ landscape: { [Op.in]: landscapeNames } });
    }

    if (query.organisationType != null && query.organisationType.length > 0) {
      builder.where({ "$organisation.type$": { [Op.in]: query.organisationType } });
    }

    if (query.cohort != null && query.cohort.length > 0) {
      builder.where({ cohort: { [Op.in]: query.cohort } });
    }

    if (query.shortName != null) {
      builder.where({ shortName: query.shortName });
    }

    if (query.search != null || query.searchFilter != null) {
      builder.where({ name: { [Op.like]: `%${query.search ?? query.searchFilter}%` } });
    }

    if (query.plantingStatus != null) {
      builder.where({
        uuid: { [Op.in]: ProjectReport.projectUuidsForLatestApprovedPlantingStatus(query.plantingStatus) }
      });
    }

    if (query.polygonDataSubmission != null) {
      builder.where({ polygonDataSubmission: query.polygonDataSubmission });
    }

    if (query.readyForBaseline != null) {
      builder.where({ readyForBaseline: query.readyForBaseline });
    }

    return { models: await builder.execute(), paginationTotal: await builder.paginationTotal() };
  }

  /**
   * Adds an index of the projects with at least one nursery matching the query's filters. Each project
   * has its nursery counts and seedlings grown (for all nurseries and for the matching ones), which the
   * nurseries index needs for each project section header.
   */
  async addNurseriesMetaIndex(document: DocumentBuilder, query: NurseriesMetaQueryDto) {
    const indexData = {
      resource: getDtoType(ProjectNurseriesMetaDto),
      requestPath: `/entities/v3/${this.resource}/nurseriesMeta${getStableRequestQuery(query)}`,
      pageNumber: query.page?.number ?? 1
    };

    const matchingNurseries = await Nursery.findAll({
      attributes: ["id", "projectId"],
      where: this.nurseriesMetaWhere(query),
      include: NURSERIES_META_PROJECT_INCLUDE
    });
    const projectIds = [...new Set(matchingNurseries.map(({ projectId }) => projectId))];
    if (projectIds.length === 0) {
      document.addIndex({ ...indexData, total: 0, ids: [] });
      return;
    }

    const builder = PaginatedQueryBuilder.forNumberPage(Project, query.page, [
      { association: "organisation", attributes: ["name"] }
    ])
      .attributes(["id", "uuid", "name", "frameworkKey", "organisationId"])
      .where({ id: { [Op.in]: projectIds } });
    if (query.projectUuid != null) builder.where({ uuid: query.projectUuid });
    const [projects, total] = await Promise.all([builder.execute(), builder.paginationTotal()]);

    if (projects.length > 0) {
      const pageProjectIds = projects.map(({ id }) => id);
      const matchingNurseryIds = new Set(matchingNurseries.map(({ id }) => id));
      const nurseries = await Nursery.findAll({
        attributes: ["id", "projectId", "status", "updateRequestStatus"],
        where: { projectId: { [Op.in]: pageProjectIds } }
      });
      const seedlingsByNursery = await this.seedlingsGrownByNursery(nurseries.map(({ id }) => id));
      const seedlingsGoalByNursery = await this.seedlingsGoalByNursery(
        nurseries.filter(({ status }) => Nursery.APPROVED_STATUSES.includes(status)).map(({ id }) => id)
      );
      const nurseriesByProject = groupBy(nurseries, "projectId");

      for (const { id, uuid, name, frameworkKey, organisation } of projects) {
        const projectNurseries = nurseriesByProject[id] ?? [];
        const matchingProjectNurseries = projectNurseries.filter(({ id: nurseryId }) =>
          matchingNurseryIds.has(nurseryId)
        );
        document.addData(
          uuid,
          new ProjectNurseriesMetaDto({
            uuid,
            name,
            organisationName: organisation?.name ?? null,
            frameworkKey: frameworkKey ?? null,
            nurseriesTotal: projectNurseries.length,
            nurseriesMatching: matchingProjectNurseries.length,
            nurseriesRequiringAttention: matchingProjectNurseries.filter(entityNeedsAction).length,
            seedlingsGrownTotal: sumBy(projectNurseries, ({ id: nurseryId }) => seedlingsByNursery.get(nurseryId) ?? 0),
            seedlingsGrownMatching: sumBy(
              matchingProjectNurseries,
              ({ id: nurseryId }) => seedlingsByNursery.get(nurseryId) ?? 0
            ),
            seedlingsGrownGoalTotal: sumBy(
              projectNurseries.filter(({ status }) => Nursery.APPROVED_STATUSES.includes(status)),
              ({ id: nurseryId }) => seedlingsGoalByNursery.get(nurseryId) ?? 0
            )
          })
        );
      }
    }

    document.addIndex({ ...indexData, total, ids: projects.map(({ uuid }) => uuid) });
  }

  /** The same permission scope the entity index applies, so the meta lists only what the user can see. */
  private metaPermissionScope(): WhereOptions[] {
    const permissions = this.entitiesService.permissions;
    const frameworkPermissions =
      permissions
        ?.filter(name => name.startsWith("framework-"))
        .map(name => name.substring("framework-".length) as FrameworkKey) ?? [];
    if (frameworkPermissions.length > 0) return [{ frameworkKey: { [Op.in]: frameworkPermissions } }];
    if (permissions?.includes("manage-own")) {
      return [{ projectId: { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) } }];
    }
    if (permissions?.includes("projects-manage")) {
      return [{ projectId: { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) } }];
    }
    return [];
  }

  private nurseriesMetaWhere(query: NurseriesMetaQueryDto): WhereOptions {
    const clauses: WhereOptions[] = [...this.metaPermissionScope()];
    if (query.needsAction === true) {
      // The statuses and update request statuses select the needs action groups instead.
      clauses.push(entityNeedsActionWhere(query.status, query.updateRequestStatus));
    } else {
      if (query.status != null && query.status.length > 0) clauses.push({ status: { [Op.in]: query.status } });
      if (query.updateRequestStatus != null && query.updateRequestStatus.length > 0) {
        clauses.push({ updateRequestStatus: { [Op.in]: query.updateRequestStatus } });
      }
    }
    if (query.search != null && query.search !== "") {
      const pattern = `%${query.search}%`;
      clauses.push({
        [Op.or]: [
          { name: { [Op.like]: pattern } },
          { "$project.name$": { [Op.like]: pattern } },
          { "$project.organisation.name$": { [Op.like]: pattern } }
        ]
      });
    }
    return clauses.length === 0 ? {} : { [Op.and]: clauses };
  }

  /**
   * Seedlings grown per nursery, summed from the visible nursery-seedling tree species of its approved
   * reports. Matches the per-nursery value the nursery index and detail pages show.
   */
  /**
   * The seedlings goal for each nursery, keyed by nursery id: the "Tree Species (Nursery)" amounts entered on the
   * nursery itself (not on its reports).
   */
  private async seedlingsGoalByNursery(nurseryIds: number[]) {
    const totals = new Map<number, number>();
    if (nurseryIds.length === 0) return totals;

    const treeSpecies = await TreeSpecies.visible()
      .collection("nursery-seedling")
      .findAll({
        where: { speciesableType: Nursery.LARAVEL_TYPE, speciesableId: { [Op.in]: nurseryIds } },
        attributes: ["speciesableId", "amount"]
      });
    for (const { speciesableId, amount } of treeSpecies) {
      totals.set(speciesableId, (totals.get(speciesableId) ?? 0) + (amount ?? 0));
    }
    return totals;
  }

  private async seedlingsGrownByNursery(nurseryIds: number[]) {
    const totals = new Map<number, number>();
    if (nurseryIds.length === 0) return totals;

    const reports = await NurseryReport.nurseries(nurseryIds)
      .approved()
      .findAll({ attributes: ["id", "nurseryId"] });
    if (reports.length === 0) return totals;
    const nurseryIdByReportId = new Map(reports.map(({ id, nurseryId }) => [id, nurseryId]));

    const treeSpecies = await TreeSpecies.visible()
      .collection("nursery-seedling")
      .nurseryReports(reports.map(({ id }) => id))
      .findAll({ attributes: ["speciesableId", "amount"] });
    for (const { speciesableId, amount } of treeSpecies) {
      const nurseryId = nurseryIdByReportId.get(speciesableId);
      if (nurseryId == null) continue;
      totals.set(nurseryId, (totals.get(nurseryId) ?? 0) + (amount ?? 0));
    }
    return totals;
  }

  /**
   * Adds an index of the projects with at least one site matching the query's filters. Each project has
   * its site counts and trees planted / hectares restored totals (for all sites and for the matching ones),
   * which the sites index needs for each project section header.
   */
  async addSitesMetaIndex(document: DocumentBuilder, query: SitesMetaQueryDto) {
    const indexData = {
      resource: getDtoType(ProjectSitesMetaDto),
      requestPath: `/entities/v3/${this.resource}/sitesMeta${getStableRequestQuery(query)}`,
      pageNumber: query.page?.number ?? 1
    };

    const matchingSites = await Site.findAll({
      attributes: ["id", "projectId"],
      where: this.sitesMetaWhere(query),
      include: SITES_META_PROJECT_INCLUDE
    });
    const projectIds = [...new Set(matchingSites.map(({ projectId }) => projectId))];
    if (projectIds.length === 0) {
      document.addIndex({ ...indexData, total: 0, ids: [] });
      return;
    }

    const builder = PaginatedQueryBuilder.forNumberPage(Project, query.page, [
      { association: "organisation", attributes: ["name"] }
    ])
      .attributes(["id", "uuid", "name", "frameworkKey", "organisationId"])
      .where({ id: { [Op.in]: projectIds } });
    if (query.projectUuid != null) builder.where({ uuid: query.projectUuid });
    const [projects, total] = await Promise.all([builder.execute(), builder.paginationTotal()]);

    if (projects.length > 0) {
      const pageProjectIds = projects.map(({ id }) => id);
      const matchingSiteIds = new Set(matchingSites.map(({ id }) => id));
      const sites = await Site.findAll({
        attributes: ["id", "uuid", "projectId", "status", "updateRequestStatus", "aNatRegeneration"],
        where: { projectId: { [Op.in]: pageProjectIds } }
      });

      const siteProcessor = this.entitiesService.createEntityProcessor("sites");
      if (!(siteProcessor instanceof SiteProcessor)) {
        throw new InternalServerErrorException("Site processor is not available");
      }
      const metricsBySiteUuid = await siteProcessor.getProgressMetrics(sites);
      const metricsOf = (site: Site) =>
        metricsBySiteUuid.get(site.uuid) ?? {
          treesPlantedCount: 0,
          totalHectaresRestoredSum: 0,
          combinedWorkdayCount: 0,
          treesRestoredPpc: 0
        };
      const sitesByProject = groupBy(sites, "projectId");

      for (const { id, uuid, name, frameworkKey, organisation } of projects) {
        const projectSites = sitesByProject[id] ?? [];
        const matchingProjectSites = projectSites.filter(({ id: siteId }) => matchingSiteIds.has(siteId));
        // The header's filtered totals only count approved sites, as the site index always has.
        const approvedMatchingSites = matchingProjectSites.filter(({ status }) => status === "approved");
        // The ANR goal is entered per site, so it totals every approved site in the project, not just the matches.
        const approvedProjectSites = projectSites.filter(({ status }) => status === "approved");
        document.addData(
          uuid,
          new ProjectSitesMetaDto({
            uuid,
            name,
            organisationName: organisation?.name ?? null,
            frameworkKey: frameworkKey ?? null,
            sitesTotal: projectSites.length,
            sitesMatching: matchingProjectSites.length,
            sitesRequiringAttention: matchingProjectSites.filter(entityNeedsAction).length,
            treesPlantedTotal: sumBy(projectSites, site => metricsOf(site).treesPlantedCount),
            treesPlantedMatching: sumBy(approvedMatchingSites, site => metricsOf(site).treesPlantedCount),
            hectaresRestoredTotal: sumBy(projectSites, site => metricsOf(site).totalHectaresRestoredSum),
            hectaresRestoredMatching: sumBy(approvedMatchingSites, site => metricsOf(site).totalHectaresRestoredSum),
            workdaysMatching: sumBy(approvedMatchingSites, site => metricsOf(site).combinedWorkdayCount),
            treesRestoredPpcMatching: sumBy(approvedMatchingSites, site => metricsOf(site).treesRestoredPpc),
            aNatRegenerationGoalTotal: sumBy(approvedProjectSites, site => site.aNatRegeneration ?? 0)
          })
        );
      }
    }

    document.addIndex({ ...indexData, total, ids: projects.map(({ uuid }) => uuid) });
  }

  private sitesMetaWhere(query: SitesMetaQueryDto): WhereOptions {
    const clauses: WhereOptions[] = [...this.metaPermissionScope()];
    if (query.needsAction === true) {
      // The statuses and update request statuses select the needs action groups instead.
      clauses.push(entityNeedsActionWhere(query.status, query.updateRequestStatus));
    } else {
      if (query.status != null && query.status.length > 0) clauses.push({ status: { [Op.in]: query.status } });
      if (query.updateRequestStatus != null && query.updateRequestStatus.length > 0) {
        clauses.push({ updateRequestStatus: { [Op.in]: query.updateRequestStatus } });
      }
    }
    if (query.search != null && query.search !== "") {
      const pattern = `%${query.search}%`;
      clauses.push({
        [Op.or]: [{ name: { [Op.like]: pattern } }, { "$project.name$": { [Op.like]: pattern } }]
      });
    }
    return clauses.length === 0 ? {} : { [Op.and]: clauses };
  }

  /**
   * Adds an index of the projects matching the query's filters, with only what the My Projects cards show. Kept apart
   * from the entity index, whose light DTOs don't need these metrics.
   */
  async addProjectsMetaIndex(document: DocumentBuilder, query: ProjectsMetaQueryDto) {
    const builder = PaginatedQueryBuilder.forNumberPage(Project, query.page, [
      { association: "organisation", attributes: ["name"] }
    ])
      .attributes([
        "id",
        "uuid",
        "name",
        "frameworkKey",
        "organisationId",
        "status",
        "level0Project",
        "survivalRate",
        "jobsCreatedGoal"
      ])
      .where(this.projectsMetaWhere(query));
    const [projects, total] = await Promise.all([builder.execute(), builder.paginationTotal()]);
    if (projects.length > 0) await this.entitiesService.authorize("read", projects);

    const [siteProgress, reportProgress, goals, nurseryTotals, siteTotals] = await Promise.all([
      this.siteProgressByProject(projects),
      this.reportProgressByProject(projects),
      this.restorationGoalsByProject(projects),
      this.countByProject(Nursery, projects),
      this.countByProject(Site, projects)
    ]);

    for (const project of projects) {
      const { combinedWorkdayCount: siteWorkdays, ...siteMetrics } = siteProgress[project.id];
      const { combinedWorkdayCount: projectWorkdays, ...reportMetrics } = reportProgress[project.id];
      const { treesGrownGoal, totalHectaresRestoredGoal } = goals[project.id];
      document.addData(
        project.uuid,
        new ProjectMetaDto({
          uuid: project.uuid,
          name: project.name,
          organisationName: project.organisationName ?? null,
          frameworkKey: project.frameworkKey ?? null,
          status: project.status,
          level0Project: project.level0Project,
          jobsCreatedGoal: project.jobsCreatedGoal,
          treesGrownGoal,
          totalHectaresRestoredGoal,
          totalSites: siteTotals.get(project.id) ?? 0,
          totalNurseries: nurseryTotals.get(project.id) ?? 0,
          combinedWorkdayCount: siteWorkdays + projectWorkdays,
          ...siteMetrics,
          ...reportMetrics
        })
      );
    }

    document.addIndex({
      resource: getDtoType(ProjectMetaDto),
      requestPath: `/entities/v3/${this.resource}/projectsMeta${getStableRequestQuery(query)}`,
      pageNumber: query.page?.number ?? 1,
      total,
      ids: projects.map(({ uuid }) => uuid)
    });
  }

  /** The programmes and countries of the projects the My Projects index can list, in one grouped query. */
  async getProjectsMetaFilterOptions() {
    // Without a scope the index relies on authorizing the listed projects, so nothing is offered here.
    if (this.metaPermissionScope().length === 0) {
      return new ProjectMetaFilterOptionsDto({ frameworkKeys: [], countries: [] });
    }

    const combinations = await Project.findAll({
      attributes: ["frameworkKey", "level0Project"],
      where: this.projectsMetaWhere({}),
      group: ["Project.framework_key", "Project.level_0_project"]
    });
    return new ProjectMetaFilterOptionsDto({
      frameworkKeys: uniq(combinations.map(({ frameworkKey }) => frameworkKey).filter(isNotNull)).sort(),
      countries: uniq(combinations.flatMap(({ level0Project }) => level0Project ?? [])).sort()
    });
  }

  /**
   * Organisation members may read every project of their own organisation (see ProjectPolicy), so an
   * organisation's metrics include the projects they haven't been added to.
   */
  private withOwnOrganisationProjects(scope: WhereOptions[]): WhereOptions[] {
    if (scope.length === 0 || this.entitiesService.permissions?.includes("manage-own") !== true) return scope;

    const userId = this.entitiesService.userId as number;
    const ownOrganisationId = Subquery.select(User, "organisationId").eq("id", userId).literal;
    return [{ [Op.or]: [...scope, { organisationId: { [Op.in]: ownOrganisationId } }] }];
  }

  private projectsMetaWhere(query: ProjectsMetaQueryDto): WhereOptions {
    // The meta scope is written for the models that belong to a project.
    const scope: WhereOptions[] = this.metaPermissionScope().map(scope =>
      mapKeys(scope as Dictionary<unknown>, (_, key) => (key === "projectId" ? "id" : key))
    );
    const clauses = query.organisationUuid == null ? scope : this.withOwnOrganisationProjects(scope);
    if (query.search != null && query.search !== "") {
      const pattern = `%${query.search}%`;
      clauses.push({ [Op.or]: [{ name: { [Op.like]: pattern } }, { "$organisation.name$": { [Op.like]: pattern } }] });
    }
    if (query.status != null && query.status.length > 0) clauses.push({ status: { [Op.in]: query.status } });
    if (query.frameworkKey != null && query.frameworkKey.length > 0) {
      clauses.push({ frameworkKey: { [Op.in]: query.frameworkKey } });
    }
    if (query.organisationUuid != null) {
      const organisationId = Subquery.select(Organisation, "id").eq("uuid", query.organisationUuid).literal;
      clauses.push({ organisationId: { [Op.in]: organisationId } });
    }
    if (query.country != null && query.country.length > 0) {
      clauses.push({ [Op.or]: query.country.map(country => ({ id: { [Op.in]: Project.forCountry(country) } })) });
    }
    if (query.plantingStatus != null && query.plantingStatus.length > 0) {
      clauses.push({ [Op.or]: query.plantingStatus.map(plantingStatusWhere) });
    }
    return clauses.length === 0 ? {} : { [Op.and]: clauses };
  }

  /** The metrics of the approved sites, totalled for each project id. */
  private async siteProgressByProject(projects: Project[]) {
    const sites = await Site.approved().findAll({
      attributes: ["id", "uuid", "projectId"],
      where: { projectId: { [Op.in]: projects.map(({ id }) => id) } }
    });
    const siteProcessor = this.entitiesService.createEntityProcessor("sites");
    if (!(siteProcessor instanceof SiteProcessor)) {
      throw new InternalServerErrorException("Site processor is not available");
    }
    const siteReports = await SiteReport.approved()
      .sites(sites.map(({ id }) => id))
      .findAll({ attributes: ["id", "siteId", "numTreesRegenerating"] });
    const [metricsBySiteUuid, seedings] = await Promise.all([
      siteProcessor.getProgressMetrics(sites),
      Seeding.visible()
        .siteReports(siteReports.map(({ id }) => id))
        .findAll({ attributes: ["seedableId", "amount"] })
    ]);

    const sitesByProject = groupBy(sites, "projectId");
    const siteReportsBySite = groupBy(siteReports, "siteId");
    const seedingsBySiteReport = groupBy(seedings, "seedableId");
    return Object.fromEntries(
      projects.map(({ id }) => {
        const projectSites = sitesByProject[id] ?? [];
        const projectSiteReports = projectSites.flatMap(site => siteReportsBySite[site.id] ?? []);
        const metrics = projectSites.map(({ uuid }) => metricsBySiteUuid.get(uuid));
        return [
          id,
          {
            treesPlantedCount: sumBy(metrics, site => site?.treesPlantedCount ?? 0),
            totalHectaresRestoredSum: sumBy(metrics, site => site?.totalHectaresRestoredSum ?? 0),
            combinedWorkdayCount: sumBy(metrics, site => site?.combinedWorkdayCount ?? 0),
            regeneratedTreesCount: sumBy(projectSiteReports, report => report.numTreesRegenerating ?? 0),
            seedsPlantedCount: sumBy(projectSiteReports, report => sumBy(seedingsBySiteReport[report.id], "amount"))
          }
        ];
      })
    );
  }

  /** The planting status, jobs and workdays from the approved project reports, for each project id. */
  private async reportProgressByProject(projects: Project[]) {
    const projectIds = projects.map(({ id }) => id);
    const hbfIds = projects.filter(({ frameworkKey }) => frameworkKey === HBF).map(({ id }) => id);

    const [reportTotals, plantingReports, selfReported, workdays, hbfJobs, jobs] = await Promise.all([
      this.countByProject(ProjectReport, projects),
      ProjectReport.approved()
        .projectsIds(projectIds)
        .findAll({
          attributes: ["projectId", "plantingStatus"],
          where: { plantingStatus: { [Op.ne]: null } },
          order: [["dueAt", "DESC"]]
        }),
      ProjectReport.approved()
        .projectsIds(projectIds)
        .dueBefore(Tracking.DEMOGRAPHIC_COUNT_CUTOFF)
        .findAll({ attributes: ["projectId", "workdaysPaid", "workdaysVolunteer"] }),
      this.demographicsByProject(
        projectIds,
        { type: Tracking.WORKDAYS_TYPE },
        { dueAt: { [Op.gte]: Tracking.DEMOGRAPHIC_COUNT_CUTOFF } }
      ),
      this.demographicsByProject(hbfIds, { type: Tracking.WORKDAYS_TYPE, collection: DIRECT }),
      this.demographicsByProject(difference(projectIds, hbfIds), { type: Tracking.JOBS_TYPE })
    ]);

    const plantingReportsByProject = groupBy(plantingReports, "projectId");
    const selfReportedByProject = groupBy(selfReported, "projectId");
    return Object.fromEntries(
      projectIds.map(id => [
        id,
        {
          plantingStatus: plantingReportsByProject[id]?.[0].plantingStatus ?? null,
          totalProjectReports: reportTotals.get(id) ?? 0,
          totalJobsCreated: hbfJobs.get(id) ?? jobs.get(id) ?? 0,
          combinedWorkdayCount:
            (workdays.get(id) ?? 0) +
            sumBy(
              selfReportedByProject[id],
              ({ workdaysPaid, workdaysVolunteer }) => (workdaysPaid ?? 0) + (workdaysVolunteer ?? 0)
            )
        }
      ])
    );
  }

  /** The gender total of the visible demographics on the approved project reports, keyed by project id. */
  private async demographicsByProject(
    projectIds: number[],
    tracking: { type: TrackingType; collection?: string },
    reportWhere: WhereOptions<ProjectReport> = {}
  ) {
    const totals = new Map<number, number>();
    const reports = await ProjectReport.approved()
      .projectsIds(projectIds)
      .findAll({ attributes: ["id", "projectId"], where: reportWhere });
    if (reports.length === 0) return totals;

    const trackings = await Tracking.forAll(reports)
      .domain("demographics")
      .findAll({ attributes: ["id", "trackableId"], where: { ...tracking, hidden: false } });
    const entries = await TrackingEntry.gender().findAll({
      attributes: ["trackingId", "amount"],
      where: { trackingId: { [Op.in]: trackings.map(({ id }) => id) } }
    });

    const entriesByTracking = groupBy(entries, "trackingId");
    const trackingsByReport = groupBy(trackings, "trackableId");
    for (const { id, projectId } of reports) {
      const amount = sumBy(trackingsByReport[id], tracking => sumBy(entriesByTracking[tracking.id], "amount"));
      totals.set(projectId, (totals.get(projectId) ?? 0) + amount);
    }
    return totals;
  }

  private async restorationGoalsByProject(projects: Project[]) {
    if (projects.length === 0) return {};

    const trackings = await Tracking.forAll(projects)
      .domain("restoration")
      .type(RESTORATION_GOAL_TYPES)
      .collection("all")
      .findAll({ include: [{ association: "entries" }] });
    const trackingsByProject = groupBy(trackings, "trackableId");
    return Object.fromEntries(
      projects.map(project => [
        project.id,
        this.calculateRestorationGoals(project, trackingsByProject[project.id] ?? [])
      ])
    );
  }

  private async countByProject(model: typeof Site | typeof Nursery | typeof ProjectReport, projects: Project[]) {
    const rows = (await (model as ModelCtor).findAll({
      attributes: ["projectId", [fn("COUNT", col("id")), "count"]],
      where: { projectId: { [Op.in]: projects.map(({ id }) => id) } },
      group: ["projectId"],
      raw: true
    })) as unknown as { projectId: number; count: number }[];
    return new Map(rows.map(({ projectId, count }) => [projectId, Number(count)]));
  }

  /**
   * Adds an index of report meta for all projects with at least one project, site or nursery report
   * matching the query's filters. Only sites / nurseries with at least one matching report are
   * listed. If no statuses are requested, reports requiring attention (due, draft or
   * information-required, on the report or on its update request) are counted.
   */
  async addReportsMetaIndex(document: DocumentBuilder, query: ReportsMetaQueryDto) {
    const filter = this.entitiesService.reportFilter(query);
    const requestedTypes = query.reportTypes ?? [];
    const reportTypes = REPORTS_META_TYPES.filter(type => requestedTypes.length === 0 || requestedTypes.includes(type));
    const includeProjectReports = reportTypes.includes("projectReports");
    const includeSites = reportTypes.includes("siteReports");
    const includeNurseries = reportTypes.includes("nurseryReports");
    const indexData = {
      resource: getDtoType(ProjectReportMetaDto),
      requestPath: `/entities/v3/${this.resource}/reportsMeta${getStableRequestQuery(query)}`,
      pageNumber: query.page?.number ?? 1
    };

    if (filter == null || reportTypes.length === 0) {
      document.addIndex({ ...indexData, total: 0, ids: [] });
      return;
    }

    const builder = PaginatedQueryBuilder.forNumberPage(Project, query.page, [
      { association: "organisation", attributes: ["name"] }
    ])
      .attributes(["id", "uuid", "name", "frameworkKey", "organisationId", "status"])
      .where({ id: { [Op.in]: filteredProjectsSubquery(reportTypes, filter).literal } });
    const [projects, total] = await Promise.all([builder.execute(), builder.paginationTotal()]);

    if (projects.length > 0) {
      await this.entitiesService.authorize("read", projects);

      const pageFilter = {
        ...filter,
        requiresAttention: filter.requiresAttention === true || filter.statuses == null,
        projectIds: projects.map(({ id }) => id)
      };
      const parentWhere = (type: "siteReports" | "nurseryReports") => ({
        id: { [Op.in]: filteredReportsSubquery(type, "parent", pageFilter).literal }
      });
      const attributes = ["id", "uuid", "name", "projectId"];
      const emptyCounts = new Map<number, number>();
      const [projectCounts, sites, nurseries, siteCounts, nurseryCounts] = await Promise.all([
        includeProjectReports ? countReportsByParent("projectReports", pageFilter) : emptyCounts,
        includeSites ? Site.findAll({ where: parentWhere("siteReports"), attributes }) : [],
        includeNurseries ? Nursery.findAll({ where: parentWhere("nurseryReports"), attributes }) : [],
        includeSites ? countReportsByParent("siteReports", pageFilter) : emptyCounts,
        includeNurseries ? countReportsByParent("nurseryReports", pageFilter) : emptyCounts
      ]);

      const sitesByProject = groupBy(sites, "projectId");
      const nurseriesByProject = groupBy(nurseries, "projectId");
      for (const { id, uuid, name, organisation } of projects) {
        document.addData(
          uuid,
          new ProjectReportMetaDto({
            uuid,
            organisationName: organisation?.name ?? null,
            project: { name, reportsRequiringAttention: projectCounts.get(id) ?? 0 },
            sites: reportMetaMap(sitesByProject[id], siteCounts),
            nurseries: reportMetaMap(nurseriesByProject[id], nurseryCounts)
          })
        );
      }
    }

    document.addIndex({ ...indexData, total, ids: projects.map(({ uuid }) => uuid) });
  }

  async update(project: Project, update: ProjectUpdateAttributes) {
    if (update.isTest != null) {
      if (!(await this.entitiesService.isFrameworkAdmin(project))) {
        // Only framework admins can set the isTest flag.
        throw new UnauthorizedException();
      }

      project.isTest = update.isTest;
    }

    const prevSubmission = project.polygonDataSubmission;
    const prevBaseline = project.readyForBaseline;
    const prevQaStatuses = Object.fromEntries(PROJECT_QA_STATUS_FIELDS.map(field => [field, project[field]])) as Record<
      ProjectQaStatusField,
      string | null
    >;
    let submissionChanged = false;
    let baselineChanged = false;
    const changedQaStatusFields: ProjectQaStatusField[] = [];
    const handoffComment = update.polygonHandoffComment ?? null;

    if (update.polygonDataSubmission !== undefined && update.polygonDataSubmission !== prevSubmission) {
      project.polygonDataSubmission = update.polygonDataSubmission;
      submissionChanged = true;
    }

    if (update.readyForBaseline !== undefined && update.readyForBaseline !== prevBaseline) {
      project.readyForBaseline = update.readyForBaseline;
      baselineChanged = true;
    }

    for (const field of PROJECT_QA_STATUS_FIELDS) {
      const nextValue = update[field];
      if (nextValue !== undefined && nextValue !== prevQaStatuses[field]) {
        project[field] = nextValue;
        changedQaStatusFields.push(field);
      }
    }

    await super.update(project, update);

    if (!submissionChanged && !baselineChanged && changedQaStatusFields.length === 0 && handoffComment == null) {
      return;
    }

    const userId = this.entitiesService.userId;
    const user =
      userId != null
        ? await User.findByPk(userId, { attributes: ["id", "emailAddress", "firstName", "lastName"] })
        : null;

    const auditRows: Array<Partial<AuditStatus>> = [];

    let commentHasBeenSaved = false;

    if (submissionChanged) {
      auditRows.push({
        auditableType: Project.LARAVEL_TYPE,
        auditableId: project.id,
        userId: user?.id ?? null,
        createdBy: user?.emailAddress ?? null,
        firstName: user?.firstName ?? null,
        lastName: user?.lastName ?? null,
        comment: handoffComment,
        status: project.polygonDataSubmission,
        oldStatus: prevSubmission,
        newStatus: project.polygonDataSubmission,
        type: POLYGON_DATA_SUBMISSION_AUDIT_TYPE,
        isActive: null
      });
      commentHasBeenSaved = true;
    }
    if (baselineChanged) {
      const baselineStatus = project.readyForBaseline === true ? "yes" : "no";
      auditRows.push({
        auditableType: Project.LARAVEL_TYPE,
        auditableId: project.id,
        userId: user?.id ?? null,
        createdBy: user?.emailAddress ?? null,
        firstName: user?.firstName ?? null,
        lastName: user?.lastName ?? null,
        comment: handoffComment,
        status: baselineStatus,
        oldStatus: prevBaseline == null ? null : prevBaseline ? "yes" : "no",
        newStatus: baselineStatus,
        type: READY_FOR_BASELINE_AUDIT_TYPE,
        isActive: null
      });
      commentHasBeenSaved = true;
    }
    for (const field of changedQaStatusFields) {
      auditRows.push({
        auditableType: Project.LARAVEL_TYPE,
        auditableId: project.id,
        userId: user?.id ?? null,
        createdBy: user?.emailAddress ?? null,
        firstName: user?.firstName ?? null,
        lastName: user?.lastName ?? null,
        comment: handoffComment,
        status: project[field],
        oldStatus: prevQaStatuses[field],
        newStatus: project[field],
        type: PROJECT_QA_STATUS_FIELD_AUDIT_TYPE[field],
        isActive: null
      });
      commentHasBeenSaved = true;
    }

    if (!commentHasBeenSaved && handoffComment != null) {
      const latestPolygonValidation = await AuditStatus.findOne({
        where: {
          auditableType: Project.LARAVEL_TYPE,
          auditableId: project.id,
          type: {
            [Op.in]: [
              POLYGON_DATA_SUBMISSION_AUDIT_TYPE,
              READY_FOR_BASELINE_AUDIT_TYPE,
              ...Object.values(PROJECT_QA_STATUS_FIELD_AUDIT_TYPE)
            ]
          }
        },
        order: [["updatedAt", "DESC"]],
        attributes: ["status", "type"]
      });
      let status = "no";
      let type = READY_FOR_BASELINE_AUDIT_TYPE;
      if (latestPolygonValidation != null) {
        status = latestPolygonValidation.status ?? "no";
        type = latestPolygonValidation.type as AuditStatusType;
      }
      auditRows.push({
        auditableType: Project.LARAVEL_TYPE,
        auditableId: project.id,
        userId: user?.id ?? null,
        createdBy: user?.emailAddress ?? null,
        firstName: user?.firstName ?? null,
        lastName: user?.lastName ?? null,
        comment: handoffComment,
        type: type as AuditStatusType,
        status,
        isActive: null
      });
    }

    if (auditRows.length > 0) {
      await AuditStatus.bulkCreate(auditRows as CreationAttributes<AuditStatus>[]);
    }
  }

  async processSideload(
    document: DocumentBuilder,
    model: Project,
    entity: ProcessableEntity,
    pageSize: number
  ): Promise<void> {
    if (!["sites", "nurseries"].includes(entity)) {
      throw new BadRequestException("Projects only support sideloading associated sites and nurseries");
    }
    const processor = this.entitiesService.createEntityProcessor(entity);
    await processor.addIndex(document, { page: { size: pageSize }, projectUuid: model.uuid }, true);
  }

  async getLightDto(project: Project, associatedData: object = {}) {
    const projectId = project.id;
    const totalHectaresRestoredSum =
      (await SitePolygon.active().approved().sites(Site.approvedUuidsSubquery(projectId)).sum("calcArea")) ?? 0;
    const lastReport = await this.getLastReport(projectId);
    const plantingStatus = resolveReportPlantingStatus(lastReport);

    const dto = new ProjectLightDto(project, {
      totalHectaresRestoredSum,
      treesPlantedCount: 0,
      plantingStatus,
      ...associatedData
    });

    return {
      id: project.uuid,
      dto
    };
  }

  async getFullDto(project: Project) {
    const projectId = project.id;
    const approvedSitesQuery = Site.approvedIdsSubquery(projectId);
    const approvedSiteReportsQuery = SiteReport.approvedIdsSubquery(approvedSitesQuery);

    const approvedSites = await Site.approved()
      .project(projectId)
      .findAll({ attributes: ["id", "name"] });

    const approvedSiteReports =
      approvedSites.length === 0
        ? ([] as unknown as Dictionary<SiteReport[]>)
        : groupBy(
            await SiteReport.approved()
              .sites(approvedSitesQuery)
              .findAll({ attributes: ["id", "siteId", "numTreesRegenerating"] }),
            "siteId"
          );

    const assistedNaturalRegenerationList: ANRDto[] = approvedSites.map(({ id, name }) => ({
      name: name ?? "",
      treeCount: sumBy(approvedSiteReports[id], "numTreesRegenerating") ?? 0
    }));
    const regeneratedTreesCount = sumBy(assistedNaturalRegenerationList, "treeCount");
    const treesPlantedCount =
      (await TreeSpecies.visible().collection("tree-planted").siteReports(approvedSiteReportsQuery).sum("amount")) ?? 0;
    const treesRegeneratingSpeciesCount =
      (await TreeSpecies.visible().collection("anr").siteReports(approvedSiteReportsQuery).sum("amount")) ?? 0;
    const seedsPlantedCount = (await Seeding.visible().siteReports(approvedSiteReportsQuery).sum("amount")) ?? 0;
    const treesSeedlingsGrownCount =
      (await TreeSpecies.visible()
        .collection("nursery-seedling")
        .nurseryReports(NurseryReport.approvedIdsSubquery(Nursery.approvedIdsSubquery(projectId)))
        .sum("amount")) ?? 0;
    const lastReport = await this.getLastReport(projectId);
    const lastReportSurvivalRate = await this.getLastReportSurvivalRate(projectId);
    const plantingStatus = resolveReportPlantingStatus(lastReport);

    const treesToBePlantedSpeciesGoalTotal =
      (await TreeSpecies.visible().collection("tree-planted").for(project).sum("amount")) ?? 0;
    const treesSeedlingsGoal =
      (await TreeSpecies.visible()
        .collection("nursery-seedling")
        .nurseries(Nursery.idsSubquery(projectId))
        .sum("amount")) ?? 0;

    const dto = new ProjectFullDto(project, {
      ...(await this.getFeedback(project)),
      plantingStatus,
      lastReportedSurvivalRate: lastReportSurvivalRate?.pctSurvivalToDate ?? null,
      totalSites: approvedSites.length,
      totalNurseries: await Nursery.approved().project(projectId).count(),
      totalOverdueReports: await this.getTotalOverdueReports(project.id),
      totalProjectReports: await ProjectReport.project(projectId).count(),
      treesToBePlantedSpeciesGoalTotal,
      treesSeedlingsGoal,
      fullTimeJobsGoal: await this.getFullTimeJobsGoal(projectId),

      assistedNaturalRegenerationList,
      regeneratedTreesCount,
      treesRegeneratingSpeciesCount,
      treesPlantedCount,
      seedsPlantedCount,
      treesSeedlingsGrownCount,
      treesRestoredPpc:
        regeneratedTreesCount +
        (treesPlantedCount * ((project.survivalRate ?? 0) / 100) +
          (seedsPlantedCount * (project.directSeedingSurvivalRate ?? 0)) / 100),

      totalHectaresRestoredSum:
        (await SitePolygon.active().approved().sites(Site.approvedUuidsSubquery(projectId)).sum("calcArea")) ?? 0,

      workdayCount: await this.getWorkdayCount(project.id),
      selfReportedWorkdayCount: await this.getSelfReportedWorkdayCount(project.id),
      combinedWorkdayCount:
        (await this.getWorkdayCount(project.id, true)) + (await this.getSelfReportedWorkdayCount(project.id, true)),
      totalJobsCreated: await this.getTotalJobs(project.id, project.frameworkKey),

      application: project.application == null ? null : populateDto(new ProjectApplicationDto(), project.application),

      ...(await this.getRestorationGoals(project)),

      ...(this.entitiesService.mapMediaCollection(
        await Media.for(project).findAll(),
        Project.MEDIA,
        "projects",
        project.uuid
      ) as ProjectMedia)
    });

    await this.entitiesService.removeHiddenValues(project, dto);

    return { id: project.uuid, dto };
  }

  protected async getRestorationGoals(project: Project) {
    const trackings = await Tracking.for(project)
      .domain("restoration")
      .type(RESTORATION_GOAL_TYPES)
      .collection("all")
      .findAll({
        include: [{ association: "entries" }]
      });
    return this.calculateRestorationGoals(project, trackings);
  }

  private calculateRestorationGoals(project: Project, trackings: Tracking[]) {
    const hectares = trackings.find(({ type }) => type === "hectares-goal");
    const totalHectaresRestoredGoal = sumBy(
      (hectares?.entries ?? []).filter(({ type }) => type === "years"),
      "amount"
    );

    const trees = trackings.find(({ type }) => type === Tracking.TREES_GOAL_TYPE);
    const treesPlantedGoal = trackings.find(({ type }) => type === Tracking.TREES_PLANTED_GOAL_TYPE);
    // Year entries moved to trees-planted-goal in TM-3721; still sum trees-goal years for unmigrated rows.
    const treesPlantedGoalYears = sumBy(
      [...(treesPlantedGoal?.entries ?? []), ...(trees?.entries ?? [])].filter(({ type }) => type === "years"),
      "amount"
    );
    // trees grown goal is years + anr + direct seeding.
    const treesGrownGoal =
      treesPlantedGoalYears +
      sumBy(
        (trees?.entries ?? []).filter(
          ({ type, subtype }) => type === "strategy" && ["anr", "direct-seeding"].includes(subtype ?? "")
        ),
        "amount"
      );

    const goalTreesRestoredAnr = sumBy(
      (trees?.entries ?? []).filter(({ type, subtype }) => type === "strategy" && subtype === "anr"),
      "amount"
    );
    const survivalRateFraction = (project.survivalRate ?? 0) / 100;
    const treesToBeRestoredGoal = Math.round(treesPlantedGoalYears * survivalRateFraction + goalTreesRestoredAnr);

    const seedsGrownGoal = sumBy(
      (trees?.entries ?? []).filter(({ type, subtype }) => type === "strategy" && subtype === "direct-seeding"),
      "amount"
    );

    // The by-year total also includes the ANR trees, so the planted goal is the "tree-planting" strategy row.
    const treesPlantedGoalStrategy = sumBy(
      (trees?.entries ?? []).filter(({ type, subtype }) => type === "strategy" && subtype === "tree-planting"),
      "amount"
    );

    return {
      totalHectaresRestoredGoal,
      treesGrownGoal,
      treesPlantedGoal: treesPlantedGoalStrategy,
      goalTreesRestoredAnr,
      seedsGrownGoal,
      treesToBeRestoredGoal
    };
  }

  protected async getFullTimeJobsGoal(projectId: number) {
    return (
      (await TrackingEntry.gender().sum("amount", {
        where: {
          trackingId: {
            [Op.in]: Tracking.idsSubquery([projectId], Project.LARAVEL_TYPE, {
              domain: "demographics",
              type: Tracking.JOBS_TYPE,
              collection: FULL_TIME
            })
          }
        }
      })) ?? 0
    );
  }

  protected async getWorkdayCount(projectId: number, useDemographicsCutoff = false) {
    const dueAfter = useDemographicsCutoff ? Tracking.DEMOGRAPHIC_COUNT_CUTOFF : undefined;

    const siteIds = Site.approvedIdsSubquery(projectId);
    const siteReportIds = SiteReport.approvedIdsSubquery(siteIds, { dueAfter });
    const siteReportWorkdays = Tracking.idsSubquery(siteReportIds, SiteReport.LARAVEL_TYPE, {
      domain: "demographics",
      type: Tracking.WORKDAYS_TYPE
    });
    const projectReportIds = ProjectReport.approvedIdsSubquery(projectId, { dueAfter });
    const projectReportWorkdays = Tracking.idsSubquery(projectReportIds, ProjectReport.LARAVEL_TYPE, {
      domain: "demographics",
      type: Tracking.WORKDAYS_TYPE
    });

    return (
      (await TrackingEntry.gender().sum("amount", {
        where: {
          trackingId: {
            [Op.or]: [{ [Op.in]: siteReportWorkdays }, { [Op.in]: projectReportWorkdays }]
          }
        }
      })) ?? 0
    );
  }

  protected async getSelfReportedWorkdayCount(projectId: number, useDemographicsCutoff = false) {
    let SR = SiteReport.approved().sites(Site.approvedIdsSubquery(projectId));
    let PR = ProjectReport.approved().project(projectId);
    if (useDemographicsCutoff) {
      PR = PR.dueBefore(Tracking.DEMOGRAPHIC_COUNT_CUTOFF);
      SR = SR.dueBefore(Tracking.DEMOGRAPHIC_COUNT_CUTOFF);
    }

    const aggregates = [
      { func: "SUM", attr: "workdaysPaid" },
      { func: "SUM", attr: "workdaysVolunteer" }
    ];
    const site = await aggregateColumns(SR, aggregates as Aggregate<SiteReport>[]);
    const project = await aggregateColumns(PR, aggregates as Aggregate<ProjectReport>[]);
    return (
      (site.workdaysPaid ?? 0) +
      (site.workdaysVolunteer ?? 0) +
      (project.workdaysPaid ?? 0) +
      (project.workdaysVolunteer ?? 0)
    );
  }

  protected async getTotalJobs(projectId: number, frameworkKey: FrameworkKey | null) {
    if (frameworkKey === HBF) {
      return (
        (await TrackingEntry.gender().sum("amount", {
          where: {
            trackingId: {
              [Op.in]: Tracking.idsSubquery(ProjectReport.approvedIdsSubquery(projectId), ProjectReport.LARAVEL_TYPE, {
                domain: "demographics",
                type: Tracking.WORKDAYS_TYPE,
                collection: DIRECT
              })
            }
          }
        })) ?? 0
      );
    }
    return (
      (await TrackingEntry.gender().sum("amount", {
        where: {
          trackingId: {
            [Op.in]: Tracking.idsSubquery(ProjectReport.approvedIdsSubquery(projectId), ProjectReport.LARAVEL_TYPE, {
              domain: "demographics",
              type: Tracking.JOBS_TYPE
            })
          }
        }
      })) ?? 0
    );
  }

  protected async getTotalOverdueReports(projectId: number) {
    const countOpts = { where: { dueAt: { [Op.lt]: new Date() } } };
    const pTotal = await ProjectReport.incomplete().project(projectId).count(countOpts);
    const sTotal = await SiteReport.incomplete().sites(Site.approvedIdsSubquery(projectId)).count(countOpts);
    const nTotal = await NurseryReport.incomplete().nurseries(Nursery.approvedIdsSubquery(projectId)).count(countOpts);

    return pTotal + sTotal + nTotal;
  }

  protected async getLastReport(projectId: number) {
    return await ProjectReport.approved()
      .project(projectId)
      .lastReport()
      .findOne({
        where: { plantingStatus: { [Op.ne]: null } },
        attributes: ["plantingStatus", "landscapeCommunityContribution", "communityProgress"]
      });
  }

  protected async getLastReportSurvivalRate(projectId: number) {
    return await ProjectReport.approved()
      .pctSurvivalToDatePositive()
      .project(projectId)
      .lastReport()
      .findOne({ attributes: ["pctSurvivalToDate"] });
  }

  protected async loadAssociationData(
    projectIds: number[]
  ): Promise<Record<number, { treesPlantedCount?: number | null }>> {
    const sites = await Site.approved().findAll({
      where: { projectId: projectIds },
      attributes: ["id", "projectId"]
    });
    if (sites.length === 0) return {};

    const siteIdToProjectId = new Map<number, number>();
    for (const site of sites) {
      siteIdToProjectId.set(site.id, site.projectId);
    }

    const approvedSiteReports = await SiteReport.approved()
      .sites(sites.map(({ id }) => id))
      .findAll({
        attributes: ["id", "siteId"]
      });
    if (approvedSiteReports.length === 0) return {};

    const siteReportIdToProjectId = new Map<number, number>();
    for (const report of approvedSiteReports) {
      const projectId = siteIdToProjectId.get(report.siteId) ?? null;
      if (projectId !== null) {
        siteReportIdToProjectId.set(report.id, projectId);
      }
    }
    const treeSpecies = await TreeSpecies.visible()
      .collection("tree-planted")
      .siteReports(approvedSiteReports.map(r => r.id))
      .findAll({
        attributes: ["speciesableId", [Sequelize.fn("SUM", Sequelize.col("amount")), "amount"]],
        group: ["speciesableId"],
        raw: true
      });

    const associationDtos: Record<number, { treesPlantedCount: number | null }> = {};
    for (const species of treeSpecies) {
      const projectId = siteReportIdToProjectId.get(species.speciesableId);
      if (projectId !== undefined) {
        const dto = associationDtos[projectId];

        if (dto == null) {
          associationDtos[projectId] = { treesPlantedCount: species.amount };
        } else {
          dto.treesPlantedCount = (dto.treesPlantedCount ?? 0) + (species.amount ?? 0);
        }
      }
    }

    return associationDtos;
  }

  async create({ applicationUuid, formUuid }: ProjectCreateAttributes) {
    const form = await Form.findOne({ where: { uuid: formUuid }, attributes: ["frameworkKey", "model"] });
    if (form?.frameworkKey == null || form?.model !== Project.LARAVEL_TYPE) {
      throw new BadRequestException(`Invalid form for project creation: ${formUuid}`);
    }

    const application =
      applicationUuid == null
        ? undefined
        : ((await Application.findOne({ where: { uuid: applicationUuid } })) ?? undefined);
    if (application == null && applicationUuid != null) {
      throw new BadRequestException(`Invalid application for project creation: ${applicationUuid}`);
    }

    const organisation = await this.getProjectCreationOrg(application);
    const attributes: CreationAttributes<Project> = {
      frameworkKey: form.frameworkKey,
      organisationId: organisation.id,
      isTest: organisation.isTest
    };

    const pitch = application == null ? undefined : await ProjectPitch.application(application.id).findOne();
    if (application != null) {
      if (pitch == null) throw new BadRequestException(`No pitch found for application: ${applicationUuid}`);

      for (const attribute of PITCH_COPY_ATTRIBUTES) {
        attributes[attribute] = pitch[attribute];
      }

      // These attributes don't simply copy data from one record to the other with the same name.
      attributes.applicationId = application.id;
      attributes.name = pitch.projectName;
      attributes.boundaryGeojson = pitch.projBoundary;
      attributes.landUseTypes = pitch.landUseTypes ?? pitch.landSystems;
      attributes.restorationStrategy = pitch.restorationStrategy ?? pitch.treeRestorationPractices;
      attributes.country = pitch.projectCountry;
      attributes.plantingStartDate = pitch.expectedActiveRestorationStartDate;
      attributes.plantingEndDate = pitch.expectedActiveRestorationEndDate;
      attributes.description = pitch.descriptionOfProjectTimeline;
      attributes.history = pitch.currLandDegradation;
      attributes.objectives = pitch.projectObjectives;
      attributes.socioeconomicGoals = pitch.projImpactSocieconom;
      attributes.budget = pitch.projectBudget;
      attributes.jobsCreatedGoal = pitch.numJobsCreated;
      attributes.totalHectaresRestoredGoal = pitch.totalHectares;
      attributes.treesGrownGoal = pitch.totalTrees;
      attributes.landTenureProjectArea = pitch.landTenureProjArea;
      attributes.projImpactBiodiv = pitch.biodiversityImpact;
      attributes.level0Project = pitch.level0Proposed;
      attributes.level1Project = pitch.level1Proposed;
      attributes.level2Project = pitch.level2Proposed;
      attributes.survivalRate = pitch.projSurvivalRate;
      attributes.communityEngagementPlan = pitch.landholderCommEngage;
      attributes.sitingStrategy = pitch.projectSiteModel;
      attributes.consortium = pitch.consortium;
    }

    const project = await Project.create(attributes);

    if (pitch != null) {
      const treesToCreate: CreationAttributes<TreeSpecies>[] = [];
      for (const tree of await TreeSpecies.for(pitch).findAll()) {
        if (tree.hidden) continue;

        treesToCreate.push({
          speciesableType: Project.LARAVEL_TYPE,
          speciesableId: project.id,
          collection: tree.collection ?? "tree-planted",
          name: tree.name,
          taxonId: tree.taxonId,
          amount: tree.amount
        });
      }
      if (treesToCreate.length > 0) await TreeSpecies.bulkCreate(treesToCreate);

      const entriesToCreate: CreationAttributes<TrackingEntry>[] = [];
      const trackings = await Tracking.for(pitch).findAll();
      const entries = groupBy(
        await TrackingEntry.findAll({
          where: { trackingId: { [Op.in]: trackings.map(d => d.id) } }
        }),
        "trackingId"
      );
      for (const tracking of trackings) {
        if (tracking.hidden) continue;

        // There aren't many tracking types associated with each project / pitch, so this
        // initial creation list is short, and we can less awkwardly collect all the entries
        // to create if we create the trackings sequentially to get each id here.
        const projTracking = await Tracking.create({
          trackableType: Project.LARAVEL_TYPE,
          trackableId: project.id,
          domain: tracking.domain,
          type: tracking.type,
          collection: tracking.collection,
          description: tracking.description
        });
        for (const entry of entries[tracking.id] ?? []) {
          entriesToCreate.push({
            trackingId: projTracking.id,
            type: entry.type,
            subtype: entry.subtype,
            name: entry.name,
            amount: entry.amount
          });
        }
      }
      if (entriesToCreate.length > 0) await TrackingEntry.bulkCreate(entriesToCreate);

      const medias = await Media.for(pitch)
        .collection([
          "detailed_project_budget",
          "proof_of_land_tenure_mou",
          "consortium_partnership_agreements",
          "community_engagement_documentation",
          "additional"
        ])
        .findAll();
      await Promise.all(
        medias.map(media => {
          if (media.collectionName === "additional") {
            // The equivalent collection name is different for projects in this case. Explicitly
            // _not_ saving the original media after this change because we want it to stay the
            // same on the pitch media - changing it here just makes it use the correct collection
            // in the duplicated media.
            media.collectionName = "other_additional_documents";
          }
          this.entitiesService.duplicateMedia(media, project);
        })
      );
    }

    if (application != null) {
      const userIds = (await User.findAll({ where: { organisationId: organisation.id }, attributes: ["id"] })).map(
        ({ id }) => id
      );
      await ProjectUser.bulkCreate(userIds.map(userId => ({ projectId: project.id, userId })));
    } else {
      const userId = this.entitiesService.userId;
      if (userId == null) throw new BadRequestException("Authenticated user is required");
      await ProjectUser.create({ projectId: project.id, userId });
    }

    // Load the full project with necessary associations.
    return (await this.findOne(project.uuid)) as Project;
  }

  async export(uuid: string, target: Response | Archiver) {
    const project = await Project.findOne({ where: { uuid }, include: CSV_EXPORT_INCLUDES });
    if (project == null) throw new NotFoundException();

    const { frameworkKey } = project;
    if (frameworkKey == null) throw new InternalServerErrorException("Cannot export without a framework key");

    if (target instanceof ServerResponse) await this.entitiesService.authorize("read", project);

    const establishmentDataLabel = await this.entitiesService.localizeText("project establishment data");
    const fillArchive = async (archive: Archiver) => {
      const fileNamePrefix = `${project.name}`;
      await this.entitiesService.entityExport("projects", PD_CSV_COLUMNS, [project], {
        target: archive,
        frameworkKey,
        fileName: normalizedFileName(`${fileNamePrefix} - ${establishmentDataLabel}`)
      });

      for (const entityType of CHILD_ENTITIES_FOR_EXPORT) {
        const processor = this.entitiesService.createEntityProcessor(entityType);
        await processor.exportAll({ target: archive, frameworkKey, projectUuid: uuid, fileNamePrefix });
      }
    };

    if (target instanceof ServerResponse) {
      const fullExportLabel = await this.entitiesService.localizeText("full export");
      await streamZipToResponse(`${project.name} ${fullExportLabel}`, target, fillArchive);
    } else {
      await fillArchive(target);
    }
  }

  async exportAll({ target, frameworkKey }: ExportAllOptions = {}) {
    if (frameworkKey == null) throw new InternalServerErrorException("Framework key not found");

    const where: WhereOptions<Project> = { isTest: false, frameworkKey };
    const permissions = this.entitiesService.permissions;
    if (permissions?.includes("manage-own")) {
      where["id"] = { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) };
    } else if (permissions?.includes("projects-manage")) {
      where["id"] = { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) };
    }
    await this.entitiesService.entityExport(
      "projects",
      ADMIN_CSV_COLUMNS,
      new PaginatedQueryBuilder(Project, 10, CSV_EXPORT_INCLUDES).where(where),
      { attributes: CSV_ATTRIBUTES, target, frameworkKey, ability: target == null ? undefined : "read" }
    );
  }

  async exportMedia(uuids: string[] | Literal, archive: Archiver, progressTick?: ProgressTick) {
    const projects = await Project.findAll({ where: { uuid: { [Op.in]: uuids } }, attributes: ["name", "id"] });
    if (projects.length === 0) return;

    const dirName = await this.entitiesService.localizeText("Project Establishment");
    const defaultName = await this.entitiesService.localizeText("Unnamed");
    const publicLabel = await this.entitiesService.localizeText("public");
    const privateLabel = await this.entitiesService.localizeText("private");
    await this.entitiesService.exportMedia(
      projects,
      archive,
      (project, media) =>
        `${dirName}/${media.isPublic ? publicLabel : privateLabel}/${project.name ?? defaultName}/${media.fileName}`,
      progressTick
    );

    const projectIds = projects.map(({ id }) => id);
    const reportProcessor = this.entitiesService.createEntityProcessor("projectReports");
    await reportProcessor.exportMedia(ProjectReport.uuidsSubquery(projectIds), archive, progressTick);
    const siteProcessor = this.entitiesService.createEntityProcessor("sites");
    await siteProcessor.exportMedia(Site.uuidsSubquery(projectIds), archive, progressTick);
    const nurseryProcessor = this.entitiesService.createEntityProcessor("nurseries");
    await nurseryProcessor.exportMedia(Nursery.uuidsSubquery(projectIds), archive, progressTick);
  }

  private async getProjectCreationOrg(application: Application | undefined) {
    if (application == null) {
      const user = await User.findOne({
        where: { id: this.entitiesService.userId },
        attributes: [],
        include: [{ association: "organisation", attributes: ["id", "isTest"] }]
      });
      if (user?.organisation == null) {
        throw new BadRequestException("Current user does not have an organisation associated");
      }
      return user.organisation;
    } else {
      const organisation =
        application.organisationUuid == null
          ? undefined
          : await Organisation.findOne({ where: { uuid: application.organisationUuid }, attributes: ["id", "isTest"] });
      if (organisation == null) {
        throw new BadRequestException(`Invalid application for project creation: ${application.uuid}`);
      }
      return organisation;
    }
  }
}
