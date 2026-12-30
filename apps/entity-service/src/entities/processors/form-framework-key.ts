import { FinancialReport, Form, SrpReport } from "@terramatch-microservices/database/entities";

// Only these two form scopes can resolve a form without the entity's framework key.
export const formFrameworkKey = async (report: FinancialReport | SrpReport) => {
  if (report instanceof FinancialReport && report.organisation?.type == null) return null;

  const forms = await Form.for(report).findAll({ attributes: ["frameworkKey"] });
  const key = forms[0]?.frameworkKey;
  return key != null && forms.every(form => form.frameworkKey === key) ? key : null;
};
