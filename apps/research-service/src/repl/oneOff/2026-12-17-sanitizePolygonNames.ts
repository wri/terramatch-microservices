import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { SitePolygon } from "@terramatch-microservices/database/entities";
import { sanitizePolygonName } from "@terramatch-microservices/database/util/polygon-name";
import { QueryTypes } from "sequelize";

type PolygonNameRow = { id: number; polyName: string };

// Matches on the hex of the stored UTF-8 bytes, so the column collation can't change what matches. A name made only of
// printable ASCII, without a leading, trailing or double space, is already clean. This selects every other name: a
// control byte (00–1F, 7F), a non-ASCII byte (80–FF), a double space, or a leading or trailing space.
const CANDIDATE_HEX_PATTERN = "^(..)*([01].|7F|[89A-F].|2020)|^20|^(..)*20$";

export const sanitizePolygonNames = withoutSqlLogs(async (options?: { dryRun?: boolean; batchSize?: number }) => {
  const dryRun = options?.dryRun !== false;
  const batchSize = options?.batchSize ?? 500;
  let sanitizedCount = 0;

  let afterId = 0;
  while (true) {
    const rows = await SitePolygon.sql.query<PolygonNameRow>(
      `
        SELECT id, poly_name AS polyName
        FROM site_polygon
        WHERE id > :afterId
          AND (poly_name = '' OR HEX(poly_name) REGEXP :pattern)
        ORDER BY id
        LIMIT :batchSize
      `,
      { replacements: { afterId, batchSize, pattern: CANDIDATE_HEX_PATTERN }, type: QueryTypes.SELECT }
    );
    if (rows.length === 0) break;

    afterId = rows[rows.length - 1].id;
    for (const { id, polyName } of rows) {
      const sanitizedName = sanitizePolygonName(polyName);
      if (sanitizedName === polyName) continue;

      sanitizedCount++;
      if (!dryRun) {
        await SitePolygon.update({ polyName: sanitizedName }, { where: { id }, paranoid: false, silent: true });
      }
    }
    console.log(`${dryRun ? "Found" : "Sanitized"} ${sanitizedCount} polygon names so far`);
  }

  const summary = { dryRun, sanitizedCount };
  console.table(summary);
  return summary;
});
