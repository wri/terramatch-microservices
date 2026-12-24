import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  AuditStatus,
  CriteriaSite,
  CriteriaSiteHistoric,
  PointGeometry,
  PolygonGeometry,
  ProjectPolygon,
  Site,
  SitePolygon,
  SitePolygonAttributeValue,
  SitePolygonData,
  SiteReport,
  TreeSpecies,
  User,
  Project,
  DelayedJob
} from "@terramatch-microservices/database/entities";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { TMLogger } from "@terramatch-microservices/common/util/tm-logger";
import { buildJsonApi } from "@terramatch-microservices/common/util";
import { PolygonGeometryCreationService } from "./polygon-geometry-creation.service";
import {
  CustomAttributesDto,
  IndicatorDto,
  ReportingPeriodDto,
  SitePolygonFullDto,
  SitePolygonLightDto,
  TreeSpeciesDto
} from "./dto/site-polygon.dto";
import { INDICATOR_DTOS } from "./dto/indicators.dto";
import { chunk, groupBy, pick, uniq } from "lodash";
import { INDICATOR_MODEL_CLASSES, SitePolygonQueryBuilder } from "./site-polygon-query.builder";
import { Attributes, Op, Transaction } from "sequelize";
import { CursorPage, isCursorPage, isNumberPage, NumberPage } from "@terramatch-microservices/common/dto/page.dto";
import {
  INDICATOR_SLUGS,
  PolygonStatus,
  POLYGON_APPROVED,
  POLYGON_DRAFT,
  POLYGON_INFORMATION_REQUIRED,
  POLYGON_PENDING_APPROVAL,
  isPassingPolygonValidationStatus,
  POLYGON_VALIDATION_PASSING_STATUSES,
  VALIDATION_TYPES
} from "@terramatch-microservices/database/constants";
import { Subquery } from "@terramatch-microservices/database/util/subquery.builder";
import { isNotNull } from "@terramatch-microservices/database/types/array";
import { SitePolygonStatusUpdate } from "./dto/site-polygon-status-update.dto";
import { UserContext } from "@terramatch-microservices/common/contexts/user.context";
import { BoundingBoxService } from "../bounding-boxes/bounding-box.service";
import { GwcTileInvalidationService } from "@terramatch-microservices/common/gwc/gwc-tile-invalidation.service";
import { invalidatePolygonTileCache } from "./gwc-polygon-cache.util";
import { PolygonAttributeValuesService } from "./polygon-attribute-values.service";
import { apiAttributes } from "@terramatch-microservices/common/dto/json-api-attributes";

type DeletedPolygons = {
  sitePolygonUuids: string[];
  polygonUuids: string[];
  activePolygonUuids: string[];
};

const BULK_DELETE_BATCH_SIZE = 100;

export const getPrimaryUuids = (sitePolygons: SitePolygon[]) =>
  uniq(sitePolygons.map(({ primaryUuid }) => primaryUuid).filter(isNotNull));

type AssociationDtos = {
  indicators?: IndicatorDto[];
  establishmentTreeSpecies?: TreeSpeciesDto[];
  reportingPeriods?: ReportingPeriodDto[];
  customAttributes?: CustomAttributesDto;
  site?: Site | null;
};

const isEligibleForStatus = (status: PolygonStatus, { status: currentStatus, validationStatus }: SitePolygon) => {
  if (status === POLYGON_APPROVED) return isPassingPolygonValidationStatus(validationStatus);
  if (status === POLYGON_PENDING_APPROVAL) {
    return (
      (currentStatus === POLYGON_DRAFT || currentStatus === POLYGON_INFORMATION_REQUIRED) &&
      isPassingPolygonValidationStatus(validationStatus)
    );
  }
  return true;
};

@Injectable()
export class SitePolygonsService {
  private readonly logger = new TMLogger(SitePolygonsService.name);

  constructor(
    private readonly polygonGeometryService: PolygonGeometryCreationService,
    private readonly boundingBoxService: BoundingBoxService,
    private readonly gwcTileInvalidationService: GwcTileInvalidationService,
    private readonly polygonAttributeValuesService: PolygonAttributeValuesService,
    @InjectQueue("validation") private readonly validationQueue: Queue
  ) {}

  async buildQuery(page: CursorPage | NumberPage, options?: { includeGeometry?: boolean }) {
    const builder = new SitePolygonQueryBuilder(page.size, options);
    if ((page as CursorPage).after != null && (page as NumberPage).number != null) {
      throw new BadRequestException("page[after] or page[number] may be provided, but not both.");
    }

    if (isNumberPage(page) && page.number != null) builder.pageNumber(page.number);
    else if (isCursorPage(page) && page.after != null) await builder.pageAfter(page.after);
    return builder;
  }

  buildDeletedQuery(page: NumberPage): SitePolygonQueryBuilder {
    const builder = new SitePolygonQueryBuilder(page.size, { includeGeometry: false })
      .includeSoftDeleted()
      .filterSoftDeletedOnly()
      .order([["deletedAt", "DESC"]]);
    if (page.number != null) builder.pageNumber(page.number);
    return builder;
  }

  async updateIndicator(sitePolygonUuid: string, indicator: IndicatorDto, transaction?: Transaction): Promise<void> {
    const { id: sitePolygonId } =
      (await SitePolygon.findOne({
        where: { uuid: sitePolygonUuid },
        attributes: ["id"]
      })) ?? {};
    if (sitePolygonId == null) {
      throw new NotFoundException(`SitePolygon not found for id: ${sitePolygonUuid}`);
    }

    const { indicatorSlug, yearOfAnalysis } = indicator;
    const IndicatorClass = INDICATOR_MODEL_CLASSES[indicatorSlug];
    if (IndicatorClass == null) {
      throw new BadRequestException(`Model not found for indicator: ${indicatorSlug}`);
    }

    const model =
      (await IndicatorClass.findOne({
        where: { sitePolygonId, indicatorSlug, yearOfAnalysis }
      })) ?? new IndicatorClass();
    if (model.sitePolygonId == null) model.sitePolygonId = sitePolygonId;

    const fields = apiAttributes(INDICATOR_DTOS[indicatorSlug]);
    Object.assign(model, pick(indicator, fields));
    await model.save({ transaction });
  }

  async transaction<TReturn>(callback: (transaction: Transaction) => Promise<TReturn>) {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const transaction = await SitePolygon.sequelize!.transaction();
    try {
      const result = await callback(transaction);
      await transaction.commit();
      return result;
    } catch (e) {
      await transaction.rollback();
      throw e;
    }
  }

  private queueGwcInvalidationForDelete(activePolygonUuids: string[], transaction: Transaction): void {
    if (activePolygonUuids.length === 0) return;

    transaction.afterCommit(() => this.invalidateDeletedPolygonTiles(activePolygonUuids));
  }

  private async invalidateDeletedPolygonTiles(activePolygonUuids: string[]) {
    await invalidatePolygonTileCache({
      boundingBoxService: this.boundingBoxService,
      gwcTileInvalidationService: this.gwcTileInvalidationService,
      polygonUuids: activePolygonUuids,
      layers: ["active", "deleted"],
      onError: error => this.logger.error("Failed to invalidate GWC cache after deleting polygon(s)", error)
    });
  }

  private async deleteVersionGroups(primaryUuids: string[], transaction: Transaction): Promise<DeletedPolygons> {
    const versions = await SitePolygon.findAll({
      where: { primaryUuid: { [Op.in]: primaryUuids } },
      attributes: ["id", "uuid", "polygonUuid", "pointUuid", "isActive"],
      transaction
    });
    const sitePolygonIds = versions.map(({ id }) => id);
    const sitePolygonUuids = versions.map(({ uuid }) => uuid);
    const polygonUuids = versions.map(({ polygonUuid }) => polygonUuid).filter(isNotNull);
    const pointUuids = versions.map(({ pointUuid }) => pointUuid).filter(isNotNull);
    const activePolygonUuids = versions
      .filter(({ isActive }) => isActive)
      .map(({ polygonUuid }) => polygonUuid)
      .filter(isNotNull);

    // Several indicator slugs share a model, so delete from each table once.
    for (const IndicatorClass of uniq(Object.values(INDICATOR_MODEL_CLASSES))) {
      await IndicatorClass.destroy({
        where: { sitePolygonId: { [Op.in]: sitePolygonIds } },
        transaction
      });
    }

    if (polygonUuids.length > 0) {
      await CriteriaSite.destroy({
        where: { polygonId: { [Op.in]: polygonUuids } },
        transaction
      });
      await CriteriaSiteHistoric.destroy({
        where: { polygonId: { [Op.in]: polygonUuids } },
        transaction
      });
    }

    await SitePolygonData.destroy({
      where: { sitePolygonUuid: { [Op.in]: sitePolygonUuids } },
      transaction
    });

    await SitePolygonAttributeValue.destroy({
      where: { sitePolygonUuid: { [Op.in]: sitePolygonUuids } },
      transaction
    });

    await AuditStatus.destroy({
      where: {
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: { [Op.in]: sitePolygonIds }
      },
      transaction
    });

    if (polygonUuids.length > 0) {
      await ProjectPolygon.destroy({
        where: { polyUuid: { [Op.in]: polygonUuids } },
        transaction
      });
    }

    if (pointUuids.length > 0) {
      await PointGeometry.destroy({
        where: { uuid: { [Op.in]: pointUuids } },
        transaction
      });
    }

    if (polygonUuids.length > 0) {
      await PolygonGeometry.destroy({
        where: { uuid: { [Op.in]: polygonUuids } },
        transaction
      });
    }

    await SitePolygon.destroy({
      where: { primaryUuid: { [Op.in]: primaryUuids } },
      transaction
    });

    return { sitePolygonUuids, polygonUuids, activePolygonUuids };
  }

  private async deleteAllVersions(primaryUuids: string[]) {
    return await this.transaction(async transaction => {
      const deleted = await this.deleteVersionGroups(primaryUuids, transaction);
      if (deleted.polygonUuids.length > 0) {
        await this.polygonGeometryService.bulkUpdateProjectCentroids(deleted.polygonUuids, transaction);
      }
      this.queueGwcInvalidationForDelete(deleted.activePolygonUuids, transaction);
      return deleted.sitePolygonUuids;
    });
  }

  async bulkDeleteSitePolygons(sitePolygons: SitePolygon[]): Promise<string[]> {
    if (sitePolygons.length === 0) {
      return [];
    }

    return await this.deleteAllVersions(getPrimaryUuids(sitePolygons));
  }

  async bulkDeleteSitePolygonsInBatches(primaryUuids: string[], onProgress: (processed: number) => Promise<void>) {
    const sitePolygonUuids: string[] = [];
    const polygonUuids: string[] = [];
    const activePolygonUuids: string[] = [];
    let processed = 0;
    try {
      for (const batch of chunk(primaryUuids, BULK_DELETE_BATCH_SIZE)) {
        const deleted = await this.transaction(transaction => this.deleteVersionGroups(batch, transaction));
        sitePolygonUuids.push(...deleted.sitePolygonUuids);
        polygonUuids.push(...deleted.polygonUuids);
        activePolygonUuids.push(...deleted.activePolygonUuids);

        processed += batch.length;
        await onProgress(processed);
      }
    } finally {
      if (polygonUuids.length > 0) {
        await this.polygonGeometryService.bulkUpdateProjectCentroids(polygonUuids);
      }
      await this.invalidateDeletedPolygonTiles(activePolygonUuids);
    }

    return sitePolygonUuids;
  }

  async deleteSitePolygon(uuid: string): Promise<void> {
    const sitePolygon = await SitePolygon.findOne({ where: { uuid }, attributes: ["primaryUuid"] });
    if (sitePolygon == null) {
      throw new NotFoundException(`SitePolygon not found for uuid: ${uuid}`);
    }

    await this.deleteAllVersions([sitePolygon.primaryUuid]);
  }

  async deleteSingleVersion(uuid: string): Promise<void> {
    await this.transaction(async transaction => {
      const sitePolygon = await SitePolygon.findOne({
        where: { uuid },
        include: [
          { model: Site, attributes: ["id", "uuid", "projectId"] },
          { model: PolygonGeometry, attributes: ["id", "uuid"] },
          { model: PointGeometry, attributes: ["id", "uuid"] }
        ],
        transaction
      });

      if (sitePolygon == null) {
        throw new NotFoundException(`SitePolygon not found for uuid: ${uuid}`);
      }

      const allVersions = await SitePolygon.findAll({
        where: { primaryUuid: sitePolygon.primaryUuid },
        attributes: ["id", "uuid", "isActive", "polygonUuid", "pointUuid", "createdAt"],
        transaction
      });

      if (allVersions.length === 1) {
        throw new BadRequestException(
          "Cannot delete the last version. Use DELETE without /version to delete all versions."
        );
      }

      if (sitePolygon.isActive) {
        throw new BadRequestException("Cannot delete the active version. Please activate another version first.");
      }

      const polygonUuid = sitePolygon.polygonUuid;
      const pointUuid = sitePolygon.pointUuid;

      for (const IndicatorClass of Object.values(INDICATOR_MODEL_CLASSES)) {
        await IndicatorClass.destroy({
          where: { sitePolygonId: sitePolygon.id },
          transaction
        });
      }

      if (polygonUuid != null) {
        await CriteriaSite.destroy({
          where: { polygonId: polygonUuid },
          transaction
        });
        await CriteriaSiteHistoric.destroy({
          where: { polygonId: polygonUuid },
          transaction
        });
      }

      await SitePolygonData.destroy({
        where: { sitePolygonUuid: uuid },
        transaction
      });

      await SitePolygonAttributeValue.destroy({
        where: { sitePolygonUuid: uuid },
        transaction
      });

      const commentAnchor = this.findRemainingCommentAnchor(sitePolygon, allVersions);
      if (commentAnchor != null) {
        await AuditStatus.update(
          { auditableId: commentAnchor.id },
          {
            where: {
              auditableType: SitePolygon.LARAVEL_TYPE,
              auditableId: sitePolygon.id,
              type: "comment"
            },
            transaction
          }
        );
        // The status history goes away with this version, but the comments written with it are kept.
        await AuditStatus.update(
          { auditableId: commentAnchor.id, type: "comment", oldStatus: null, newStatus: null },
          {
            where: {
              auditableType: SitePolygon.LARAVEL_TYPE,
              auditableId: sitePolygon.id,
              ...AuditStatus.STATUS_CHANGE_COMMENT_WHERE
            },
            transaction
          }
        );
      }

      await AuditStatus.destroy({
        where: {
          auditableType: SitePolygon.LARAVEL_TYPE,
          auditableId: sitePolygon.id
        },
        transaction
      });

      if (polygonUuid != null) {
        await ProjectPolygon.destroy({
          where: { polyUuid: polygonUuid },
          transaction
        });
      }

      if (polygonUuid != null) {
        const otherVersionsUsingGeometry = allVersions.filter(v => v.uuid !== uuid && v.polygonUuid === polygonUuid);

        if (otherVersionsUsingGeometry.length === 0) {
          await PolygonGeometry.destroy({
            where: { uuid: polygonUuid },
            transaction
          });
        }
      }

      if (pointUuid != null) {
        const otherVersionsUsingPoint = allVersions.filter(v => v.uuid !== uuid && v.pointUuid === pointUuid);

        if (otherVersionsUsingPoint.length === 0) {
          await PointGeometry.destroy({
            where: { uuid: pointUuid },
            transaction
          });
        }
      }

      await SitePolygon.destroy({
        where: { uuid },
        transaction
      });

      if (polygonUuid != null) {
        await this.polygonGeometryService.bulkUpdateProjectCentroids([polygonUuid], transaction);
      }
    });
  }

  private findRemainingCommentAnchor(deletedVersion: SitePolygon, allVersions: SitePolygon[]): SitePolygon | null {
    const remaining = allVersions.filter(version => version.uuid !== deletedVersion.uuid);
    if (remaining.length === 0) {
      return null;
    }

    const base = remaining.find(version => version.uuid === deletedVersion.primaryUuid);
    if (base != null) {
      return base;
    }

    return [...remaining].sort((left, right) => {
      const leftCreated = left.createdAt?.getTime() ?? left.id;
      const rightCreated = right.createdAt?.getTime() ?? right.id;
      if (leftCreated !== rightCreated) {
        return leftCreated - rightCreated;
      }
      return left.id - right.id;
    })[0];
  }

  async loadAssociationDtos(sitePolygons: SitePolygon[], lightResource: boolean) {
    const associationDtos: Record<number, AssociationDtos> = {};
    if (sitePolygons.length === 0) return associationDtos;

    const [customAttributesByUuid, indicatorsMap, sitesByUuid] = await Promise.all([
      this.polygonAttributeValuesService.getMapsByPolygonUuids(sitePolygons.map(sitePolygon => sitePolygon.uuid)),
      this.getIndicators(sitePolygons),
      this.getDtoSites(sitePolygons)
    ]);

    for (const [sitePolygonId, indicators] of Object.entries(indicatorsMap)) {
      associationDtos[Number(sitePolygonId)] = { indicators };
    }

    for (const sitePolygon of sitePolygons) {
      associationDtos[sitePolygon.id] ??= {};
      associationDtos[sitePolygon.id].customAttributes = customAttributesByUuid.get(sitePolygon.uuid) ?? {};
      associationDtos[sitePolygon.id].site = sitesByUuid.get(sitePolygon.siteUuid) ?? null;
    }

    if (lightResource) return associationDtos;

    const siteIds = uniq(Array.from(sitesByUuid.values(), ({ id }) => id));
    const [reports, { siteTrees, reportTrees }] = await Promise.all([
      this.getSiteReportsBySiteIds(siteIds),
      this.getTreeSpeciesBySiteIds(siteIds)
    ]);

    for (const { id, siteUuid } of sitePolygons) {
      const siteId = sitesByUuid.get(siteUuid)?.id;
      if (siteId == null) continue;

      associationDtos[id] ??= {};
      associationDtos[id].establishmentTreeSpecies = siteTrees[siteId]?.map(({ name, amount }) => ({
        name: name ?? "",
        amount: amount ?? 0
      }));
      associationDtos[id].reportingPeriods = reports[siteId]?.map(({ id, dueAt, submittedAt }) => {
        const treeSpecies = reportTrees[id]?.map(({ name, amount }) => ({ name: name ?? "", amount: amount ?? 0 }));
        return { dueAt, submittedAt, treeSpecies };
      });
    }

    return associationDtos;
  }

  async buildLightDto(
    sitePolygon: SitePolygon,
    { indicators, customAttributes, site }: AssociationDtos
  ): Promise<SitePolygonLightDto> {
    return new SitePolygonLightDto(sitePolygon, indicators, customAttributes, site);
  }

  async buildLightDocument(sitePolygons: SitePolygon[]) {
    const associations = await this.loadAssociationDtos(sitePolygons, true);
    const document = buildJsonApi(SitePolygonLightDto, { forceDataArray: true });
    for (const sitePolygon of sitePolygons) {
      document.addData(sitePolygon.uuid, await this.buildLightDto(sitePolygon, associations[sitePolygon.id] ?? {}));
    }
    return document;
  }

  async buildFullDto(
    sitePolygon: SitePolygon,
    { indicators, establishmentTreeSpecies, reportingPeriods, customAttributes, site }: AssociationDtos
  ): Promise<SitePolygonFullDto> {
    return new SitePolygonFullDto(
      sitePolygon,
      indicators,
      establishmentTreeSpecies,
      reportingPeriods,
      customAttributes,
      site
    );
  }

  /**
   * Get a mapping from site polygon ID to the sorted list of indicators for the polygon.
   */
  private async getIndicators(sitePolygons: SitePolygon[]) {
    const results: Record<number, IndicatorDto[]> = {};
    if (sitePolygons.length === 0) return results;

    const sitePolygonIds = sitePolygons.map(({ id }) => id);
    const plantStartById = new Map(sitePolygons.map(sp => [sp.id, sp.plantStart]));
    const modelClasses = uniq(Object.values(INDICATOR_MODEL_CLASSES));

    const indicatorBatches = await Promise.all(
      modelClasses.map(modelClass => modelClass.findAll({ where: { sitePolygonId: { [Op.in]: sitePolygonIds } } }))
    );

    for (const indicators of indicatorBatches) {
      let fields: string[] | undefined = undefined;
      for (const indicator of indicators) {
        if (fields === undefined) {
          fields = apiAttributes(INDICATOR_DTOS[indicator.indicatorSlug]);
        }

        results[indicator.sitePolygonId] ??= [];
        let dto = pick(indicator, fields) as IndicatorDto;
        if (
          (dto.indicatorSlug === "treeCoverLoss" || dto.indicatorSlug === "treeCoverLossFires") &&
          dto.value != null
        ) {
          const plantStart = plantStartById.get(indicator.sitePolygonId);
          if (plantStart != null) {
            const plantStartYear = new Date(plantStart).getFullYear();
            const startYear = plantStartYear - 10;
            const endYear = plantStartYear;
            dto = {
              ...dto,
              value: Object.fromEntries(
                Object.entries(dto.value).filter(([year]) => {
                  const y = parseInt(year, 10);
                  return y >= startYear && y <= endYear;
                })
              )
            };
          }
        }
        results[indicator.sitePolygonId].push(dto);
      }
    }

    for (const indicators of Object.values(results)) {
      indicators.sort(({ indicatorSlug: slugA }, { indicatorSlug: slugB }) => {
        const indexA = INDICATOR_SLUGS.indexOf(slugA);
        const indexB = INDICATOR_SLUGS.indexOf(slugB);
        return indexA < indexB ? -1 : indexB < indexA ? 1 : 0;
      });
    }

    return results;
  }

  /**
   * Get a mapping from site uuid to the site (with its project) that the polygon DTOs read. Its id also maps
   * the site polygons' Site UUID to the Site ID used by getTreeSpeciesBySiteIds() and getSiteReportsBySiteIds().
   * Polygons loaded with the index query's site join already carry their site; the rest are loaded in one query.
   */
  private async getDtoSites(sitePolygons: SitePolygon[]) {
    const sitesByUuid = new Map<string, Site>();
    for (const { site, siteUuid } of sitePolygons) {
      if (site?.project != null) sitesByUuid.set(siteUuid, site);
    }

    const missingSiteUuids = uniq(sitePolygons.map(({ siteUuid }) => siteUuid)).filter(
      siteUuid => !sitesByUuid.has(siteUuid)
    );
    if (missingSiteUuids.length > 0) {
      const sites = await Site.findAll({
        where: { uuid: { [Op.in]: missingSiteUuids } },
        attributes: ["id", "uuid", "projectId", "name", "ppcExternalId"],
        include: [{ association: "project", attributes: ["uuid", "shortName", "name", "level0Project"] }]
      });
      for (const site of sites) sitesByUuid.set(site.uuid, site);
    }

    return sitesByUuid;
  }

  /**
   * Get two mappings of tree species sets: one of reports by report id, and the other of sites by site id.
   */
  private async getTreeSpeciesBySiteIds(siteIds: number[]) {
    if (siteIds.length === 0) return { siteTrees: {}, reportTrees: {} };

    const siteReportIds = Subquery.select(SiteReport, "id").in("siteId", siteIds).literal;
    const trees = await TreeSpecies.visible()
      .collection("tree-planted")
      .findAll({
        where: {
          [Op.or]: [
            {
              speciesableType: Site.LARAVEL_TYPE,
              speciesableId: { [Op.in]: siteIds }
            },
            {
              speciesableType: SiteReport.LARAVEL_TYPE,
              speciesableId: { [Op.in]: siteReportIds }
            }
          ]
        },
        attributes: ["speciesableType", "speciesableId", "name", "amount"]
      });
    const siteTrees = groupBy(
      trees.filter(({ speciesableType }) => speciesableType === Site.LARAVEL_TYPE),
      "speciesableId"
    ) as Record<number, TreeSpecies[]>;
    const reportTrees = groupBy(
      trees.filter(({ speciesableType }) => speciesableType === SiteReport.LARAVEL_TYPE),
      "speciesableId"
    ) as Record<number, TreeSpecies[]>;
    return { siteTrees, reportTrees };
  }

  /**
   * Get a mapping of site id to a list of site reports. Only id, siteId, dueAt and submittedAt are loaded
   * on the resulting reports.
   */
  private async getSiteReportsBySiteIds(siteIds: number[]) {
    if (siteIds.length === 0) return {};

    return groupBy(
      await SiteReport.findAll({
        where: { siteId: { [Op.in]: siteIds } },
        attributes: ["id", "siteId", "dueAt", "submittedAt"]
      }),
      "siteId"
    ) as Record<number, SiteReport[]>;
  }

  async updateBulkStatus(
    status: PolygonStatus,
    sitePolygonsUpdate: SitePolygonStatusUpdate[],
    comment: string | null | undefined,
    user: User | null
  ) {
    const uuids = sitePolygonsUpdate.map(d => d.id);
    await this.assertStatusUpdateAllowed(status, uuids);

    const sitePolygons = await this.transaction(async transaction => {
      const previous = await SitePolygon.findAll({
        where: { uuid: { [Op.in]: uuids } },
        attributes: ["id", "status"],
        transaction
      });
      await SitePolygon.update({ status }, { where: { uuid: { [Op.in]: uuids } }, transaction });
      const updated = await SitePolygon.findAll({ where: { uuid: { [Op.in]: uuids } }, transaction });

      const auditStatusRecords = this.createAuditStatusRecords(previous, status, comment, user) as Array<
        Attributes<AuditStatus>
      >;
      if (auditStatusRecords.length > 0) {
        await AuditStatus.bulkCreate(auditStatusRecords, { transaction });
      }
      return updated;
    });

    if (status === "approved" && user != null) {
      await this.triggerProjectValidationJobs(sitePolygons, user.id);
    }

    return sitePolygons;
  }

  async assertStatusUpdateAllowed(status: PolygonStatus, uuids: string[]) {
    if (status !== POLYGON_PENDING_APPROVAL && status !== POLYGON_APPROVED) return;

    const requestedSitePolygons = await SitePolygon.findAll({
      where: { uuid: { [Op.in]: uuids } },
      attributes: ["uuid", "status", "validationStatus"]
    });
    const sitePolygonsByUuid = new Map(requestedSitePolygons.map(sitePolygon => [sitePolygon.uuid, sitePolygon]));
    const ineligibleUuids = uuids.filter(uuid => {
      const sitePolygon = sitePolygonsByUuid.get(uuid);
      return sitePolygon == null || !isEligibleForStatus(status, sitePolygon);
    });
    if (ineligibleUuids.length === 0) return;

    throw new BadRequestException(
      status === POLYGON_APPROVED
        ? "Site polygons must have a Passed or Partially Passed validation result before they can be approved. " +
            `Ineligible UUIDs: ${ineligibleUuids.join(", ")}`
        : "Site polygons must be Draft or Information Required with a Passed or Partially Passed validation " +
            `result before they can be submitted. Ineligible UUIDs: ${ineligibleUuids.join(", ")}`
    );
  }

  filterEligibleForStatus(status: PolygonStatus, sitePolygons: SitePolygon[]) {
    return sitePolygons.filter(
      sitePolygon =>
        isEligibleForStatus(status, sitePolygon) &&
        (status !== POLYGON_APPROVED || sitePolygon.status === POLYGON_PENDING_APPROVAL)
    );
  }

  async enqueuePolygonValidation(
    rawPolygonUuids: string[],
    userId: number,
    options: { siteUuid?: string; triggerType: "pending-approval" | "gh_push" | "upload" }
  ): Promise<void> {
    const polygonUuids = [...new Set(rawPolygonUuids.filter(uuid => uuid.length > 0))];
    if (polygonUuids.length === 0) return;

    const { siteUuid, triggerType } = options;

    let siteName: string | null = null;
    if (siteUuid != null) {
      const site = await Site.findOne({ where: { uuid: siteUuid }, attributes: ["id", "name"] });
      siteName = site?.name ?? siteUuid;
    }

    const delayedJob = await DelayedJob.create({
      isAcknowledged: false,
      name: "Polygon Validation",
      totalContent: polygonUuids.length,
      processedContent: 0,
      progressMessage: "Queued for automated validation...",
      createdBy: userId,
      metadata: {
        entity_id: null,
        entity_type: Site.LARAVEL_TYPE,
        entity_name: siteName,
        trigger_type: triggerType
      } as Record<string, unknown>
    } as unknown as DelayedJob);

    await this.validationQueue.add("polygonValidation", {
      polygonUuids,
      validationTypes: [...VALIDATION_TYPES],
      delayedJobId: delayedJob.id,
      siteUuid,
      triggerType
    });

    this.logger.log(
      `Queued automated polygon validation for ${polygonUuids.length} polygons (trigger: ${triggerType}, delayedJobId: ${delayedJob.id})`
    );
  }

  async promoteEligibleGhPolygons(rawPolygonUuids: string[]): Promise<number> {
    const polygonUuids = [...new Set(rawPolygonUuids.filter(uuid => uuid.length > 0))];
    if (polygonUuids.length === 0) return 0;

    const sitePolygons = await SitePolygon.findAll({
      where: {
        polygonUuid: { [Op.in]: polygonUuids },
        isActive: true,
        status: POLYGON_DRAFT,
        validationStatus: { [Op.in]: [...POLYGON_VALIDATION_PASSING_STATUSES] }
      }
    });
    if (sitePolygons.length === 0) return 0;

    const userId = UserContext.authenticatedUserId;
    const user =
      userId == null
        ? null
        : await User.findByPk(userId, { attributes: ["id", "emailAddress", "firstName", "lastName"] });

    await SitePolygon.update(
      { status: POLYGON_PENDING_APPROVAL },
      { where: { id: { [Op.in]: sitePolygons.map(sp => sp.id) } } }
    );

    const auditStatusRecords = this.createAuditStatusRecords(
      sitePolygons,
      POLYGON_PENDING_APPROVAL,
      "Automatically submitted after GreenHouse push validation",
      user
    ) as Array<Attributes<AuditStatus>>;
    if (auditStatusRecords.length > 0) {
      await AuditStatus.bulkCreate(auditStatusRecords);
    }

    this.logger.log(`Promoted ${sitePolygons.length} GH polygons to pending-approval after validation`);
    return sitePolygons.length;
  }

  async triggerProjectValidationJobs(sitePolygons: SitePolygon[], userId: number): Promise<void> {
    const siteUuids = [
      ...new Set(sitePolygons.map(sp => sp.siteUuid).filter((uuid): uuid is string => uuid != null && uuid !== ""))
    ];
    if (siteUuids.length === 0) {
      return;
    }

    const sites = await Site.findAll({
      where: { uuid: { [Op.in]: siteUuids } },
      attributes: ["id", "projectId", "name"]
    });

    const projectIds = [...new Set(sites.map(s => s.projectId).filter((id): id is number => id != null))];
    if (projectIds.length === 0) {
      return;
    }

    for (const projectId of projectIds) {
      try {
        const project = await Project.findByPk(projectId, { attributes: ["id", "name"] });
        if (project === null) {
          this.logger.warn(`Project with ID ${projectId} not found, skipping validation job creation`);
          continue;
        }

        const delayedJob = await DelayedJob.create({
          isAcknowledged: false,
          name: "Project Area Validation Refresh",
          totalContent: 0,
          processedContent: 0,
          progressMessage: "Starting project-wide validation...",
          createdBy: userId,
          metadata: {
            entity_id: project.id,
            entity_type: Project.LARAVEL_TYPE,
            entity_name: project.name ?? null
          }
        } as DelayedJob);

        await this.validationQueue.add("projectValidation", {
          projectId,
          validationTypes: ["ESTIMATED_AREA"],
          delayedJobId: delayedJob.id
        });

        this.logger.log(`Queued project area validation refresh for project ${projectId} (job ${delayedJob.id})`);
      } catch (error) {
        this.logger.error(
          `Failed to queue project area validation refresh for project ${projectId}`,
          error instanceof Error ? error.stack : String(error)
        );
      }
    }
  }

  /**
   * Expects the site polygons as they were loaded before the status update, so their previous status can be recorded.
   */
  private createAuditStatusRecords(
    sitePolygons: SitePolygon[],
    status: PolygonStatus,
    comment: string | null | undefined,
    user: User | null
  ): Array<Partial<AuditStatus>> {
    return sitePolygons.map(sitePolygon => ({
      auditableType: SitePolygon.LARAVEL_TYPE,
      auditableId: sitePolygon.id,
      userId: user?.id ?? null,
      createdBy: user?.emailAddress ?? null,
      firstName: user?.firstName ?? null,
      lastName: user?.lastName ?? null,
      comment: comment ?? null,
      status,
      oldStatus: sitePolygon.status,
      newStatus: status,
      type: "status",
      isActive: null
    }));
  }
}
