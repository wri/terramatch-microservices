import { getLinkedFieldConfig } from "@terramatch-microservices/common/linkedFields";
import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import {
  FINANCIAL_INDICATOR_GROUPS,
  FinancialIndicatorGroup,
  isFinancialIndicatorGroup
} from "@terramatch-microservices/database/constants";
import { APPROVED } from "@terramatch-microservices/database/constants/status";
import {
  FinancialReport,
  Form,
  FormQuestion,
  FormSubmission,
  UpdateRequest
} from "@terramatch-microservices/database/entities";
import { Dictionary, uniq } from "lodash";
import { Op, Transaction } from "sequelize";

type Options = {
  /** Default true. When true, only report what would be changed. */
  dryRun?: boolean;
};

type QuestionPlan = {
  group: FinancialIndicatorGroup;
  /** Set when the form already has a question for this group, which is kept as it is. */
  existing?: FormQuestion;
};

type IndicatorAnswer = Dictionary<unknown> & { collection?: string; exchangeRate?: number | null };

const FINANCIAL_REPORT = "financial-report";

const KEY_PREFIXES = ["org-financial-indicators", "fin-rep-financial-indicators"];
const LEGACY_KEYS = KEY_PREFIXES.map(prefix => `${prefix}-financial-collection`);

const KEY_SUFFIXES: Record<FinancialIndicatorGroup, string> = {
  budget: "budget-analysis",
  "current-ratio": "current-ratio",
  documentation: "documentation",
  "exchange-rate": "exchange-rate",
  profit: "profit-analysis",
  revenue: "revenue"
};

// The order the single question shows its tables in.
const GROUP_ORDER: FinancialIndicatorGroup[] = [
  "profit",
  "budget",
  "revenue",
  "current-ratio",
  "exchange-rate",
  "documentation"
];

// The help texts the website shows for each table of the single question, kept as is so that their
// existing translations still apply.
const BUDGET_DESCRIPTION =
  "The budget represents the total amount of money allocated for the organization's operations and " +
  "activities during the financial period. It includes all planned expenses for program services, " +
  "administrative costs, and other operational needs.";
const DESCRIPTIONS = {
  profit:
    "Revenue is defined as the total amount of money your organization earns or receives during the " +
    "financial period, before expenses are deducted. This may include sales income, service fees, " +
    "grants, contracts, donations, or other sources of income.<br><br>Expenses are defined as the total " +
    "costs your organization incurs during the financial period to operate and carry out its activities, " +
    "including staff costs, operational costs, program costs, and taxes (if applicable).<br><br>Profit " +
    "is defined as revenue minus expenses for the financial period.<br><br>Please ensure the numbers you " +
    "input in this section match the audited financial statements uploaded below.",
  budget: BUDGET_DESCRIPTION,
  budgetFundoFlora:
    BUDGET_DESCRIPTION +
    "<br><br>Note that the budget denotes the amount of money managed by your organisation in the given " +
    "year in Reais.",
  revenue:
    "Revenue is defined as the total amount of money your organization earns or receives during the " +
    "financial period, before expenses are deducted. This may include sales income, service fees, " +
    "grants, contracts, donations, or other sources of income.<br><br>Please ensure the numbers you " +
    "input in this section match the audited financial statements uploaded below.",
  currentRatio:
    "Current assets are defined as: Cash, accounts receivable, inventory, and other assets that are " +
    "expected to be converted to cash within one year.Current liabilities are defined as: Accounts " +
    "payable, short-term debt, and other obligations due within one year.Current ratio is defined as: " +
    "Current assets divided by current liabilities. A ratio above 1.0 indicates the company can pay its " +
    "short-term obligations.",
  documentation:
    "Please provide audited financial statements for each year's financial data and add any relevant " +
    "notes or context about your financial position. If you do not have audited financial records at the " +
    "time of reporting, you may use unaudited management accounts. However, in the next reporting cycle, " +
    "you will be required to submit your audited statements.",
  documentationNonProfit:
    "Please provide audited financial statements for each year’s financial data and add any relevant " +
    "notes or context about your financial position, especially if there are discrepancies between " +
    "years. We prefer financial statements in a spreadsheet format (.csv, .xls, etc.) or .PDF files. Do " +
    "not submit files in any other format. Financial statements must detail your entire organisation's " +
    "expenses.",
  documentationFinancialReport:
    "Please upload audited financial statements for each year requested. If audited financial statements " +
    "are not available for a given year, please contact your Portfolio Manager before submitting an " +
    "alternative document.<br><br>We prefer financial statements in a spreadsheet format (.csv, .xls, " +
    "etc.) or PDF files. Please do not submit files in any other format. Financial statements must " +
    "reflect your organization’s full expenses for the year."
};

const isFinancialReportForm = (form: Form) => form.type === FINANCIAL_REPORT;

const getDescription = (group: FinancialIndicatorGroup, form: Form, groups: FinancialIndicatorGroup[]) => {
  const isFundoFlora = /fundo flora application.*(non[- ]?profit|enterprise)/i.test(form.title);
  switch (group) {
    case "profit":
      return DESCRIPTIONS.profit;
    case "budget":
      return isFundoFlora ? DESCRIPTIONS.budgetFundoFlora : DESCRIPTIONS.budget;
    case "revenue":
      return DESCRIPTIONS.revenue;
    case "current-ratio":
      return DESCRIPTIONS.currentRatio;
    case "exchange-rate":
      return null;
    case "documentation":
      if (isFinancialReportForm(form)) return DESCRIPTIONS.documentationFinancialReport;
      return isFundoFlora || !groups.includes("profit")
        ? DESCRIPTIONS.documentationNonProfit
        : DESCRIPTIONS.documentation;
  }
};

const linkedFieldKey = (legacy: FormQuestion, group: FinancialIndicatorGroup) =>
  `${legacy.linkedFieldKey?.replace(/-financial-collection$/, "")}-${KEY_SUFFIXES[group]}`;

/** The groups selected on the single question, or undefined if its collection is not valid. */
const getSelectedGroups = ({ collection }: FormQuestion) => {
  let selected: unknown;
  try {
    selected = JSON.parse(collection ?? "");
  } catch {
    return undefined;
  }
  return Array.isArray(selected) && selected.length > 0 && selected.every(isFinancialIndicatorGroup)
    ? (selected as FinancialIndicatorGroup[])
    : undefined;
};

const getGroups = (form: Form, selected: FinancialIndicatorGroup[]) => {
  // TM-4279 moves the non-profit financial report budgets to revenue, so those forms ask for revenue.
  const budgetToRevenue = isFinancialReportForm(form) && !selected.includes("profit");
  const groups = selected.map<FinancialIndicatorGroup>(group =>
    group === "budget" && budgetToRevenue ? "revenue" : group
  );
  // The single question always includes the exchange rate and documentation.
  const all: FinancialIndicatorGroup[] = [...groups, "exchange-rate", "documentation"];
  return GROUP_ORDER.filter(group => all.includes(group));
};

/** Splits the answer of the single question into one answer per new question. */
const splitAnswer = (answer: IndicatorAnswer[], names: Map<FinancialIndicatorGroup, string>) => {
  const split: Dictionary<IndicatorAnswer[]> = {};
  for (const [group, name] of names) {
    if (group === "exchange-rate") {
      // The single question stores the rate on the documentation rows. When there isn't one, the question
      // is left out so that it falls back to the rates saved on the report instead of removing them.
      const rates = answer
        .filter(({ collection, exchangeRate }) => collection === "description-documents" && exchangeRate != null)
        .map(entry => ({
          ...entry,
          uuid: null,
          collection: "exchange-rate",
          amount: entry.exchangeRate,
          exchangeRate: null,
          description: null,
          documentation: []
        }));
      if (rates.length > 0) split[name] = rates;
      continue;
    }

    const collections: readonly string[] = FINANCIAL_INDICATOR_GROUPS[group];
    split[name] = answer
      .map(entry =>
        group === "revenue" && entry.collection === "budget" ? { ...entry, collection: "revenue" } : entry
      )
      .filter(({ collection }) => collection != null && collections.includes(collection));
  }
  return split;
};

const replaceFeedback = (feedbackFields: string[] | null, oldName: string, names: string[]) =>
  feedbackFields?.includes(oldName) === true
    ? uniq(feedbackFields.flatMap(field => (field === oldName ? names : [field])))
    : undefined;

async function createQuestions(form: Form, legacy: FormQuestion, plan: QuestionPlan[], transaction: Transaction) {
  const names = new Map<FinancialIndicatorGroup, string>();
  const groups = plan.map(({ group }) => group);
  const added = plan.filter(({ existing }) => existing == null).length;

  // The new questions take the place of the single one, so the questions after it are moved down.
  if (added > 1) {
    await FormQuestion.increment(
      { order: added - 1 },
      {
        where: { formSectionId: legacy.formSectionId, parentId: legacy.parentId, order: { [Op.gt]: legacy.order } },
        transaction
      }
    );
  }

  let order = legacy.order;
  for (const { group, existing } of plan) {
    if (existing != null) {
      names.set(group, existing.formName);
      continue;
    }

    const key = linkedFieldKey(legacy, group);
    const config = getLinkedFieldConfig(key);
    if (config == null) throw new Error(`Linked field not found: ${key}`);

    const question = await FormQuestion.create(
      {
        formSectionId: legacy.formSectionId,
        parentId: legacy.parentId,
        showOnParentCondition: legacy.showOnParentCondition,
        linkedFieldKey: key,
        inputType: "financialIndicators",
        label: config.field.label,
        description: getDescription(group, form, groups),
        collection: group,
        years: legacy.years,
        order: order++,
        additionalProps: legacy.additionalProps,
        // On the single question, required only applies to the documents.
        validation: group === "documentation" ? legacy.validation : { required: false }
      } as FormQuestion,
      { transaction }
    );
    names.set(group, question.formName);
  }

  await legacy.destroy({ transaction });
  return names;
}

async function updateFeedback(form: Form, oldName: string, names: string[], transaction: Transaction) {
  const models = [
    ...(isFinancialReportForm(form)
      ? [
          ...(await FinancialReport.findAll({
            where: { feedbackFields: { [Op.ne]: null } },
            attributes: ["id", "feedbackFields"],
            transaction
          })),
          ...(await UpdateRequest.findAll({
            where: {
              updateRequestableType: FinancialReport.LARAVEL_TYPE,
              status: { [Op.ne]: APPROVED },
              feedbackFields: { [Op.ne]: null }
            },
            attributes: ["id", "feedbackFields"],
            transaction
          }))
        ]
      : await FormSubmission.findAll({
          where: { formId: form.uuid, feedbackFields: { [Op.ne]: null } },
          attributes: ["id", "feedbackFields"],
          transaction
        }))
  ];

  let updated = 0;
  for (const model of models) {
    const feedbackFields = replaceFeedback(model.feedbackFields, oldName, names);
    if (feedbackFields == null) continue;

    // @ts-expect-error the models share this attribute, but the union of update methods isn't callable
    await model.update({ feedbackFields }, { silent: true, transaction });
    updated++;
  }
  return updated;
}

async function splitUpdateRequests(
  oldName: string,
  names: Map<FinancialIndicatorGroup, string>,
  transaction: Transaction
) {
  const updateRequests = await UpdateRequest.findAll({
    where: {
      updateRequestableType: FinancialReport.LARAVEL_TYPE,
      status: { [Op.ne]: APPROVED },
      content: { [Op.ne]: null }
    },
    attributes: ["id", "content"],
    transaction
  });

  let updated = 0;
  for (const updateRequest of updateRequests) {
    const { [oldName]: answer, ...content } = updateRequest.content ?? {};
    if (!Array.isArray(answer)) continue;

    // An answer already given to one of the new questions is not overwritten.
    await updateRequest.update(
      { content: { ...splitAnswer(answer as IndicatorAnswer[], names), ...content } },
      { silent: true, transaction }
    );
    updated++;
  }
  return updated;
}

/**
 * TM-4368: Replaces the single financial indicators question with one question per table, on every form
 * that still uses it. The new questions take its place and keep its years. Exchange Rate and Documentation
 * are always added because the single question always included them.
 *
 * - Financial report forms that asked for budget now ask for revenue, to match TM-4279.
 * - Labels come from the linked fields, and descriptions are the help texts the website showed for each
 *   table. The label and description of the replaced question are listed, to be reused by an admin.
 * - A required question only applied to the documents, so only Documentation stays required.
 * - A form that already has one of the new questions keeps it as it is.
 * - Open financial report change requests, and the feedback fields that point to the replaced question, are
 *   moved to the new questions. Other saved answers are read from financial_indicators, so they don't change.
 *
 * Run after TM-4330, and before TM-4369 and TM-4279.
 *
 * Usage (dry run by default):
 *   await oneOff.splitFinancialIndicatorQuestions()
 *   await oneOff.splitFinancialIndicatorQuestions({ dryRun: false })
 *
 * Safe to re-run: converted forms no longer have the single question.
 */
export const splitFinancialIndicatorQuestions = withoutSqlLogs(async (opts: Options = {}) => {
  const dryRun = opts.dryRun ?? true;
  const sequelize = FormQuestion.sequelize;
  if (sequelize == null) throw new Error("FormQuestion is missing its sequelize connection");

  console.log(`splitFinancialIndicatorQuestions ${dryRun ? "[DRY RUN]" : "[EXECUTE]"}`);

  const legacyQuestions = await FormQuestion.findAll({
    where: { linkedFieldKey: LEGACY_KEYS },
    include: [
      {
        association: "formSection",
        required: true,
        attributes: ["id", "formId"],
        include: [{ association: "form", required: true, attributes: ["id", "uuid", "title", "type"] }]
      }
    ],
    order: [["id", "ASC"]]
  });

  const errors: string[] = [];
  let forms = 0;
  let created = 0;
  let updateRequests = 0;
  let feedback = 0;
  for (const legacy of legacyQuestions) {
    const form = legacy.formSection?.form;
    if (form == null) continue;

    const selected = getSelectedGroups(legacy);
    if (selected == null) {
      errors.push(`${form.title} [${form.uuid}]: invalid collection ${legacy.collection}`);
      continue;
    }

    const groups = getGroups(form, selected);
    const formQuestions = await FormQuestion.forForm(form.uuid).findAll({
      where: { inputType: "financialIndicators" },
      attributes: ["id", "uuid", "name", "linkedFieldKey"]
    });
    const findExisting = (group: FinancialIndicatorGroup) =>
      formQuestions.find(question => question.linkedFieldKey === linkedFieldKey(legacy, group));
    const formGroups = GROUP_ORDER.filter(group => groups.includes(group) || findExisting(group) != null);
    if (formGroups.includes("profit") && formGroups.includes("revenue")) {
      errors.push(`${form.title} [${form.uuid}]: Profit Analysis and Revenue can't be on the same form`);
      continue;
    }

    const plan = groups.map(group => ({ group, existing: findExisting(group) }));
    console.log(`  ${form.title} [${form.uuid}]`);
    console.log(`    replaced: ${selected.join(", ")} | years: ${(legacy.years ?? []).join(", ")}`);
    console.log(`    replaced label: ${legacy.label}`);
    console.log(`    replaced description: ${legacy.description ?? ""}`);
    console.log(
      `    questions: ${plan.map(({ group, existing }) => (existing == null ? group : `${group} (exists)`)).join(", ")}`
    );
    forms++;
    created += plan.filter(({ existing }) => existing == null).length;
    if (dryRun) continue;

    await sequelize.transaction(async transaction => {
      const names = await createQuestions(form, legacy, plan, transaction);
      if (isFinancialReportForm(form)) {
        updateRequests += await splitUpdateRequests(legacy.formName, names, transaction);
      }
      feedback += await updateFeedback(form, legacy.formName, [...names.values()], transaction);
    });
  }

  console.log(
    `  forms=${forms} questions=${created}` +
      (dryRun ? "" : ` updateRequests=${updateRequests} feedbackFields=${feedback}`)
  );
  if (errors.length > 0) {
    console.log(`  Errors:\n    ${errors.join("\n    ")}`);
    throw new Error(`splitFinancialIndicatorQuestions completed with ${errors.length} error(s)`);
  }

  return { forms, questions: created, updateRequests, feedback };
});
