import { RunnableMigration } from "umzug";
import { QueryInterface, STRING } from "sequelize";

export const addRsTreeCountProjectPhase: RunnableMigration<QueryInterface> = {
  name: "202612141200-add-rs-tree-count-project-phase",

  async up({ context }) {
    await context.addColumn("rs_tree_count", "project_phase", { type: STRING, allowNull: true });
  },

  async down({ context }) {
    // removeColumn() hits a Sequelize + MariaDB driver bug (Cannot delete property 'meta').
    await context.sequelize.query("ALTER TABLE `rs_tree_count` DROP COLUMN IF EXISTS `project_phase`");
  }
};
