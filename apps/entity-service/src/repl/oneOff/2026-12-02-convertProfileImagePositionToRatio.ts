import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { batchFindAll } from "@terramatch-microservices/common/util/batch-find-all";
import { TMLogger } from "@terramatch-microservices/common/util/tm-logger";
import { Media } from "@terramatch-microservices/database/entities";
import { literal, Op, QueryTypes } from "sequelize";
import { isNumber, isPlainObject } from "lodash";

const logger = new TMLogger("convertProfileImagePositionToRatio");

const PAGE_SIZE = 500;

// Width in px of the legacy crop box (18.75rem at a 16px root font size). Must match the FE
// fallback for positions without a unit so the crop renders identically before and after.
const LEGACY_CROP_BOX_PX = 300;

const POSITION_PATH = "$.profile_image_position";
const RAW_POSITION = "rawPosition";

// With the max zoom of 2, a ratio position is always within [-(2 - 1) / 2, (2 - 1) / 2].
const MAX_RATIO_OFFSET = 0.5;

type Counts = {
  scanned: number;
  nullPosition: number;
  empty: number;
  alreadyRatio: number;
  malformed: number;
  converted: number;
  // Legacy positions that land outside the max-zoom (2x) range once divided by 300. A high count
  // suggests they were saved on a larger crop box (18.75rem at a 18 / 22 / 26px root font size).
  outOfRange: number;
  legacyX: { min: number; max: number };
  legacyY: { min: number; max: number };
};

type Classification = "nullPosition" | "empty" | "alreadyRatio" | "malformed" | "convertible";

export const classifyProfileImagePosition = (position: unknown): Classification => {
  if (position == null) return "nullPosition";
  if (!isPlainObject(position)) return "malformed";

  const { x, y, unit, ...rest } = position as Record<string, unknown>;
  if (x === undefined && y === undefined && unit === undefined && Object.keys(rest).length === 0) return "empty";

  const validCoordinates = isNumber(x) && Number.isFinite(x) && isNumber(y) && Number.isFinite(y);
  if (!validCoordinates) return "malformed";
  if (unit === "ratio") return "alreadyRatio";
  return unit === undefined ? "convertible" : "malformed";
};

const parsePosition = (media: Media) => {
  const raw = media.get(RAW_POSITION) as unknown;
  return typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
};

/**
 * Converts media.custom_properties.profile_image_position from legacy px offsets ({ x, y }, measured
 * on a 300px crop box) to the resolution-independent ratio format ({ x, y, unit: "ratio" }).
 *
 * Null, empty ({}), already-ratio and malformed positions are left untouched; malformed ones are
 * logged. Idempotent: converted rows gain `unit`, and the UPDATE only touches rows without one.
 *
 * In the REPL:
 *   > await oneOff.convertProfileImagePositionToRatio()        // dry run, logs counts only
 *   > await oneOff.convertProfileImagePositionToRatio(false)   // writes
 */
export const convertProfileImagePositionToRatio = withoutSqlLogs(async (dryRun = true) => {
  const counts: Counts = {
    scanned: 0,
    nullPosition: 0,
    empty: 0,
    alreadyRatio: 0,
    malformed: 0,
    converted: 0,
    outOfRange: 0,
    legacyX: { min: Infinity, max: -Infinity },
    legacyY: { min: Infinity, max: -Infinity }
  };

  // The filter must not depend on the converted state, or offset pagination would skip rows as
  // they get updated.
  const builder = new PaginatedQueryBuilder(Media, PAGE_SIZE)
    .attributes(["id", [literal(`JSON_EXTRACT(custom_properties, '${POSITION_PATH}')`), RAW_POSITION]])
    .where({ [Op.and]: [literal(`JSON_EXTRACT(custom_properties, '${POSITION_PATH}') IS NOT NULL`)] });

  logger.log(`${dryRun ? "[DRY RUN] " : ""}Scanning ${await builder.paginationTotal()} media rows`);

  for await (const page of batchFindAll(builder)) {
    const convertibleIds: number[] = [];
    for (const media of page) {
      counts.scanned++;
      const position = parsePosition(media);
      const classification = classifyProfileImagePosition(position);
      if (classification === "convertible") {
        convertibleIds.push(media.id);
        const { x, y } = position as { x: number; y: number };
        counts.legacyX = { min: Math.min(counts.legacyX.min, x), max: Math.max(counts.legacyX.max, x) };
        counts.legacyY = { min: Math.min(counts.legacyY.min, y), max: Math.max(counts.legacyY.max, y) };
        if (Math.max(Math.abs(x), Math.abs(y)) / LEGACY_CROP_BOX_PX > MAX_RATIO_OFFSET) counts.outOfRange++;
      } else {
        counts[classification]++;
        if (classification === "malformed") {
          logger.warn(`Skipping malformed profile_image_position on media ${media.id}: ${JSON.stringify(position)}`);
        }
      }
    }

    if (convertibleIds.length === 0) continue;
    if (dryRun) {
      counts.converted += convertibleIds.length;
      continue;
    }

    // One statement per page. The WHERE clause re-checks the legacy shape so a concurrent write or
    // a second run can't convert a value twice.
    const [, affectedRows] = await Media.sql.query(
      `UPDATE media
         SET custom_properties = JSON_SET(
           custom_properties,
           '${POSITION_PATH}',
           JSON_OBJECT(
             'x', JSON_VALUE(custom_properties, '${POSITION_PATH}.x') / :boxSize,
             'y', JSON_VALUE(custom_properties, '${POSITION_PATH}.y') / :boxSize,
             'unit', 'ratio'
           )
         )
       WHERE id IN (:ids)
         AND JSON_EXTRACT(custom_properties, '${POSITION_PATH}.unit') IS NULL
         AND JSON_TYPE(JSON_EXTRACT(custom_properties, '${POSITION_PATH}.x')) IN ('INTEGER', 'DOUBLE')
         AND JSON_TYPE(JSON_EXTRACT(custom_properties, '${POSITION_PATH}.y')) IN ('INTEGER', 'DOUBLE')`,
      { replacements: { ids: convertibleIds, boxSize: LEGACY_CROP_BOX_PX }, type: QueryTypes.UPDATE }
    );
    counts.converted += affectedRows;
  }

  logger.log(`${dryRun ? "[DRY RUN] " : ""}profile_image_position conversion: ${JSON.stringify(counts)}`);
  return counts;
});
