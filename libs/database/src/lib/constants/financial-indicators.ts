// Each financial overview form question owns the financial indicator collections in its group, and only
// reads / writes rows in those collections.
export const FINANCIAL_INDICATOR_GROUPS = {
  budget: ["budget"],
  "current-ratio": ["current-assets", "current-liabilities", "current-ratio"],
  documentation: ["description-documents"],
  "exchange-rate": ["exchange-rate"],
  profit: ["expenses", "profit", "revenue"],
  revenue: ["revenue"]
} as const;

export type FinancialIndicatorGroup = keyof typeof FINANCIAL_INDICATOR_GROUPS;

export const isFinancialIndicatorGroup = (group: string | null | undefined): group is FinancialIndicatorGroup =>
  group != null && Object.keys(FINANCIAL_INDICATOR_GROUPS).includes(group);
