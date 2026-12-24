import { LinkedFieldConfiguration } from "@terramatch-microservices/database/constants/linked-fields";
import { FinancialReport } from "@terramatch-microservices/database/entities";

// Note: All field / fileCollection / relation keys _must_ be unique across all LinkedFieldConfigurations.
export const FinancialReportConfiguration: LinkedFieldConfiguration<FinancialReport> = {
  label: "Financial Report",
  fields: {
    "fin-rep-currency": {
      property: "currency",
      label: "Local Currency",
      inputType: "select",
      multiChoice: false,
      optionListKey: "currencies"
    },
    "fin-rep-fin-start-month": {
      property: "finStartMonth",
      label: "Financial Start Month",
      inputType: "select",
      multiChoice: false,
      optionListKey: "months"
    }
  },
  fileCollections: {},
  relations: {
    "fin-rep-financial-indicators-financial-collection": {
      label: "Financial collection",
      exportHeading: "financialIndicators",
      resource: "financialIndicators",
      inputType: "financialIndicators"
    },
    "fin-rep-financial-indicators-profit-analysis": {
      label: "Profit Analysis",
      exportHeading: "financialProfitAnalysis",
      resource: "financialIndicators",
      inputType: "financialIndicators",
      collection: "profit"
    },
    "fin-rep-financial-indicators-budget-analysis": {
      label: "Budget Analysis",
      exportHeading: "financialBudgetAnalysis",
      resource: "financialIndicators",
      inputType: "financialIndicators",
      collection: "budget"
    },
    "fin-rep-financial-indicators-current-ratio": {
      label: "Current Ratio",
      exportHeading: "financialCurrentRatio",
      resource: "financialIndicators",
      inputType: "financialIndicators",
      collection: "current-ratio"
    },
    "fin-rep-financial-indicators-revenue": {
      label: "Revenue",
      exportHeading: "financialRevenue",
      resource: "financialIndicators",
      inputType: "financialIndicators",
      collection: "revenue"
    },
    "fin-rep-financial-indicators-exchange-rate": {
      label: "Exchange Rate",
      exportHeading: "financialExchangeRate",
      resource: "financialIndicators",
      inputType: "financialIndicators",
      collection: "exchange-rate"
    },
    "fin-rep-financial-indicators-documentation": {
      label: "Financial Documentation",
      exportHeading: "financialDocumentation",
      resource: "financialIndicators",
      inputType: "financialIndicators",
      collection: "documentation"
    },
    "fin-rep-funding-types": {
      label: "Funding Type",
      exportHeading: "fundingTypes",
      resource: "fundingTypes",
      inputType: "fundingType"
    }
  }
};
