import { RunnableMigration } from "umzug";
import { DECIMAL, QueryInterface } from "sequelize";

export const removeFinancialIndicatorExchangeRate: RunnableMigration<QueryInterface> = {
  name: "202612241200-remove-financial-indicator-exchange-rate",

  async up({ context }) {
    // removeColumn() hits a Sequelize + MariaDB driver bug (Cannot delete property 'meta').
    await context.sequelize.query("ALTER TABLE `financial_indicators` DROP COLUMN IF EXISTS `exchange_rate`");
  },

  async down({ context }) {
    await context.addColumn("financial_indicators", "exchange_rate", { type: DECIMAL(15, 2), allowNull: true });
  }
};
