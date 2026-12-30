import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { AuditStatus, FormSubmission, Project, SitePolygon } from "@terramatch-microservices/database/entities";
import { APPROVED } from "@terramatch-microservices/database/constants/status";
import { InternalServerErrorException } from "@nestjs/common";
import { groupBy } from "lodash";
import { QueryTypes } from "sequelize";

type AuditCreator = {
  auditId: number;
  userId: number;
  emailAddress: string;
  firstName: string | null;
  lastName: string | null;
};

const CREATION_BUFFER_SECONDS = 2;
const APPROVAL_WINDOW_MINUTES = 5;

const CREATOR_COLUMNS = `a.id AS auditId, u.id AS userId, u.email_address AS emailAddress,
  u.first_name AS firstName, u.last_name AS lastName`;

// Only the audit written when the record was created can be attributed to the record's creator.
const missingCreator = (table: string) => `
  FROM audit_statuses a
  JOIN ${table} m ON m.id = a.auditable_id
    AND ABS(TIMESTAMPDIFF(SECOND, m.created_at, a.created_at)) <= ${CREATION_BUFFER_SECONDS}`;

const MISSING_CREATOR_WHERE = `
  WHERE a.auditable_type = :auditableType AND a.deleted_at IS NULL AND a.user_id IS NULL AND a.created_by IS NULL`;

const POLYGON_CREATOR_JOIN = "JOIN users u ON u.id = m.created_by";

// form_submissions doesn't store who approved it, so the admin comes from the submission's own approval audit.
const PROJECT_CREATOR_JOIN = `
  JOIN audit_statuses approval ON approval.id = (
    SELECT MAX(fa.id)
    FROM audit_statuses fa
    JOIN form_submissions fs ON fs.id = fa.auditable_id
    WHERE fa.auditable_type = :submissionType
      AND fa.status = :approved
      AND fs.application_id = m.application_id
      AND fa.created_at BETWEEN a.created_at - INTERVAL ${APPROVAL_WINDOW_MINUTES} MINUTE AND a.created_at
  )
  JOIN users u ON u.email_address = approval.created_by`;

const SOURCES = [
  {
    name: "projects",
    table: "v2_projects",
    auditableType: Project.LARAVEL_TYPE,
    creatorJoin: PROJECT_CREATOR_JOIN
  },
  {
    name: "sitePolygons",
    table: "site_polygon",
    auditableType: SitePolygon.LARAVEL_TYPE,
    creatorJoin: POLYGON_CREATOR_JOIN
  }
];

/**
 * Fills the user of the audit_statuses rows that were written without one when a record was created in a
 * background job (TM-4405):
 * - projects created from an application: the admin who approved the application
 * - polygon versions: site_polygon.created_by
 *
 * Rows whose user can't be determined are left untouched and reported as `unresolved`. updated_at is preserved.
 *
 * Run in entity-service REPL:
 *   await oneOff.backfillAuditStatusCreators()
 *   await oneOff.backfillAuditStatusCreators({ dryRun: false })
 *
 * Safe to re-run.
 */
export const backfillAuditStatusCreators = withoutSqlLogs(async (options?: { dryRun?: boolean }) => {
  const dryRun = options?.dryRun !== false;
  const sequelize = AuditStatus.sequelize;
  if (sequelize == null) throw new InternalServerErrorException("Missing DB connection");

  const summary: Record<string, { resolved: number; unresolved: number }> = {};
  for (const { name, table, auditableType, creatorJoin } of SOURCES) {
    const replacements = { auditableType, submissionType: FormSubmission.LARAVEL_TYPE, approved: APPROVED };
    const [{ total }] = await sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total ${missingCreator(table)} ${MISSING_CREATOR_WHERE}`,
      { replacements, type: QueryTypes.SELECT }
    );
    const creators = await sequelize.query<AuditCreator>(
      `SELECT ${CREATOR_COLUMNS} ${missingCreator(table)} ${creatorJoin} ${MISSING_CREATOR_WHERE}`,
      { replacements, type: QueryTypes.SELECT }
    );

    if (!dryRun) {
      for (const audits of Object.values(groupBy(creators, "userId"))) {
        const [{ userId, emailAddress, firstName, lastName }] = audits;
        await AuditStatus.update(
          { userId, createdBy: emailAddress, firstName, lastName },
          { where: { id: audits.map(({ auditId }) => auditId) }, silent: true }
        );
      }
    }

    summary[name] = { resolved: creators.length, unresolved: Number(total) - creators.length };
  }

  return { dryRun, summary };
});
