import {
  Aggregate,
  aggregateColumns,
  EntityProcessor,
  ExportAllOptions,
  FuzzySearchMatch,
  matchingFuzzyNames
} from "./entity-processor";
import {
  Framework,
  Media,
  Project,
  ProjectUser,
  ScheduledJob,
  Seeding,
  Site,
  SitePolygon,
  SiteReport,
  Task,
  Tracking,
  TrackingEntry,
  TreeSpecies
} from "@terramatch-microservices/database/entities";
import { SiteFullDto, SiteLightDto, SiteMedia } from "../dto/site.dto";
import {
  BadRequestException,
  InternalServerErrorException,
  NotAcceptableException,
  NotFoundException
} from "@nestjs/common";
import { FrameworkKey } from "@terramatch-microservices/database/constants/framework";
import { col, fn, Includeable, Op, WhereOptions } from "sequelize";
import { Dictionary, groupBy, sumBy } from "lodash";
import { EntityQueryDto } from "../dto/entity-query.dto";
import { entityNeedsActionWhere } from "../entity-needs-action";
import { EntityUpdateAttributes } from "../dto/entity-update.dto";
import { PlantingStatus } from "@terramatch-microservices/database/constants/status";
import { EntityCreateAttributes } from "../dto/entity-create.dto";
import { DateTime } from "luxon";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { escapeLikeTerm, FUZZY_SEARCH_LIMIT } from "@terramatch-microservices/common/util/fuzzy-search-query.builder";
import { normalizedFileName } from "@terramatch-microservices/common/util/fileNames";
import { Archiver } from "archiver";
import { Response } from "express";
import { SiteReportProcessor } from "./site-report.processor";
import { streamZipToResponse } from "@terramatch-microservices/common/util/zip-stream";
import { ServerResponse } from "node:http";
import { TaskDue } from "@terramatch-microservices/database/constants/scheduled-jobs";
import { Literal } from "sequelize/types/utils";
import { ProgressTick } from "../entities.service";

const SIMPLE_FILTERS: (keyof EntityQueryDto)[] = [
  "status",
  "updateRequestStatus",
  "frameworkKey",
  "projectUuid",
  "organisationUuid"
];

const ASSOCIATION_FIELD_MAP = {
  organisationUuid: "$project.organisation.uuid$",
  projectUuid: "$project.uuid$"
};

const ADMIN_CSV_COLUMNS: Dictionary<string> = {
  exportId: "id",
  uuid: "uuid",
  linkToTerramatch: "link_to_terramatch",
  organisationReadableType: "organization-readable_type",
  organisationName: "organization-name",
  projectName: "project_name",
  status: "status",
  updateRequestStatus: "update_request_status",
  createdAt: "created_at",
  updatedAt: "updated_at",
  projectExportId: "project_id"
};

const PD_CSV_COLUMNS: Dictionary<string> = {
  organisationReadableType: "organization-readable_type",
  organisationName: "organization-name",
  projectName: "project_name",
  status: "status",
  updateRequestStatus: "update_request_status",
  createdAt: "created_at",
  updatedAt: "updated_at"
};

const CSV_EXPORT_INCLUDES = [
  {
    association: "project",
    attributes: ["name", "id", "ppcExternalId"],
    include: [{ association: "organisation", attributes: ["name", "type"] }]
  }
];

const CSV_ATTRIBUTES = [
  "id",
  "projectId",
  "ppcExternalId",
  "uuid",
  "status",
  "updateRequestStatus",
  "createdAt",
  "updatedAt"
];

export class SiteProcessor extends EntityProcessor<Site, SiteLightDto, SiteFullDto, EntityUpdateAttributes> {
  readonly LIGHT_DTO = SiteLightDto;
  readonly FULL_DTO = SiteFullDto;

  async findOne(uuid: string) {
    return await Site.findOne({
      where: { uuid },
      include: [
        {
          association: "project",
          attributes: [
            "uuid",
            "name",
            "country",
            "survivalRate",
            "directSeedingSurvivalRate",
            "cohort",
            "frameworkKey"
          ],
          include: [{ association: "organisation", attributes: ["name", "uuid"] }]
        }
      ]
    });
  }

  async findMany(query: EntityQueryDto) {
    const projectAssociation: Includeable = {
      association: "project",
      attributes: ["uuid", "name"],
      include: [{ association: "organisation", attributes: ["uuid", "name"] }]
    };
    const frameworkAssociation: Includeable = {
      association: "framework",
      attributes: ["name"]
    };
    const builder = await this.entitiesService.buildQuery(Site, query, [projectAssociation, frameworkAssociation]);

    if (query.sort?.field != null) {
      if (["name", "status", "updateRequestStatus", "createdAt"].includes(query.sort.field)) {
        builder.order([[query.sort.field, query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field === "projectName") {
        builder.order([["project", "name", query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field !== "id") {
        throw new BadRequestException(`Invalid sort field: ${query.sort.field}`);
      }
    }

    const accessWhere = this.accessWhere();
    if (accessWhere != null) builder.where(accessWhere);

    for (const term of SIMPLE_FILTERS) {
      // With needsAction, the statuses and update request statuses select the needs action groups below instead.
      if ((term === "status" || term === "updateRequestStatus") && query.needsAction === true) continue;
      const field = ASSOCIATION_FIELD_MAP[term as keyof typeof ASSOCIATION_FIELD_MAP] ?? term;
      if (query[term] != null) builder.where({ [field]: query[term] });
    }
    if (query.needsAction === true) builder.where(entityNeedsActionWhere(query.status, query.updateRequestStatus));

    if (query.country != null) {
      builder.where({ projectId: { [Op.in]: Project.forCountry(query.country) } });
    }
    if (query.cohort != null && query.cohort.length > 0) {
      builder.where({ projectId: { [Op.in]: Project.forCohort(query.cohort) } });
    }

    if (query.search != null || query.searchFilter != null) {
      builder.where({
        [Op.or]: [
          { name: { [Op.like]: `%${query.search ?? query.searchFilter}%` } },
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

    if (query.polygonStatus != null) {
      if (query.polygonStatus === "no-polygons") {
        builder.where({
          uuid: { [Op.notIn]: SitePolygon.siteUuidsWithPolygons() }
        });
      } else {
        builder.where({
          uuid: { [Op.in]: SitePolygon.siteUuidsForStatus(query.polygonStatus) }
        });
      }
    }

    if (query.plantingStatus != null) {
      builder.where({
        uuid: { [Op.in]: SiteReport.siteUuidsForLatestApprovedPlantingStatus(query.plantingStatus) }
      });
    }

    return { models: await builder.execute(), paginationTotal: await builder.paginationTotal() };
  }

  async fuzzySearchMatches(search: string, projectUuid?: string): Promise<FuzzySearchMatch[]> {
    const accessWhere = this.accessWhere();
    if (accessWhere == null) return [];

    // Matches the same fields as the index search: the site, its project and the project's organisation.
    const term = `%${escapeLikeTerm(search)}%`;
    const sites = await Site.findAll({
      where: {
        [Op.and]: [
          accessWhere,
          ...(projectUuid == null ? [] : [{ "$project.uuid$": projectUuid }]),
          {
            [Op.or]: [
              { name: { [Op.like]: term } },
              { "$project.name$": { [Op.like]: term } },
              { "$project.organisation.name$": { [Op.like]: term } }
            ]
          }
        ]
      },
      attributes: ["uuid", "name"],
      include: [
        {
          association: "project",
          attributes: ["uuid", "name"],
          include: [{ association: "organisation", attributes: ["uuid", "name"] }]
        }
      ],
      order: [
        [fn("length", col("Site.name")), "ASC"],
        [col("Site.name"), "ASC"]
      ],
      limit: FUZZY_SEARCH_LIMIT
    });
    return matchingFuzzyNames(
      search,
      sites.flatMap(site => [site, site.project, site.project?.organisation])
    );
  }

  /**
   * Limits a site query to the sites the current user has access to, based on their permissions.
   * Returns undefined if the user's access is not limited by their permissions.
   */
  private accessWhere(): WhereOptions<Site> | undefined {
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

  private async getHectaresRestoredSum(siteUuids: string[]): Promise<Record<string, number>> {
    if (siteUuids.length === 0) return {};

    const polygons = await SitePolygon.findAll({
      where: {
        siteUuid: { [Op.in]: siteUuids },
        status: "approved",
        isActive: true,
        deletedAt: null
      },
      attributes: ["siteUuid", "calcArea"]
    });

    const hectaresMap: Record<string, number> = {};
    const polygonsBySite = groupBy(polygons, "siteUuid");

    for (const siteUuid of siteUuids) {
      const sitesPolygons = polygonsBySite[siteUuid] ?? [];
      hectaresMap[siteUuid] = sumBy(sitesPolygons, polygon => polygon.calcArea ?? 0);
    }

    return hectaresMap;
  }

  private async getTreesPlantedCount(sites: Site[]): Promise<Record<string, number>> {
    if (sites.length === 0) return {};

    const siteIds = sites.map(site => site.id);
    const approvedReports = await SiteReport.findAll({
      where: {
        siteId: { [Op.in]: siteIds },
        status: "approved"
      },
      attributes: ["id", "siteId"]
    });

    if (approvedReports.length === 0) {
      return sites.reduce((acc, site) => ({ ...acc, [site.uuid]: 0 }), {});
    }

    const reportIds = approvedReports.map(r => r.id);
    const reportBySiteId = groupBy(approvedReports, "siteId");

    const treesPlanted = await TreeSpecies.findAll({
      where: {
        speciesableId: { [Op.in]: reportIds },
        speciesableType: SiteReport.LARAVEL_TYPE,
        collection: "tree-planted",
        hidden: false
      },
      attributes: ["speciesableId", "amount"]
    });

    const treesByReportId = groupBy(treesPlanted, "speciesableId");
    const result: Record<string, number> = {};

    for (const site of sites) {
      const siteReports = reportBySiteId[site.id] ?? [];
      result[site.uuid] = sumBy(siteReports, ({ id }) => sumBy(treesByReportId[id], "amount"));
    }

    return result;
  }

  private async getPlantingStatus(sites: Site[]): Promise<Record<string, PlantingStatus>> {
    if (sites.length === 0) return {};

    const siteIds = sites.map(site => site.id);
    const approvedReports = await SiteReport.approved()
      .sites(siteIds)
      .findAll({
        attributes: ["id", "siteId", "plantingStatus", "dueAt"],
        order: [["dueAt", "DESC"]]
      });

    if (approvedReports.length === 0) {
      return sites.reduce((acc, site) => ({ ...acc, [site.uuid]: undefined }), {});
    }

    const result: Record<string, PlantingStatus> = {};

    for (const site of sites) {
      const siteId = site.id;
      const siteReport = approvedReports.find(report => report.siteId === siteId && report.plantingStatus != null);
      result[site.uuid] = siteReport?.plantingStatus as PlantingStatus;
    }

    return result;
  }

  async getFullDto(site: Site) {
    const siteId = site.id;

    const approvedSiteReportsQuery = SiteReport.approvedIdsSubquery([siteId]);
    const seedsPlantedCount = (await Seeding.visible().siteReports(approvedSiteReportsQuery).sum("amount")) ?? 0;
    const treesPlantedCount =
      (await TreeSpecies.visible().collection("tree-planted").siteReports(approvedSiteReportsQuery).sum("amount")) ?? 0;
    const treesRegeneratingSpeciesCount =
      (await TreeSpecies.visible().collection("anr").siteReports(approvedSiteReportsQuery).sum("amount")) ?? 0;
    const invasiveTreesCount =
      (await TreeSpecies.visible().collection("invasive").siteReports(approvedSiteReportsQuery).sum("amount")) ?? 0;

    const treesPlantedPolygonsCount = (await SitePolygon.approved().active().sites([site.uuid]).sum("numTrees")) ?? 0;
    const hectaresRestoredPolygonsCount =
      (await SitePolygon.approved().active().sites([site.uuid]).sum("calcArea")) ?? 0;

    const approvedSiteReports = await SiteReport.approved()
      .sites([siteId])
      .findAll({ attributes: ["id", "siteId", "numTreesRegenerating"] });

    const regeneratedTreesCount = sumBy(approvedSiteReports, "numTreesRegenerating");

    const parentProject =
      site.project ??
      (await Project.findByPk(site.projectId, {
        attributes: ["survivalRate", "directSeedingSurvivalRate", "cohort", "frameworkKey"]
      }));
    const treesRestoredPpc =
      regeneratedTreesCount +
      (treesPlantedCount * ((parentProject?.survivalRate ?? 0) / 100) +
        (seedsPlantedCount * (parentProject?.directSeedingSurvivalRate ?? 0)) / 100);

    const hectaresData = await this.getHectaresRestoredSum([site.uuid]);
    const totalHectaresRestoredSum = hectaresData[site.uuid] ?? 0;
    const lastReport = await this.getLastReport(site.id);
    const lastReportSurvivalRate = await this.getLastReportSurvivalRate(site.id);

    const dto = new SiteFullDto(site, {
      analyticsFrameworkKey: site.frameworkKey ?? parentProject?.frameworkKey ?? null,
      cohort: parentProject?.cohort ?? null,
      ...(await this.getFeedback(site)),

      totalHectaresRestoredSum,
      workdayCount: await this.getWorkdayCount(siteId),
      combinedWorkdayCount:
        (await this.getWorkdayCount(siteId, true)) + (await this.getSelfReportedWorkdayCount(siteId, true)),
      totalSiteReports: await this.getTotalSiteReports(siteId),
      seedsPlantedCount,
      overdueSiteReportsTotal: await this.getTotalOverdueReports(siteId),
      selfReportedWorkdayCount: await this.getSelfReportedWorkdayCount(siteId, true),
      regeneratedTreesCount,
      treesRestoredPpc,
      treesRegeneratingSpeciesCount,
      treesPlantedCount,
      plantingStatus: lastReport?.plantingStatus as PlantingStatus,
      lastReportedSurvivalRate: lastReportSurvivalRate?.pctSurvivalToDate ?? null,
      treesPlantedPolygonsCount,
      hectaresRestoredPolygonsCount,
      invasiveTreesCount,
      ...(this.entitiesService.mapMediaCollection(
        await Media.for(site).findAll(),
        Site.MEDIA,
        "sites",
        site.uuid
      ) as SiteMedia)
    });

    await this.entitiesService.removeHiddenValues(site, dto);

    return { id: site.uuid, dto };
  }

  /**
   * Combined workdays for each site, keyed by site uuid. Matches the `combinedWorkdayCount` on the full DTO
   * (demographic workdays from approved reports due on or after the cutoff, plus self-reported workdays from
   * approved reports due before it), but batched so the index never queries per site.
   */
  private async getCombinedWorkdayCounts(sites: Site[]): Promise<Record<string, number>> {
    if (sites.length === 0) return {};

    const siteIds = sites.map(site => site.id);
    // The cutoff is compared in SQL: dueAt is a DATE column, so comparing it in JS is unreliable.
    const demographicReports = await SiteReport.findAll({
      where: {
        siteId: { [Op.in]: siteIds },
        status: { [Op.in]: SiteReport.APPROVED_STATUSES },
        dueAt: { [Op.gte]: Tracking.DEMOGRAPHIC_COUNT_CUTOFF }
      },
      attributes: ["id", "siteId"]
    });
    const selfReportedReports = await SiteReport.findAll({
      where: {
        siteId: { [Op.in]: siteIds },
        status: { [Op.in]: SiteReport.APPROVED_STATUSES },
        dueAt: { [Op.lt]: Tracking.DEMOGRAPHIC_COUNT_CUTOFF }
      },
      attributes: ["siteId", "workdaysPaid", "workdaysVolunteer"]
    });

    const trackings = await Tracking.findAll({
      where: {
        trackableType: SiteReport.LARAVEL_TYPE,
        trackableId: { [Op.in]: demographicReports.map(({ id }) => id) },
        domain: "demographics",
        type: Tracking.WORKDAYS_TYPE,
        hidden: false
      },
      attributes: ["id", "trackableId"]
    });
    const entries = await TrackingEntry.gender().findAll({
      where: { trackingId: { [Op.in]: trackings.map(({ id }) => id) } },
      attributes: ["trackingId", "amount"]
    });

    const siteIdByReportId = new Map(demographicReports.map(({ id, siteId }) => [id, siteId]));
    const reportIdByTrackingId = new Map(trackings.map(({ id, trackableId }) => [id, trackableId]));
    const workdaysBySiteId = new Map<number, number>();
    const addWorkdays = (siteId: number, workdays: number) =>
      workdaysBySiteId.set(siteId, (workdaysBySiteId.get(siteId) ?? 0) + workdays);

    for (const { trackingId, amount } of entries) {
      const reportId = reportIdByTrackingId.get(trackingId);
      const siteId = reportId == null ? undefined : siteIdByReportId.get(reportId);
      if (siteId != null) addWorkdays(siteId, amount ?? 0);
    }
    for (const report of selfReportedReports) {
      addWorkdays(report.siteId, (report.workdaysPaid ?? 0) + (report.workdaysVolunteer ?? 0));
    }

    const result: Record<string, number> = {};
    for (const site of sites) {
      result[site.uuid] = workdaysBySiteId.get(site.id) ?? 0;
    }
    return result;
  }

  /**
   * Trees restored (PPC estimate) for each site, keyed by site uuid. Matches `treesRestoredPpc` on the full DTO:
   * trees regenerated on approved reports + trees planted × survival rate + seeds planted × direct seeding survival
   * rate, using each site's parent project rates. Batched so the index never queries per site.
   */
  private async getTreesRestoredPpc(
    sites: Site[],
    treesPlantedData: Record<string, number>
  ): Promise<Record<string, number>> {
    if (sites.length === 0) return {};

    const approvedReports = await SiteReport.findAll({
      where: {
        siteId: { [Op.in]: sites.map(site => site.id) },
        status: { [Op.in]: SiteReport.APPROVED_STATUSES }
      },
      attributes: ["id", "siteId", "numTreesRegenerating"]
    });
    const seedings = await Seeding.visible()
      .siteReports(approvedReports.map(({ id }) => id))
      .findAll({ attributes: ["seedableId", "amount"] });

    const regeneratedBySiteId = new Map<number, number>();
    for (const { siteId, numTreesRegenerating } of approvedReports) {
      regeneratedBySiteId.set(siteId, (regeneratedBySiteId.get(siteId) ?? 0) + (numTreesRegenerating ?? 0));
    }
    const siteIdByReportId = new Map(approvedReports.map(({ id, siteId }) => [id, siteId]));
    const seedsBySiteId = new Map<number, number>();
    for (const { seedableId, amount } of seedings) {
      const siteId = siteIdByReportId.get(seedableId);
      if (siteId != null) seedsBySiteId.set(siteId, (seedsBySiteId.get(siteId) ?? 0) + (amount ?? 0));
    }

    const projects = await Project.findAll({
      where: { id: { [Op.in]: [...new Set(sites.map(site => site.projectId))] } },
      attributes: ["id", "survivalRate", "directSeedingSurvivalRate"]
    });
    const projectById = new Map(projects.map(project => [project.id, project]));

    const result: Record<string, number> = {};
    for (const site of sites) {
      const project = projectById.get(site.projectId);
      const treesPlanted = treesPlantedData[site.uuid] ?? 0;
      const seeds = seedsBySiteId.get(site.id) ?? 0;
      result[site.uuid] =
        (regeneratedBySiteId.get(site.id) ?? 0) +
        (treesPlanted * ((project?.survivalRate ?? 0) / 100) +
          (seeds * (project?.directSeedingSurvivalRate ?? 0)) / 100);
    }
    return result;
  }

  async getLightDto(site: Site) {
    const [hectaresData, treesPlantedData, combinedWorkdayCounts] = await Promise.all([
      this.getHectaresRestoredSum([site.uuid]),
      this.getTreesPlantedCount([site]),
      this.getCombinedWorkdayCounts([site])
    ]);
    const treesRestoredPpcData = await this.getTreesRestoredPpc([site], treesPlantedData);

    const totalHectaresRestoredSum = hectaresData[site.uuid] ?? 0;
    const treesPlantedCount = treesPlantedData[site.uuid] ?? 0;
    const lastReport = await this.getLastReport(site.id);

    return {
      id: site.uuid,
      dto: new SiteLightDto(site, {
        treesPlantedCount,
        totalHectaresRestoredSum,
        combinedWorkdayCount: combinedWorkdayCounts[site.uuid] ?? 0,
        treesRestoredPpc: treesRestoredPpcData[site.uuid] ?? 0,
        plantingStatus: lastReport?.plantingStatus as PlantingStatus,
        totalSiteReports: await this.getTotalSiteReports(site.id)
      })
    };
  }

  /**
   * Trees planted, hectares restored and workdays for each site, keyed by site uuid. Used by the sites meta
   * index to total the section header metrics without building a light DTO for every site.
   */
  async getProgressMetrics(sites: Site[]) {
    const siteUuids = sites.map(site => site.uuid);
    const [hectaresData, treesPlantedData, combinedWorkdayCounts] = await Promise.all([
      this.getHectaresRestoredSum(siteUuids),
      this.getTreesPlantedCount(sites),
      this.getCombinedWorkdayCounts(sites)
    ]);
    const treesRestoredPpcData = await this.getTreesRestoredPpc(sites, treesPlantedData);
    return new Map(
      sites.map(site => [
        site.uuid,
        {
          treesPlantedCount: treesPlantedData[site.uuid] ?? 0,
          totalHectaresRestoredSum: hectaresData[site.uuid] ?? 0,
          combinedWorkdayCount: combinedWorkdayCounts[site.uuid] ?? 0,
          treesRestoredPpc: treesRestoredPpcData[site.uuid] ?? 0
        }
      ])
    );
  }

  async getLightDtos(sites: Site[]): Promise<{ id: string; dto: SiteLightDto }[]> {
    if (sites.length === 0) return [];

    const siteUuids = sites.map(site => site.uuid);

    const [hectaresData, treesPlantedData, combinedWorkdayCounts, plantingStatus] = await Promise.all([
      this.getHectaresRestoredSum(siteUuids),
      this.getTreesPlantedCount(sites),
      this.getCombinedWorkdayCounts(sites),
      this.getPlantingStatus(sites)
    ]);
    const treesRestoredPpcData = await this.getTreesRestoredPpc(sites, treesPlantedData);

    return Promise.all(
      sites.map(async site => ({
        id: site.uuid,
        dto: new SiteLightDto(site, {
          treesPlantedCount: treesPlantedData[site.uuid] ?? 0,
          totalHectaresRestoredSum: hectaresData[site.uuid] ?? 0,
          combinedWorkdayCount: combinedWorkdayCounts[site.uuid] ?? 0,
          treesRestoredPpc: treesRestoredPpcData[site.uuid] ?? 0,
          plantingStatus: (plantingStatus[site.uuid] as PlantingStatus) ?? null,
          totalSiteReports: await this.getTotalSiteReports(site.id)
        })
      }))
    );
  }

  protected async getWorkdayCount(siteId: number, useDemographicsCutoff = false) {
    const dueAfter = useDemographicsCutoff ? Tracking.DEMOGRAPHIC_COUNT_CUTOFF : undefined;

    const siteReportIds = SiteReport.approvedIdsSubquery([siteId], { dueAfter });
    const siteReportWorkdays = Tracking.idsSubquery(siteReportIds, SiteReport.LARAVEL_TYPE, {
      domain: "demographics",
      type: Tracking.WORKDAYS_TYPE
    });

    return (
      (await TrackingEntry.gender().sum("amount", {
        where: {
          trackingId: { [Op.in]: siteReportWorkdays }
        }
      })) ?? 0
    );
  }

  protected async getSelfReportedWorkdayCount(siteId: number, useDemographicsCutoff = false) {
    let SR = SiteReport.approved().sites([siteId]);
    if (useDemographicsCutoff) {
      SR = SR.dueBefore(Tracking.DEMOGRAPHIC_COUNT_CUTOFF);
    }

    const aggregates = [
      { func: "SUM", attr: "workdaysPaid" },
      { func: "SUM", attr: "workdaysVolunteer" }
    ];
    const site = await aggregateColumns(SR, aggregates as Aggregate<SiteReport>[]);
    return (site.workdaysPaid ?? 0) + (site.workdaysVolunteer ?? 0);
  }

  protected async getTotalSiteReports(siteId: number) {
    return await SiteReport.sites([siteId]).count();
  }

  protected async getTotalOverdueReports(siteId: number) {
    const countOpts = { where: { dueAt: { [Op.lt]: new Date() } } };
    return await SiteReport.incomplete().sites([siteId]).count(countOpts);
  }

  protected async getLastReport(siteId: number) {
    return await SiteReport.approved()
      .sites([siteId])
      .lastReport()
      .findOne({
        where: { plantingStatus: { [Op.ne]: null } },
        attributes: ["plantingStatus"]
      });
  }

  protected async getLastReportSurvivalRate(siteId: number) {
    return await SiteReport.approved()
      .pctSurvivalToDatePositive()
      .sites([siteId])
      .lastReport()
      .findOne({ attributes: ["pctSurvivalToDate"] });
  }

  async delete(site: Site) {
    const permissions = this.entitiesService.permissions;
    const managesOwn = permissions?.includes("manage-own") && !permissions.includes(`framework-${site.frameworkKey}`);
    if (managesOwn) {
      if (site.status !== "draft") {
        throw new NotAcceptableException("You can only delete sites that do not have reports");
      }
    }

    await super.delete(site);
  }

  async create({ parentUuid }: EntityCreateAttributes) {
    const project = await Project.findOne({ where: { uuid: parentUuid }, attributes: ["frameworkKey", "id"] });
    if (project == null) {
      throw new BadRequestException(`Project with uuid ${parentUuid} not found`);
    }

    const site = await this.authorizedCreation(Site, {
      projectId: project.id,
      frameworkKey: project.frameworkKey
    });

    // Frameworks without a site report form do not generate site reports.
    const task = (await Framework.hasForm(project.frameworkKey, "siteReportFormUuid"))
      ? await Task.forProject(project.id).dueAtDesc().findOne()
      : null;
    if (task?.dueAt != null) {
      // If we have a task due in the future, create a report
      let createReport = DateTime.now() <= DateTime.fromJSDate(task.dueAt);

      // Also, if we're more than 4 weeks before the next task will be generated, create a backdated
      // report for the previous period.
      if (!createReport) {
        const nextTask =
          project.frameworkKey == null ? undefined : await ScheduledJob.taskDue(project.frameworkKey).findOne();
        createReport =
          nextTask != null &&
          DateTime.fromISO((nextTask.taskDefinition as TaskDue).dueAt) > DateTime.now().plus({ weeks: 4 });
      }

      if (createReport) {
        await SiteReport.create({
          taskId: task.id,
          frameworkKey: project.frameworkKey,
          siteId: site.id,
          dueAt: task.dueAt,
          createdBy: this.entitiesService.userId
        });
      }
    }

    // Load the full site with necessary associations.
    return (await this.findOne(site.uuid)) as Site;
  }

  async export(uuid: string, target: Response | Archiver) {
    const site = await Site.findOne({ where: { uuid }, include: CSV_EXPORT_INCLUDES });
    if (site == null) throw new NotFoundException();

    const { frameworkKey } = site;
    if (frameworkKey == null) throw new InternalServerErrorException("Cannot export without a framework key");

    await this.entitiesService.authorize("read", site);

    const establishmentDataLabel = await this.entitiesService.localizeText("site establishment data");
    const fillArchive = async (archive: Archiver) => {
      const fileNamePrefix = `${site.projectName} - ${site.name}`;
      await this.entitiesService.entityExport("sites", PD_CSV_COLUMNS, [site], {
        target: archive,
        frameworkKey,
        fileName: normalizedFileName(`${fileNamePrefix} - ${establishmentDataLabel}`)
      });

      const reportProcessor = this.entitiesService.createEntityProcessor("siteReports") as SiteReportProcessor;
      await reportProcessor.exportAll({ target: archive, frameworkKey, siteId: site.id, fileNamePrefix });
    };

    if (target instanceof ServerResponse) {
      const exportLabel = await this.entitiesService.localizeText("export");
      await streamZipToResponse(`${site.name} ${exportLabel}`, target, fillArchive);
    } else {
      await fillArchive(target);
    }
  }

  async exportAll({ target, frameworkKey, projectUuid, uuids, fileNamePrefix }: ExportAllOptions = {}) {
    const where: WhereOptions<Site> = {};
    if (uuids != null && uuids.length > 0) {
      where.uuid = { [Op.in]: uuids };
    } else if (projectUuid != null) {
      frameworkKey ??=
        (await Project.findOne({ where: { uuid: projectUuid }, attributes: ["frameworkKey"] }))?.frameworkKey ??
        undefined;
      where["$project.uuid$"] = projectUuid;
    } else {
      where.frameworkKey = frameworkKey;
      where["$project.is_test$"] = false;
      const permissions = this.entitiesService.permissions;
      if (permissions?.includes("manage-own")) {
        where["projectId"] = { [Op.in]: ProjectUser.userProjectsSubquery(this.entitiesService.userId as number) };
      } else if (permissions?.includes("projects-manage")) {
        where["projectId"] = { [Op.in]: ProjectUser.projectsManageSubquery(this.entitiesService.userId as number) };
      }
    }
    if (frameworkKey == null) throw new InternalServerErrorException("Framework key not found");

    const establishmentDataLabel = await this.entitiesService.localizeText("site establishment data");
    await this.entitiesService.entityExport(
      "sites",
      ADMIN_CSV_COLUMNS,
      new PaginatedQueryBuilder(Site, 10, CSV_EXPORT_INCLUDES).where(where),
      {
        attributes: CSV_ATTRIBUTES,
        target,
        frameworkKey,
        ability: target instanceof ServerResponse ? "read" : undefined,
        fileName:
          fileNamePrefix == null ? undefined : normalizedFileName(`${fileNamePrefix} - ${establishmentDataLabel}`)
      }
    );
  }

  async exportMedia(uuids: string[] | Literal, archive: Archiver, progressTick?: ProgressTick) {
    const sites = await Site.findAll({ where: { uuid: { [Op.in]: uuids } }, attributes: ["name", "id"] });
    if (sites.length === 0) return;

    const dirName = await this.entitiesService.localizeText("Site Establishment");
    const defaultName = await this.entitiesService.localizeText("Unnamed");
    const publicLabel = await this.entitiesService.localizeText("public");
    const privateLabel = await this.entitiesService.localizeText("private");
    await this.entitiesService.exportMedia(
      sites,
      archive,
      (site, media) =>
        `${dirName}/${media.isPublic ? publicLabel : privateLabel}/${site.name ?? defaultName}/${media.fileName}`,
      progressTick
    );

    const reportProcessor = this.entitiesService.createEntityProcessor("siteReports");
    await reportProcessor.exportMedia(SiteReport.uuidsSubquery(Site.idsForUuidsSubquery(uuids)), archive, progressTick);
  }
}
