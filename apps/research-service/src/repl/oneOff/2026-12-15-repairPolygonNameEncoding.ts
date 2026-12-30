import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { SitePolygon } from "@terramatch-microservices/database/entities";
import { QueryTypes } from "sequelize";
import { repairMojibake } from "./repair-mojibake.util";

type PolygonNameRow = { id: number; polyName: string };

// Matches on the hex of the stored UTF-8 bytes, so the column collation can't change what matches. Every corrupted
// sequence starts with one of À…ï (C3 80–C3 AF), and EFBFBD is "�".
const CANDIDATE_HEX_PATTERN = "^(..)*(C3[89A]|EFBFBD)";
const REPLACEMENT_CHARACTER = "\uFFFD";

/**
 *
 * Run in research-service REPL:
 *   await oneOff.repairPolygonNameEncoding()
 *   await oneOff.repairPolygonNameEncoding({ dryRun: false })
 *
 * Safe to re-run.
 */
export const repairPolygonNameEncoding = withoutSqlLogs(async (options?: { dryRun?: boolean; batchSize?: number }) => {
  const dryRun = options?.dryRun !== false;
  const batchSize = options?.batchSize ?? 500;
  let repairedCount = 0;
  let needsRetypingCount = 0;

  let afterId = 0;
  while (true) {
    const rows = await SitePolygon.sql.query<PolygonNameRow>(
      `
        SELECT id, poly_name AS polyName
        FROM site_polygon
        WHERE id > :afterId
          AND HEX(poly_name) REGEXP :pattern
        ORDER BY id
        LIMIT :batchSize
      `,
      { replacements: { afterId, batchSize, pattern: CANDIDATE_HEX_PATTERN }, type: QueryTypes.SELECT }
    );
    if (rows.length === 0) break;

    afterId = rows[rows.length - 1].id;
    for (const { id, polyName } of rows) {
      const repairedName = repairMojibake(polyName);
      if (repairedName != null) {
        repairedCount++;
        if (!dryRun) {
          await SitePolygon.update({ polyName: repairedName }, { where: { id }, paranoid: false, silent: true });
        }
      }

      if ((repairedName ?? polyName).includes(REPLACEMENT_CHARACTER)) needsRetypingCount++;
    }
    console.log(`${dryRun ? "Found" : "Repaired"} ${repairedCount} polygon names so far`);
  }

  const summary = { dryRun, repairedCount, needsRetypingCount };
  console.table(summary);
  return summary;
});
