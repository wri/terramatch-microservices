import { assert, assertNotNull, assertNumber } from "@terramatch-microservices/common/util/repl/assertions";
import { columnValue, parseCsv } from "@terramatch-microservices/common/util/repl/csv";
import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { FinancialIndicator } from "@terramatch-microservices/database/entities";

type Options = {
  /** Default true. When true, only report what would be changed. */
  dryRun?: boolean;
  /** In local dev: filesystem path. In AWS REPL: key in the wri-tm-repl S3 bucket. */
  clearCsvPath?: string;
  /** In local dev: filesystem path. In AWS REPL: key in the wri-tm-repl S3 bucket. */
  fillCsvPath?: string;
};

const DEFAULT_CLEAR_CSV = "exchange_rate_clear_uuids.csv";
const DEFAULT_FILL_CSV = "exchange_rate_fill_uuids.csv";

const loadRates = async (clearCsvPath: string, fillCsvPath: string) => {
  const rates = new Map<string, number | null>();
  const addRate = (uuid: string, rate: number | null) => {
    assert(!rates.has(uuid), `${uuid} is listed more than once`);
    rates.set(uuid, rate);
  };

  await parseCsv(clearCsvPath, async row => {
    addRate(assertNotNull(columnValue(row, "uuid"), "uuid is required"), null);
  });
  const clearCount = rates.size;

  await parseCsv(fillCsvPath, async row => {
    const uuid = assertNotNull(columnValue(row, "uuid"), "uuid is required");
    const rate = assertNumber(columnValue(row, "exchangeRate"), `Invalid exchangeRate for ${uuid}`);
    assert(rate > 0, `Invalid exchangeRate for ${uuid}: ${rate}`);
    addRate(uuid, rate);
  });

  return { rates, clearCount, fillCount: rates.size - clearCount };
};

/**
 * TM-4330: Clears the exchange rate on the records in the clear file, and sets it to the given value on
 * the records in the fill file. Both files are validated in full before anything is written.
 *
 * Must run before migrateExchangeRates (TM-4369), which copies these values to the exchange-rate collection.
 *
 * CSV formats:
 *   exchange_rate_clear_uuids.csv: uuid
 *   exchange_rate_fill_uuids.csv: uuid, exchangeRate
 *
 * Usage (dry run by default):
 *   await oneOff.cleanupFinancialExchangeRates()
 *   await oneOff.cleanupFinancialExchangeRates({ dryRun: false })
 */
export const cleanupFinancialExchangeRates = withoutSqlLogs(async (opts: Options = {}) => {
  const dryRun = opts.dryRun ?? true;
  const { rates, clearCount, fillCount } = await loadRates(
    opts.clearCsvPath ?? DEFAULT_CLEAR_CSV,
    opts.fillCsvPath ?? DEFAULT_FILL_CSV
  );

  console.log(`cleanupFinancialExchangeRates ${dryRun ? "[DRY RUN]" : "[EXECUTE]"}`);
  console.log(`  records to clear: ${clearCount}, records to fill: ${fillCount}`);

  const indicators = await FinancialIndicator.findAll({
    where: { uuid: [...rates.keys()] },
    attributes: ["id", "uuid", "collection", "exchangeRate"]
  });
  const indicatorsByUuid = new Map(indicators.map(indicator => [indicator.uuid, indicator]));

  const counts = { cleared: 0, filled: 0, unchanged: 0 };
  const errors: string[] = [];
  for (const [uuid, rate] of rates) {
    const indicator = indicatorsByUuid.get(uuid);
    if (indicator == null) {
      errors.push(`${uuid}: record not found`);
      continue;
    }
    if (indicator.collection !== "description-documents") {
      errors.push(`${uuid}: unexpected collection ${indicator.collection}`);
      continue;
    }

    const current = indicator.exchangeRate == null ? null : Number(indicator.exchangeRate);
    // The column stores two decimals.
    const next = rate == null ? null : Number(rate.toFixed(2));
    if (current === next) {
      counts.unchanged++;
      continue;
    }

    console.log(`  ${uuid}: ${current} -> ${next}`);
    if (!dryRun) await indicator.update({ exchangeRate: next });
    if (next == null) counts.cleared++;
    else counts.filled++;
  }

  console.log(`  cleared=${counts.cleared} filled=${counts.filled} unchanged=${counts.unchanged}`);
  if (errors.length > 0) {
    console.log(`  Errors:\n    ${errors.join("\n    ")}`);
    throw new Error(`cleanupFinancialExchangeRates completed with ${errors.length} error(s)`);
  }

  return counts;
});
