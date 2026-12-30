import { assertNotNull } from "@terramatch-microservices/common/util/repl/assertions";
import { columnValue, parseCsv } from "@terramatch-microservices/common/util/repl/csv";
import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { FinancialIndicator } from "@terramatch-microservices/database/entities";
import { groupBy, uniq } from "lodash";

type Options = {
  /** Default true. When true, only report what would be changed. */
  dryRun?: boolean;
  /** In local dev: filesystem path. In AWS REPL: key in the wri-tm-repl S3 bucket. */
  csvPath?: string;
};

const DEFAULT_CSV = "nonprofit budget to revenue migration.csv";

const yearKey = ({ organisationId, year }: FinancialIndicator) => `organisation ${organisationId}, year ${year}`;

const indicatorKey = (indicator: FinancialIndicator) =>
  `${yearKey(indicator)}, report ${indicator.financialReportId ?? "none"}`;

/**
 * TM-4279: Changes the collection from budget to revenue on the records in the CSV. Only the collection
 * changes; amount, year and report links are kept.
 *
 * New annual reports are pre-filled from the organisation level records, which are not in the CSV. So the
 * organisation level budget for the same year is changed too, keeping its own amount. The ones whose
 * amount differs from the CSV record are listed for review.
 *
 * A record is skipped and reported as an error if its organisation / report and year already has a
 * revenue record.
 *
 * Must run before the next annual financial reports are generated.
 *
 * CSV format: uuid, amount (the amount is not used)
 *
 * Usage (dry run by default):
 *   await oneOff.migrateNonProfitBudgetToRevenue()
 *   await oneOff.migrateNonProfitBudgetToRevenue({ dryRun: false })
 */
export const migrateNonProfitBudgetToRevenue = withoutSqlLogs(async (opts: Options = {}) => {
  const dryRun = opts.dryRun ?? true;
  const csvUuids: string[] = [];
  await parseCsv(opts.csvPath ?? DEFAULT_CSV, async row => {
    csvUuids.push(assertNotNull(columnValue(row, "uuid"), "uuid is required"));
  });
  const uuids = uniq(csvUuids);

  console.log(`migrateNonProfitBudgetToRevenue ${dryRun ? "[DRY RUN]" : "[EXECUTE]"}`);
  console.log(`  records in file: ${uuids.length}`);

  const attributes = ["id", "uuid", "organisationId", "financialReportId", "year", "collection", "amount"];
  const indicators = await FinancialIndicator.findAll({ where: { uuid: uuids }, attributes });
  const indicatorsByUuid = new Map(indicators.map(indicator => [indicator.uuid, indicator]));
  const related = await FinancialIndicator.findAll({
    where: {
      organisationId: uniq(indicators.map(({ organisationId }) => organisationId)),
      collection: ["budget", "revenue"]
    },
    attributes
  });
  const revenueKeys = new Set(related.filter(({ collection }) => collection === "revenue").map(indicatorKey));

  const toUpdate: number[] = [];
  const errors: string[] = [];
  let unchanged = 0;
  const addUpdate = (indicator: FinancialIndicator) => {
    const key = indicatorKey(indicator);
    if (revenueKeys.has(key)) {
      errors.push(`${indicator.uuid}: a revenue record already exists for ${key}`);
      return;
    }
    revenueKeys.add(key);
    toUpdate.push(indicator.id);
  };

  for (const uuid of uuids) {
    const indicator = indicatorsByUuid.get(uuid);
    if (indicator == null) {
      errors.push(`${uuid}: record not found`);
    } else if (indicator.collection === "revenue") {
      unchanged++;
    } else if (indicator.collection !== "budget") {
      errors.push(`${uuid}: unexpected collection ${indicator.collection}`);
    } else {
      addUpdate(indicator);
    }
  }
  const csvUpdated = toUpdate.length;

  const reportKeys = new Set(indicators.map(indicatorKey));
  const amountsByYear = groupBy(indicators, yearKey);
  const remaining: string[] = [];
  const differentAmounts: string[] = [];
  for (const budget of related) {
    if (budget.collection !== "budget" || indicatorsByUuid.has(budget.uuid)) continue;

    if (budget.financialReportId != null) {
      if (reportKeys.has(indicatorKey(budget))) remaining.push(`${budget.uuid}: ${indicatorKey(budget)}`);
      continue;
    }

    const csvAmounts = (amountsByYear[yearKey(budget)] ?? []).map(({ amount }) => amount);
    if (csvAmounts.length === 0) continue;
    addUpdate(budget);
    if (!csvAmounts.includes(budget.amount)) {
      differentAmounts.push(`${budget.uuid}: ${yearKey(budget)}, amount ${budget.amount}, report amount ${csvAmounts}`);
    }
  }
  const organisationUpdated = toUpdate.length - csvUpdated;

  if (!dryRun && toUpdate.length > 0) {
    await FinancialIndicator.update({ collection: "revenue" }, { where: { id: toUpdate } });
  }

  if (differentAmounts.length > 0) {
    console.log(`  Organisation records with a different amount:\n    ${differentAmounts.join("\n    ")}`);
  }
  if (remaining.length > 0) {
    console.log(`  Budget records for the same years that were not changed:\n    ${remaining.join("\n    ")}`);
  }
  console.log(
    `  updated=${csvUpdated} organisationUpdated=${organisationUpdated} unchanged=${unchanged} ` +
      `differentAmounts=${differentAmounts.length} remainingBudget=${remaining.length}`
  );
  if (errors.length > 0) {
    console.log(`  Errors:\n    ${errors.join("\n    ")}`);
    throw new Error(`migrateNonProfitBudgetToRevenue completed with ${errors.length} error(s)`);
  }

  return {
    updated: csvUpdated,
    organisationUpdated,
    unchanged,
    differentAmounts: differentAmounts.length,
    remaining: remaining.length
  };
});
