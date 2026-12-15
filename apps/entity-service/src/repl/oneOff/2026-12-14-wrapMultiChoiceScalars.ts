import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { batchFindAll } from "@terramatch-microservices/common/util/batch-find-all";
import { LinkedFieldsConfiguration } from "@terramatch-microservices/common/linkedFields";
import { isJsonArrayField } from "@terramatch-microservices/common/linkedFields/linkedAnswerCollector/field.collector";
import { FormQuestion, UpdateRequest } from "@terramatch-microservices/database/entities";
import { FORM_MODELS, FormModelType } from "@terramatch-microservices/database/constants/entities";
import { isPropertyField, LinkedField } from "@terramatch-microservices/database/constants/linked-fields";
import { APPROVED } from "@terramatch-microservices/database/constants/status";
import { col, fn, literal, Op } from "sequelize";
import { Dictionary } from "lodash";
import ProgressBar from "progress";

type Options = {
  /** Default true. When true, only report what would be migrated. */
  dryRun?: boolean;
};

type ArrayField = { modelType: FormModelType; linkedFieldKey: string; property: string; column: string };

/**
 * Multi-choice options fields stored in JSON columns (e.g. v2_projects.level_0_project) have been
 * receiving scalar values ("IND" instead of ["IND"]) from form answers saved while their question
 * rendered as a single select. syncField now wraps these answers in an array; this script wraps the
 * scalar values already stored in those columns, and in non-approved update request content.
 *
 * Usage:
 *   await oneOff.wrapMultiChoiceScalars({ dryRun: true })
 *   await oneOff.wrapMultiChoiceScalars({ dryRun: false })
 */
export const wrapMultiChoiceScalars = withoutSqlLogs(async (opts: Options = {}) => {
  const dryRun = opts.dryRun ?? true;
  const warnings: string[] = [];
  const fields = findArrayFields();

  const models = await wrapModelValues(fields, dryRun, warnings);
  const updateRequests = await wrapUpdateRequestValues(fields, dryRun);

  if (warnings.length > 0) {
    console.log("Warnings:");
    console.log(warnings.join("\n"));
  }

  console.log(`wrapMultiChoiceScalars ${dryRun ? "[DRY RUN]" : "[EXECUTE]"}`);
  for (const [field, ids] of Object.entries(models)) {
    console.log(`  ${field}: wrapped=${ids.length} ids=[${ids.join(",")}]`);
  }
  console.log(`  updateRequests: wrapped=${updateRequests.migrated} of ${updateRequests.total}`);
});

const findArrayFields = () =>
  Object.entries(LinkedFieldsConfiguration).flatMap(([modelType, config]) => {
    const modelClass = FORM_MODELS[modelType as FormModelType];
    const attributes = modelClass.getAttributes();
    return Object.entries(config.fields as Dictionary<LinkedField>).flatMap(([linkedFieldKey, field]) => {
      if (!isPropertyField(field) || !isJsonArrayField(modelClass, field)) return [];

      const property = String(field.property);
      const column = attributes[field.property]?.field ?? property;
      return [{ modelType: modelType as FormModelType, linkedFieldKey, property, column }];
    });
  });

type ValueRow = { id: number; jsonType: string; unquoted: string; firstElement: string | null };

// Whether the MariaDB dialect pre-parses JSON column values depends on the DB server version, so the
// values are read through SQL functions under aliases that Sequelize leaves alone.
const wrappedValue = ({ jsonType, unquoted, firstElement }: ValueRow) => {
  // A value double encoded by an earlier run of this script: ["\"IND\""]
  if (jsonType === "ARRAY") return [JSON.parse(firstElement as string)];
  if (jsonType === "STRING") return [unquoted];
  return [JSON.parse(unquoted)];
};

const wrapModelValues = async (fields: ArrayField[], dryRun: boolean, warnings: string[]) => {
  const wrapped: Dictionary<number[]> = {};
  for (const { modelType, property, column } of fields) {
    const modelClass = FORM_MODELS[modelType];
    const field = `\`${column}\``;
    const firstElement = `JSON_UNQUOTE(JSON_EXTRACT(${field}, '$[0]'))`;
    const rows = (await modelClass.findAll({
      attributes: [
        "id",
        [fn("JSON_TYPE", col(column)), "jsonType"],
        [fn("JSON_UNQUOTE", col(column)), "unquoted"],
        [literal(firstElement), "firstElement"]
      ],
      where: literal(
        `JSON_TYPE(${field}) NOT IN ('ARRAY', 'NULL') OR ` +
          `(JSON_TYPE(${field}) = 'ARRAY' AND JSON_LENGTH(${field}) = 1 AND ${firstElement} LIKE '"%"')`
      ),
      paranoid: false,
      raw: true
    })) as unknown as ValueRow[];

    for (const row of rows) {
      if (row.jsonType === "OBJECT") {
        warnings.push(`${modelType} ${row.id} has an object value in ${property}: ${row.unquoted}`);
        continue;
      }

      const value = wrappedValue(row);
      if (!dryRun) await modelClass.update({ [property]: value }, { where: { id: row.id }, paranoid: false });
      (wrapped[`${modelType}.${property}`] ??= []).push(row.id);
    }
  }

  return wrapped;
};

const wrapUpdateRequestValues = async (fields: ArrayField[], dryRun: boolean) => {
  // Content keys are question form names; only consider questions whose linked field belongs to the
  // model type the update request is for.
  const modelTypes = Object.fromEntries(fields.map(({ linkedFieldKey, modelType }) => [linkedFieldKey, modelType]));
  const questions = await FormQuestion.findAll({
    where: { linkedFieldKey: Object.keys(modelTypes) },
    attributes: ["uuid", "name", "linkedFieldKey"]
  });
  const formNames: Dictionary<Set<string>> = {};
  for (const question of questions) {
    const laravelType = FORM_MODELS[modelTypes[question.linkedFieldKey as string]].LARAVEL_TYPE;
    (formNames[laravelType] ??= new Set()).add(question.formName);
  }

  const builder = new PaginatedQueryBuilder(UpdateRequest, 100)
    .attributes(["id", "updateRequestableType", "content"])
    .where({ status: { [Op.ne]: APPROVED }, updateRequestableType: Object.keys(formNames) });
  const total = await builder.paginationTotal();
  const bar = new ProgressBar(`Processing ${total} update requests [:bar] :percent :etas`, { width: 40, total });

  let migrated = 0;
  for await (const page of batchFindAll(builder)) {
    for (const updateRequest of page) {
      const { content, updateRequestableType } = updateRequest;
      const names = formNames[updateRequestableType];
      const scalarNames = Object.entries(content ?? {})
        .filter(([name, value]) => names.has(name) && value != null && value !== "" && !Array.isArray(value))
        .map(([name]) => name);

      if (scalarNames.length > 0) {
        const wrappedValues = Object.fromEntries(scalarNames.map(name => [name, [content?.[name]]]));
        if (!dryRun) await updateRequest.update({ content: { ...content, ...wrappedValues } });
        migrated++;
      }
      bar.tick();
    }
  }

  return { total, migrated };
};
