import { Injectable } from "@nestjs/common";
import { col, fn, literal, Op } from "sequelize";
import { isEmpty, uniq } from "lodash";
import { getStableRequestQuery } from "@terramatch-microservices/common/util";
import {
  POLYGON_STATUSES,
  POLYGON_VALIDATION_NOT_CHECKED,
  POLYGON_VALIDATION_STATUSES,
  PolygonStatus,
  SITE_POLYGON_PRACTICES,
  SITE_POLYGON_SUBMISSION_CYCLES,
  SITE_POLYGON_TARGET_SYSTEMS
} from "@terramatch-microservices/database/constants";
import { SitePolygon } from "@terramatch-microservices/database/entities";
import {
  HectaresIndicatorSummaryDto,
  IndicatorSummaryDto,
  SitePolygonSummaryDto,
  TreeCoverLossSummaryDto
} from "./dto/site-polygon-summary.dto";
import {
  SUMMARY_INDICATOR_SLUGS,
  SummaryFacet,
  SummaryIndicatorSlug,
  SitePolygonSummaryQueryDto
} from "./dto/site-polygon-summary-query.dto";
import { INDICATOR_MODEL_CLASSES, JsonArrayColumn, jsonArrayContainsSql } from "./site-polygon-column-query.builder";
import { SitePolygonMapIndexQueryBuilder } from "./site-polygon-map-index-query.builder";
import { applySitePolygonScopeFilters } from "./site-polygon-scope-filters";

const TREE_COVER_LOSS_SLUGS = new Set<SummaryIndicatorSlug>(["treeCoverLoss", "treeCoverLossFires"]);

type AggregateTotalsRow = {
  sumNumTrees: string | number | null;
  sumCalcArea: string | number | null;
  minCalcArea: string | number | null;
  maxCalcArea: string | number | null;
  totalPolygons: string | number | null;
};

type ColumnCountRow = {
  value: string | null;
  count: string | number;
};

type FacetCounts = Partial<Record<SummaryFacet, Record<string, number>>>;

/**
 * How each facet is counted. "column" facets are single-valued columns counted with GROUP BY; a null value
 * counts toward `nullOption` when set. "jsonArray" facets are JSON array columns, counted per option with
 * JSON_CONTAINS, so a polygon with several values counts toward each of them.
 */
type FacetConfig =
  | { type: "column"; column: string; options: readonly string[]; nullOption?: string }
  | { type: "jsonArray"; column: JsonArrayColumn; options: readonly string[] };

const FACET_CONFIGS: Record<SummaryFacet, FacetConfig> = {
  polygonStatus: { type: "column", column: "SitePolygon.status", options: POLYGON_STATUSES },
  practice: { type: "jsonArray", column: "practice", options: SITE_POLYGON_PRACTICES },
  submissionCycle: { type: "column", column: "SitePolygon.submission_cycle", options: SITE_POLYGON_SUBMISSION_CYCLES },
  targetSys: { type: "column", column: "SitePolygon.target_sys", options: SITE_POLYGON_TARGET_SYSTEMS },
  // A null validation status is what the validationStatus[] filter calls "not_checked".
  validationStatus: {
    type: "column",
    column: "SitePolygon.validation_status",
    options: [POLYGON_VALIDATION_NOT_CHECKED, ...POLYGON_VALIDATION_STATUSES],
    nullOption: POLYGON_VALIDATION_NOT_CHECKED
  }
};

type JsonArrayCountRow = Partial<Record<string, string | number | null>>;

type IndicatorValueRow = {
  sitePolygonId: number;
  yearOfAnalysis: number;
  value: Record<string, unknown> | null;
};

/**
 * Counts polygons per value of one SitePolygon column, with every option present (0 when nothing matches).
 * A null value counts toward nullOption when it is set. Values that are not in options are left out.
 */
const countByColumn = async (
  builder: SitePolygonMapIndexQueryBuilder,
  column: string,
  options: readonly string[],
  nullOption?: string
): Promise<Record<string, number>> => {
  const counts = Object.fromEntries(options.map(option => [option, 0]));
  const rows = (await SitePolygon.findAll({
    ...builder.findOptionsForAggregation([
      [col(column), "value"],
      [fn("COUNT", col("SitePolygon.id")), "count"]
    ]),
    group: [col(column)],
    raw: true
  })) as unknown as ColumnCountRow[];
  for (const { value, count } of rows) {
    const option = value ?? nullOption;
    if (option != null && counts[option] != null) {
      counts[option] = Number(count);
    }
  }
  return counts;
};

@Injectable()
export class SitePolygonSummaryService {
  async getSummary(query: SitePolygonSummaryQueryDto): Promise<SitePolygonSummaryDto> {
    const builder = new SitePolygonMapIndexQueryBuilder();
    await applySitePolygonScopeFilters(builder, query, {
      requireSiteOrProject: !isEmpty(query.indicatorSlug) || !isEmpty(query.facet)
    });

    const [base, indicators, facetCounts] = await Promise.all([
      this.buildBaseAggregates(builder),
      this.buildIndicatorAggregates(builder, query.indicatorSlug),
      this.buildFacetCounts(query)
    ]);

    return new SitePolygonSummaryDto({
      ...base,
      ...(indicators != null ? { indicators } : {}),
      ...(facetCounts != null ? { facetCounts } : {})
    });
  }

  getResourceId(query: SitePolygonSummaryQueryDto): string {
    return getStableRequestQuery(query);
  }

  private async buildBaseAggregates(builder: SitePolygonMapIndexQueryBuilder) {
    const [totalsRows, countByStatus] = await Promise.all([
      SitePolygon.findAll({
        ...builder.findOptionsForAggregation([
          [fn("COALESCE", fn("SUM", col("num_trees")), 0), "sumNumTrees"],
          [fn("COALESCE", fn("SUM", col("calc_area")), 0), "sumCalcArea"],
          [fn("MIN", col("calc_area")), "minCalcArea"],
          [fn("MAX", col("calc_area")), "maxCalcArea"],
          [fn("COUNT", col("SitePolygon.id")), "totalPolygons"]
        ]),
        raw: true
      }) as unknown as Promise<AggregateTotalsRow[]>,
      countByColumn(builder, "SitePolygon.status", POLYGON_STATUSES) as Promise<Record<PolygonStatus, number>>
    ]);
    const totalsRow = totalsRows[0];

    return {
      sumNumTrees: Number(totalsRow?.sumNumTrees ?? 0),
      sumCalcArea: Number(totalsRow?.sumCalcArea ?? 0),
      minCalcArea: totalsRow?.minCalcArea == null ? null : Number(totalsRow.minCalcArea),
      maxCalcArea: totalsRow?.maxCalcArea == null ? null : Number(totalsRow.maxCalcArea),
      totalPolygons: Number(totalsRow?.totalPolygons ?? 0),
      countByStatus
    };
  }

  private async buildFacetCounts(query: SitePolygonSummaryQueryDto): Promise<FacetCounts | undefined> {
    if (query.facet == null || query.facet.length === 0) {
      return undefined;
    }

    const counts = await Promise.all(
      uniq(query.facet).map(async facet => [facet, await this.countFacet(query, facet)] as const)
    );
    return Object.fromEntries(counts);
  }

  /**
   * Counts polygons per option of one facet. The facet's own filter is left out (every other filter in the
   * request still applies) so that selecting one option doesn't zero out the others.
   */
  private async countFacet(query: SitePolygonSummaryQueryDto, facet: SummaryFacet): Promise<Record<string, number>> {
    const builder = new SitePolygonMapIndexQueryBuilder();
    // getSummary has already validated the scope, including the site or project that facets require.
    await applySitePolygonScopeFilters(builder, { ...query, [facet]: undefined }, { requireSiteOrProject: false });

    const config = FACET_CONFIGS[facet];
    if (config.type === "jsonArray") {
      const counts = Object.fromEntries(config.options.map(option => [option, 0]));
      const [row] = (await SitePolygon.findAll({
        ...builder.findOptionsForAggregation(
          config.options.map(option => [
            fn("COALESCE", fn("SUM", literal(jsonArrayContainsSql(config.column, option))), 0),
            option
          ])
        ),
        raw: true
      })) as unknown as JsonArrayCountRow[];
      for (const option of config.options) {
        counts[option] = Number(row?.[option] ?? 0);
      }
      return counts;
    }

    return countByColumn(builder, config.column, config.options, config.nullOption);
  }

  private async buildIndicatorAggregates(
    builder: SitePolygonMapIndexQueryBuilder,
    indicatorSlugs?: SummaryIndicatorSlug[]
  ): Promise<Partial<Record<SummaryIndicatorSlug, IndicatorSummaryDto>> | undefined> {
    if (indicatorSlugs == null || indicatorSlugs.length === 0) {
      return undefined;
    }

    const uniqueSlugs = [...new Set(indicatorSlugs)].filter((slug): slug is SummaryIndicatorSlug =>
      (SUMMARY_INDICATOR_SLUGS as readonly string[]).includes(slug)
    );
    if (uniqueSlugs.length === 0) {
      return undefined;
    }

    const idRows = (await SitePolygon.findAll({
      ...builder.findOptionsForAggregation(["id"]),
      raw: true
    })) as unknown as Array<{ id: number }>;
    const polygonIds = idRows.map(row => row.id);
    const totalPolygons = polygonIds.length;

    if (totalPolygons === 0) {
      return Object.fromEntries(uniqueSlugs.map(slug => [slug, this.emptyIndicatorSummary(slug)])) as Partial<
        Record<SummaryIndicatorSlug, IndicatorSummaryDto>
      >;
    }

    const summaries = await Promise.all(
      uniqueSlugs.map(async slug => [slug, await this.summarizeIndicator(slug, polygonIds, totalPolygons)] as const)
    );

    return Object.fromEntries(summaries);
  }

  private emptyIndicatorSummary(slug: SummaryIndicatorSlug): IndicatorSummaryDto {
    if (TREE_COVER_LOSS_SLUGS.has(slug)) {
      return {
        sumByYear: {},
        polygonsWithLoss: 0,
        polygonsNoLoss: 0,
        polygonsWithIndicator: 0,
        polygonsMissing: 0
      };
    }

    return {
      sumByBucket: {},
      polygonsWithIndicator: 0,
      polygonsMissing: 0
    };
  }

  private async summarizeIndicator(
    slug: SummaryIndicatorSlug,
    polygonIds: number[],
    totalPolygons: number
  ): Promise<IndicatorSummaryDto> {
    const IndicatorClass = INDICATOR_MODEL_CLASSES[slug];
    const rows = (await IndicatorClass.findAll({
      where: {
        sitePolygonId: { [Op.in]: polygonIds },
        indicatorSlug: slug
      },
      attributes: ["sitePolygonId", "yearOfAnalysis", "value"],
      raw: true
    })) as unknown as IndicatorValueRow[];

    const latestByPolygon = this.pickLatestIndicatorRowPerPolygon(rows);

    if (TREE_COVER_LOSS_SLUGS.has(slug)) {
      return this.summarizeTreeCoverLoss(latestByPolygon, totalPolygons);
    }

    return this.summarizeHectares(latestByPolygon, totalPolygons);
  }

  private pickLatestIndicatorRowPerPolygon(rows: IndicatorValueRow[]): Map<number, Record<string, unknown>> {
    const yearByPolygon = new Map<number, number>();
    const byPolygon = new Map<number, Record<string, unknown>>();

    for (const row of rows) {
      if (row.value == null || typeof row.value !== "object") {
        continue;
      }
      const previousYear = yearByPolygon.get(row.sitePolygonId);
      if (previousYear != null && previousYear >= row.yearOfAnalysis) {
        continue;
      }
      yearByPolygon.set(row.sitePolygonId, row.yearOfAnalysis);
      byPolygon.set(row.sitePolygonId, row.value as Record<string, unknown>);
    }

    return byPolygon;
  }

  private summarizeTreeCoverLoss(
    valuesByPolygon: Map<number, Record<string, unknown>>,
    totalPolygons: number
  ): TreeCoverLossSummaryDto {
    const sumByYear: Record<string, number> = {};
    let polygonsWithLoss = 0;
    let polygonsNoLoss = 0;

    for (const value of valuesByPolygon.values()) {
      let polygonTotal = 0;
      for (const [year, raw] of Object.entries(value)) {
        const amount = this.toNumber(raw);
        if (amount == null) continue;
        sumByYear[year] = (sumByYear[year] ?? 0) + amount;
        polygonTotal += amount;
      }
      if (polygonTotal > 0) {
        polygonsWithLoss += 1;
      } else {
        polygonsNoLoss += 1;
      }
    }

    const polygonsWithIndicator = valuesByPolygon.size;
    return {
      sumByYear,
      polygonsWithLoss,
      polygonsNoLoss,
      polygonsWithIndicator,
      polygonsMissing: Math.max(0, totalPolygons - polygonsWithIndicator)
    };
  }

  private summarizeHectares(
    valuesByPolygon: Map<number, Record<string, unknown>>,
    totalPolygons: number
  ): HectaresIndicatorSummaryDto {
    const sumByBucket: Record<string, number> = {};

    for (const value of valuesByPolygon.values()) {
      for (const [bucket, raw] of Object.entries(value)) {
        const amount = this.toNumber(raw);
        if (amount == null) continue;
        sumByBucket[bucket] = (sumByBucket[bucket] ?? 0) + amount;
      }
    }

    const polygonsWithIndicator = valuesByPolygon.size;
    return {
      sumByBucket,
      polygonsWithIndicator,
      polygonsMissing: Math.max(0, totalPolygons - polygonsWithIndicator)
    };
  }

  private toNumber(value: unknown): number | null {
    if (value == null) return null;
    const num = typeof value === "number" ? value : Number(value);
    return Number.isFinite(num) ? num : null;
  }
}
