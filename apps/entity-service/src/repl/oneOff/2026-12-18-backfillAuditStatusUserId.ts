import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { AuditStatus } from "@terramatch-microservices/database/entities";
import { InternalServerErrorException } from "@nestjs/common";
import { QueryTypes } from "sequelize";

const MISSING_USER_ID = "a.user_id IS NULL AND a.created_by IS NOT NULL AND a.created_by != ''";
const USER_JOIN = "JOIN users u ON u.email_address = a.created_by";

/**
 * Fills audit_statuses.user_id from the user whose email address is stored in created_by (TM-4388).
 *
 * Soft-deleted audits and users are included. Rows whose created_by no longer matches any user are left
 * with a NULL user_id and reported as `unmatched`.
 *
 * Run in entity-service REPL:
 *   await oneOff.backfillAuditStatusUserId()
 *   await oneOff.backfillAuditStatusUserId({ dryRun: false })
 *
 * Safe to re-run.
 */
export const backfillAuditStatusUserId = withoutSqlLogs(async (options?: { dryRun?: boolean }) => {
  const dryRun = options?.dryRun !== false;
  const sequelize = AuditStatus.sequelize;
  if (sequelize == null) throw new InternalServerErrorException("Missing DB connection");

  const count = async (from: string) => {
    const [{ total }] = await sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM audit_statuses a ${from} WHERE ${MISSING_USER_ID}`,
      { type: QueryTypes.SELECT }
    );
    return Number(total);
  };

  const missing = await count("");
  const matched = await count(USER_JOIN);

  if (!dryRun) {
    await sequelize.query(`UPDATE audit_statuses a ${USER_JOIN} SET a.user_id = u.id WHERE ${MISSING_USER_ID}`, {
      type: QueryTypes.UPDATE
    });
  }

  return { dryRun, matched, unmatched: missing - matched };
});
