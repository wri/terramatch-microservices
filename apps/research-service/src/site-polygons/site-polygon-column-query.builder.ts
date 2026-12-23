import { FindAttributeOptions, FindOptions, literal, Op, WhereOptions } from "sequelize";
import {
  CriteriaSite,
  IndicatorOutputFieldMonitoring,
  IndicatorOutputHectares,
  IndicatorOutputMsuCarbon,
  IndicatorOutputTreeCount,
  IndicatorOutputTreeCover,
  IndicatorOutputTreeCoverLoss,
  Project,
  Site,
  SitePolygon
} from "@terramatch-microservices/database/entities";
import {
  IndicatorSlug,
  POLYGON_VALIDATION_NOT_CHECKED,
  PolygonStatus,
  VALIDATION_CRITERIA_IDS
} from "@terramatch-microservices/database/constants";
import { BadRequestException } from "@nestjs/common";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { ModelCtor, ModelStatic } from "sequelize-typescript";
import { omit, uniq } from "lodash";
import { Subquery } from "@terramatch-microservices/database/util/subquery.builder";
import { SitePolygonProjectFiltersDto } from "./dto/site-polygon-project-filters.dto";
import { SITE_POLYGON_SEARCH_FIELDS, SitePolygonSearchField } from "./dto/site-polygon-search-fields";
import { hasProjectContextFilters, projectContextIdsSubquery } from "./project-context-filters";

type IndicatorModel =
  | IndicatorOutputTreeCover
  | IndicatorOutputTreeCoverLoss
  | IndicatorOutputHectares
  | IndicatorOutputTreeCount
  | IndicatorOutputFieldMonitoring
  | IndicatorOutputMsuCarbon;

type IndicatorClass<T extends IndicatorModel> = ModelCtor<T> & ModelStatic<T>;

export const INDICATOR_MODEL_CLASSES: { [Slug in IndicatorSlug]: IndicatorClass<IndicatorModel> } = {
  treeCover: IndicatorOutputTreeCover,
  treeCoverLoss: IndicatorOutputTreeCoverLoss,
  treeCoverLossFires: IndicatorOutputTreeCoverLoss,
  restorationByEcoRegion: IndicatorOutputHectares,
  restorationByStrategy: IndicatorOutputHectares,
  restorationByLandUse: IndicatorOutputHectares,
  treeCount: IndicatorOutputTreeCount,
  earlyTreeVerification: IndicatorOutputTreeCount,
  fieldMonitoring: IndicatorOutputFieldMonitoring,
  msuCarbon: IndicatorOutputMsuCarbon
};

export type JsonArrayColumn = "practice" | "distr";

/** SQL that is 1 when the polygon's JSON array column contains the value (escaped), 0 otherwise. */
export const jsonArrayContainsSql = (column: JsonArrayColumn, value: string) =>
  `JSON_CONTAINS(SitePolygon.${column}, ${SitePolygon.sql.escape(JSON.stringify(value))}, '$')`;

export class SitePolygonColumnQueryBuilder extends PaginatedQueryBuilder<SitePolygon> {
  constructor(pageSize?: number) {
    super(SitePolygon, pageSize);
    this.where({ isActive: true });
  }

  includeSoftDeleted(): this {
    this.findOptions.paranoid = false;
    return this;
  }

  filterSoftDeletedOnly(): this {
    return this.where({ deletedAt: { [Op.ne]: null } });
  }

  async filterSiteUuids(siteUuids: string[]) {
    return this.where({ siteUuid: { [Op.in]: siteUuids } });
  }

  async filterProjectUuids(projectUuids: string[]) {
    const siteUuids = Subquery.select(Site, "uuid").in(
      "projectId",
      Subquery.select(Project, "id").in("uuid", projectUuids).literal
    ).literal;
    return this.where({ siteUuid: { [Op.in]: siteUuids } });
  }

  filterProjectContext(filters: SitePolygonProjectFiltersDto, excludeTestProjects: boolean) {
    if (!hasProjectContextFilters(filters) && !excludeTestProjects) return this;

    const projectIds = projectContextIdsSubquery(filters, excludeTestProjects);
    const siteUuids = Subquery.select(Site, "uuid").in("projectId", projectIds).literal;
    return this.where({ siteUuid: { [Op.in]: siteUuids } });
  }

  async filterPolygonUuids(polygonUuids: string[]) {
    return this.where({ polygonUuid: { [Op.in]: polygonUuids } });
  }

  excludeUuids(uuids?: string[]) {
    if (uuids == null || uuids.length === 0) return this;

    const primaryUuids = Subquery.select(SitePolygon, "primaryUuid").in("uuid", uuids).literal;
    return this.where({ uuid: { [Op.notIn]: uuids }, primaryUuid: { [Op.notIn]: primaryUuids } });
  }

  async addSearch(searchTerm: string, fields?: SitePolygonSearchField[]) {
    const selectedFields =
      fields != null && fields.length > 0 ? fields : ([...SITE_POLYGON_SEARCH_FIELDS] as SitePolygonSearchField[]);
    const conditions: WhereOptions[] = [];
    const contains = SitePolygon.sql.escape(`%${searchTerm}%`);

    if (selectedFields.includes("siteName")) {
      const siteUuids = Subquery.select(Site, "uuid").andLiteral(
        `${Subquery.clauseBuilder(Site).field("name")} LIKE ${contains}`
      ).literal;
      conditions.push({ siteUuid: { [Op.in]: siteUuids } });
    }

    if (selectedFields.includes("polyName")) {
      conditions.push({ polyName: { [Op.like]: `%${searchTerm}%` } });
    }

    if (selectedFields.includes("polygonUuid")) {
      conditions.push({ polygonUuid: { [Op.like]: `%${searchTerm}%` } });
    }

    if (conditions.length === 0) return this;

    return this.where({ [Op.or]: conditions });
  }

  async filterValidationStatus(validationStatuses: string[]) {
    const otherStatuses = validationStatuses.filter(status => status !== POLYGON_VALIDATION_NOT_CHECKED);
    const hasNotChecked = otherStatuses.length !== validationStatuses.length;

    if (hasNotChecked && otherStatuses.length > 0) {
      return this.where({
        [Op.or]: [{ validationStatus: null }, { validationStatus: { [Op.in]: otherStatuses } }]
      });
    } else if (hasNotChecked) {
      return this.where({ validationStatus: null });
    } else {
      return this.where({ validationStatus: { [Op.in]: otherStatuses } });
    }
  }

  hasStatuses(polygonStatuses?: PolygonStatus[]) {
    if (polygonStatuses != null && polygonStatuses.length > 0) {
      this.where({ status: { [Op.in]: polygonStatuses } });
    }
    return this;
  }

  modifiedSince(date?: Date) {
    if (date != null) this.where({ updatedAt: { [Op.gte]: date } });
    return this;
  }

  filterPlantStartRange(from?: Date, to?: Date) {
    if (from == null && to == null) return this;
    const parts: WhereOptions[] = [{ plantStart: { [Op.ne]: null } }];
    if (from != null) parts.push({ plantStart: { [Op.gte]: from } });
    if (to != null) parts.push({ plantStart: { [Op.lte]: to } });
    this.where({ [Op.and]: parts });
    return this;
  }

  filterCalcAreaRange(min?: number, max?: number) {
    if (min != null) this.where({ calcArea: { [Op.gte]: min } });
    if (max != null) this.where({ calcArea: { [Op.lte]: max } });
    return this;
  }

  filterPractice(practices?: string[]) {
    if (practices == null || practices.length === 0) return this;
    this.where(this.buildJsonArrayOverlapWhere("practice", practices));
    return this;
  }

  filterDistr(distributions?: string[]) {
    if (distributions == null || distributions.length === 0) return this;
    this.where(this.buildJsonArrayOverlapWhere("distr", distributions));
    return this;
  }

  filterSubmissionCycle(submissionCycles?: string[]) {
    if (submissionCycles == null || submissionCycles.length === 0) return this;
    this.where({
      [Op.and]: [{ submissionCycle: { [Op.ne]: null } }, { submissionCycle: { [Op.in]: submissionCycles } }]
    });
    return this;
  }

  filterTargetSys(values?: string[]) {
    if (values == null || values.length === 0) return this;
    this.where({
      [Op.and]: [{ targetSys: { [Op.ne]: null } }, { targetSys: { [Op.in]: values } }]
    });
    return this;
  }

  filterSource(values?: string[]) {
    if (values == null || values.length === 0) return this;
    this.where({
      [Op.and]: [{ source: { [Op.ne]: null } }, { source: { [Op.in]: values } }]
    });
    return this;
  }

  filterHasOverlap(hasOverlap?: boolean) {
    if (hasOverlap !== true) return this;

    const criteriaTable = CriteriaSite.tableName;
    this.where(
      literal(
        `EXISTS (SELECT 1 FROM ${criteriaTable} WHERE ${criteriaTable}.polygon_id = SitePolygon.poly_id AND ` +
          `${criteriaTable}.criteria_id = ${SitePolygon.sql.escape(VALIDATION_CRITERIA_IDS.OVERLAPPING)} AND ` +
          `${criteriaTable}.valid = 0)`
      )
    );
    return this;
  }

  filterHasDisturbance(hasDisturbance?: boolean) {
    if (hasDisturbance !== true) return this;
    this.where({ disturbanceId: { [Op.ne]: null } });
    return this;
  }

  isMissingIndicators(indicatorSlugs?: IndicatorSlug[]) {
    if (indicatorSlugs != null) {
      const literals = uniq(indicatorSlugs).map(slug => {
        const model = INDICATOR_MODEL_CLASSES[slug];
        if (model == null) throw new BadRequestException(`Unrecognized indicator slug: ${slug}`);

        const tableName = model.tableName;
        return literal(
          `(SELECT COUNT(*) = 0 FROM ${tableName} WHERE indicator_slug = ${SitePolygon.sql.escape(
            slug
          )} AND site_polygon_id = SitePolygon.id)`
        );
      });
      this.where({ [Op.and]: literals });
    }
    return this;
  }

  hasPresentIndicators(indicatorSlugs?: IndicatorSlug[]) {
    if (indicatorSlugs != null) {
      const literals = uniq(indicatorSlugs).map(slug => {
        const model = INDICATOR_MODEL_CLASSES[slug];
        if (model == null) throw new BadRequestException(`Unrecognized indicator slug: ${slug}`);

        const tableName = model.tableName;
        return literal(
          `(SELECT COUNT(*) > 0 from ${tableName} WHERE indicator_slug = ${SitePolygon.sql.escape(
            slug
          )} AND site_polygon_id = SitePolygon.id)`
        );
      });
      this.where({ [Op.and]: literals });
    }
    return this;
  }

  /**
   * Aggregates only read SitePolygon columns, and no filter references an included model, so the includes
   * (all belongsTo, used for row display and sorting) are dropped rather than selected and discarded.
   */
  findOptionsForAggregation(attributes: FindAttributeOptions): FindOptions {
    return {
      ...omit(this.findOptions, ["limit", "offset", "order", "attributes", "include"]),
      attributes
    };
  }

  private buildJsonArrayOverlapWhere(column: JsonArrayColumn, values: string[]): WhereOptions {
    const orContains = values.map(slug => literal(`${jsonArrayContainsSql(column, slug)} = 1`));
    return {
      [Op.and]: [
        { [column]: { [Op.ne]: null } } as WhereOptions,
        literal(`JSON_LENGTH(SitePolygon.${column}) > 0`),
        { [Op.or]: orContains }
      ]
    };
  }
}
