import { batchFindAll } from "@terramatch-microservices/common/util/batch-find-all";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { FinancialIndicator } from "@terramatch-microservices/database/entities";
import { uniq } from "lodash";
import ProgressBar from "progress";
import { CreationAttributes, Op } from "sequelize";

type Options = {
  /** Default true. When true, only report what would be migrated. */
  dryRun?: boolean;
};

const indicatorKey = ({ organisationId, financialReportId, year }: FinancialIndicator) =>
  `organisation ${organisationId}, report ${financialReportId}, year ${year}`;

/**
 * TM-4369: Copies financial_indicators.exchange_rate from the description-documents records into the
 * amount of an exchange-rate collection record for the same organisation / financial report and year.
 * The exchange_rate column is left as is; it is removed in TM-4370.
 *
 * An exchange-rate record that has no amount yet is filled in. One that has a different amount is kept
 * and reported. Safe to run more than once.
 *
 * Must run after cleanupFinancialExchangeRates (TM-4330), so the corrected rates are the ones copied.
 *
 * Usage (dry run by default):
 *   await oneOff.migrateExchangeRates()
 *   await oneOff.migrateExchangeRates({ dryRun: false })
 */
export const migrateExchangeRates = withoutSqlLogs(async (opts: Options = {}) => {
  const dryRun = opts.dryRun ?? true;
  const builder = new PaginatedQueryBuilder(FinancialIndicator, 100)
    .attributes(["id", "organisationId", "financialReportId", "year", "exchangeRate"])
    .where({ collection: "description-documents", exchangeRate: { [Op.ne]: null } });
  const total = await builder.paginationTotal();
  const bar = new ProgressBar(`Processing ${total} exchange rates [:bar] :percent :etas`, { width: 40, total });

  const counts = { created: 0, filled: 0, unchanged: 0 };
  const warnings: string[] = [];
  const migratedRates = new Map<string, number>();
  for await (const page of batchFindAll(builder)) {
    const existing = await FinancialIndicator.findAll({
      where: { collection: "exchange-rate", organisationId: uniq(page.map(({ organisationId }) => organisationId)) },
      attributes: ["id", "organisationId", "financialReportId", "year", "amount"]
    });
    const existingByKey = new Map(existing.map(indicator => [indicatorKey(indicator), indicator]));
    const toCreate: CreationAttributes<FinancialIndicator>[] = [];

    for (const source of page) {
      bar.tick();
      const key = indicatorKey(source);
      const rate = Number(source.exchangeRate);
      const target = existingByKey.get(key);
      const currentRate = migratedRates.get(key) ?? (target?.amount == null ? null : Number(target.amount));
      if (currentRate != null) {
        if (currentRate === rate) counts.unchanged++;
        else warnings.push(`${key}: kept ${currentRate}, ignored ${rate} from record ${source.id}`);
        continue;
      }

      migratedRates.set(key, rate);
      if (target != null) {
        if (!dryRun) await target.update({ amount: rate });
        counts.filled++;
      } else {
        const { organisationId, financialReportId, year } = source;
        toCreate.push({ organisationId, financialReportId, year, collection: "exchange-rate", amount: rate });
        counts.created++;
      }
    }

    if (!dryRun && toCreate.length > 0) await FinancialIndicator.bulkCreate(toCreate);
  }

  if (warnings.length > 0) console.log(`Warnings:\n  ${warnings.join("\n  ")}`);
  console.log(`migrateExchangeRates ${dryRun ? "[DRY RUN]" : "[EXECUTE]"}`);
  console.log(
    `  total=${total} created=${counts.created} filled=${counts.filled} unchanged=${counts.unchanged} ` +
      `conflicts=${warnings.length}`
  );

  return counts;
});
