import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { AuditStatus } from "@terramatch-microservices/database/entities";
import { InternalServerErrorException } from "@nestjs/common";
import { QueryTypes } from "sequelize";

type Rule = {
  name: string;
  set: string;
  where: string;
};

const RESTORATION_IN_PROGRESS = "status = 'restoration-in-progress'";
const BLANK_TYPE = "(type IS NULL OR type = '')";

/**
 * Order matters: the restoration-in-progress rules match on a blank type, so they run before the blank
 * type is replaced with "status".
 */
const RULES: Rule[] = [
  {
    name: "restoration-in-progress / change-request / Request More Information -> information-required",
    set: "status = 'information-required'",
    where: `${RESTORATION_IN_PROGRESS} AND type = 'change-request' AND comment LIKE 'Request More Information%'`
  },
  {
    name: "restoration-in-progress / change-request / Pending Approval -> pending-approval",
    set: "status = 'pending-approval'",
    where: `${RESTORATION_IN_PROGRESS} AND type = 'change-request' AND comment LIKE 'Pending Approval%'`
  },
  {
    name: "restoration-in-progress / change-request-updated / Request More Information -> information-required",
    set: "status = 'information-required'",
    where: `${RESTORATION_IN_PROGRESS} AND type = 'change-request-updated' AND comment LIKE 'Request More Information%'`
  },
  {
    name: "restoration-in-progress / change-request-updated / Restoration In Progress -> approved",
    set: "status = 'approved'",
    where: `${RESTORATION_IN_PROGRESS} AND type = 'change-request-updated' AND comment LIKE 'Restoration In Progress%'`
  },
  {
    name: "restoration-in-progress / blank / Pending Approval -> pending-approval",
    set: "status = 'pending-approval'",
    where: `${RESTORATION_IN_PROGRESS} AND ${BLANK_TYPE} AND comment LIKE 'Pending Approval%'`
  },
  {
    name: "restoration-in-progress / blank / Restoration In Progress -> approved",
    set: "status = 'approved'",
    where: `${RESTORATION_IN_PROGRESS} AND ${BLANK_TYPE} AND comment LIKE 'Restoration In Progress%'`
  },
  {
    name: "restoration-in-progress / blank / Updated -> draft",
    set: "status = 'draft'",
    where: `${RESTORATION_IN_PROGRESS} AND ${BLANK_TYPE} AND comment LIKE 'Updated%'`
  },
  {
    name: "restoration-in-progress / comment -> approved",
    set: "status = 'approved'",
    where: `${RESTORATION_IN_PROGRESS} AND type = 'comment'`
  },
  {
    name: "NULL status / NULL type / Approved -> approved / status",
    set: "status = 'approved', type = 'status'",
    where: "status IS NULL AND type IS NULL AND comment LIKE 'Approved%'"
  },
  {
    name: "approved / NULL type -> type status",
    set: "type = 'status'",
    where: "status = 'approved' AND type IS NULL"
  },
  {
    name: "NULL status / change-request -> information-required",
    set: "status = 'information-required'",
    where: "status IS NULL AND type = 'change-request'"
  },
  {
    name: "empty type -> status",
    set: "type = 'status'",
    where: "type = ''"
  }
];

const UNRESOLVED = {
  restorationInProgress: RESTORATION_IN_PROGRESS,
  nullStatus: "status IS NULL",
  blankType: BLANK_TYPE
};

/**
 * Migrates NULL and empty status / type values in audit_statuses, and the remaining
 * restoration-in-progress statuses (TM-4405).
 *
 * Rows with a NULL status, NULL type and NULL comment are left untouched until product decides what
 * they should become; their ids are listed in `unresolvedNullRows`.
 *
 * Soft-deleted rows are included, so the columns can later be made required.
 *
 * Run in entity-service REPL:
 *   await oneOff.migrateAuditStatusStatusAndType()
 *   await oneOff.migrateAuditStatusStatusAndType({ dryRun: false })
 *
 * Safe to re-run.
 */
export const migrateAuditStatusStatusAndType = withoutSqlLogs(async (options?: { dryRun?: boolean }) => {
  const dryRun = options?.dryRun !== false;
  const sequelize = AuditStatus.sequelize;
  if (sequelize == null) throw new InternalServerErrorException("Missing DB connection");

  const count = async (where: string) => {
    const [{ total }] = await sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM audit_statuses WHERE ${where}`,
      { type: QueryTypes.SELECT }
    );
    return Number(total);
  };

  const rules: Record<string, number> = {};
  await sequelize.transaction(async transaction => {
    for (const { name, set, where } of RULES) {
      if (dryRun) {
        rules[name] = await count(where);
      } else {
        const [, affectedRows] = await sequelize.query(`UPDATE audit_statuses SET ${set} WHERE ${where}`, {
          type: QueryTypes.UPDATE,
          transaction
        });
        rules[name] = affectedRows;
      }
    }
  });

  const unresolved: Record<string, number> = {};
  for (const [name, where] of Object.entries(UNRESOLVED)) {
    unresolved[name] = await count(where);
  }

  const unresolvedNullRows = (
    await sequelize.query<{ id: number }>(
      "SELECT id FROM audit_statuses WHERE status IS NULL AND type IS NULL AND comment IS NULL ORDER BY id",
      { type: QueryTypes.SELECT }
    )
  ).map(({ id }) => id);

  return { dryRun, rules, unresolved, unresolvedNullRows };
});
