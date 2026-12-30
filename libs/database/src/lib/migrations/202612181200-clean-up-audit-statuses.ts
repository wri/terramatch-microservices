import { RunnableMigration } from "umzug";
import { BIGINT, BOOLEAN, DATEONLY, QueryInterface, STRING } from "sequelize";

export const cleanUpAuditStatuses: RunnableMigration<QueryInterface> = {
  name: "202612181200-clean-up-audit-statuses",

  async up({ context }) {
    await context.addColumn("audit_statuses", "user_id", {
      type: BIGINT.UNSIGNED,
      allowNull: true,
      references: { model: "users", key: "id" },
      onDelete: "SET NULL"
    });
    await context.addColumn("audit_statuses", "old_status", { type: STRING, allowNull: true });
    await context.addColumn("audit_statuses", "new_status", { type: STRING, allowNull: true });
    // removeColumn() hits a Sequelize + MariaDB driver bug (Cannot delete property 'meta').
    await context.sequelize.query(
      "ALTER TABLE `audit_statuses` " +
        "DROP COLUMN IF EXISTS `is_submitted`, " +
        "DROP COLUMN IF EXISTS `request_removed`, " +
        "DROP COLUMN IF EXISTS `date_created`"
    );
  },

  async down({ context }) {
    await context.addColumn("audit_statuses", "is_submitted", { type: BOOLEAN, allowNull: true });
    await context.addColumn("audit_statuses", "request_removed", { type: BOOLEAN, allowNull: true });
    await context.addColumn("audit_statuses", "date_created", { type: DATEONLY, allowNull: true });
    await context.removeConstraint("audit_statuses", "audit_statuses_user_id_foreign_idx");
    await context.sequelize.query(
      "ALTER TABLE `audit_statuses` " +
        "DROP COLUMN IF EXISTS `user_id`, " +
        "DROP COLUMN IF EXISTS `old_status`, " +
        "DROP COLUMN IF EXISTS `new_status`"
    );
  }
};
