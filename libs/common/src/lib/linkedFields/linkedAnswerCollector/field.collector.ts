import {
  FieldInputType,
  isPropertyField,
  LinkedField,
  PropertyLinkedField,
  VirtualLinkedFieldProps
} from "@terramatch-microservices/database/constants/linked-fields";
import { castArray, Dictionary, difference, isEmpty, isInteger, isString, uniq } from "lodash";
import { FormModel, FormModelType } from "@terramatch-microservices/database/constants/entities";
import { FormQuestion, ProjectPolygon, Tracking, TrackingEntry } from "@terramatch-microservices/database/entities";
import { laravelType } from "@terramatch-microservices/database/types/util";
import { FieldResourceCollector } from "./index";
import { InternalServerErrorException, LoggerService } from "@nestjs/common";
import { isNotNull } from "@terramatch-microservices/database/types/array";
import { mapLaravelTypes } from "./utils";
import { JSON as JSON_TYPE, ModelStatic, WhereOptions } from "sequelize";
import { BadRequestException } from "@nestjs/common/exceptions/bad-request.exception";
import { DateTime } from "luxon";

function normalizePlantingStatusValue(answer: unknown) {
  if (answer == null || answer === "") return null;
  if (answer === true) return "completed";

  if (!isString(answer)) return answer;

  const normalized = answer.trim().toLowerCase();
  if (["completed", "yes", "true"].includes(normalized)) {
    return "completed";
  }

  if (["no", "false"].includes(normalized)) {
    return null;
  }

  return answer;
}

function isCompletedPlantingAnswer(answer: unknown) {
  return normalizePlantingStatusValue(answer) === "completed";
}

const OPTIONS_TYPES: FieldInputType[] = ["select", "radio", "select-image"];

/**
 * True for multi-choice options fields that are stored in a JSON column. A single select value
 * submitted for one of these must still be stored as an array.
 */
export const isJsonArrayField = (modelClass: ModelStatic<FormModel>, field: PropertyLinkedField<FormModel>) =>
  field.multiChoice === true &&
  OPTIONS_TYPES.includes(field.inputType) &&
  modelClass.getAttributes()[field.property]?.type instanceof JSON_TYPE;

const READABLE_MONTHS: Record<number, string> = {
  1: "January",
  2: "February",
  3: "March",
  4: "April",
  5: "May",
  6: "June",
  7: "July",
  8: "August",
  9: "September",
  10: "October",
  11: "November",
  12: "December"
};

const prepareValueForExport = (
  initialValue: unknown,
  inputType: FieldInputType,
  questionUuid: string,
  optionsQuestions: FormQuestion[]
) => {
  if (OPTIONS_TYPES.includes(inputType)) {
    const question = optionsQuestions.find(q => q.uuid === questionUuid);
    if (question == null) return initialValue;

    const selected = castArray(initialValue as string | number | string[] | number[]);
    if (question.optionsList === "months") {
      return selected.map(month => READABLE_MONTHS[Number(month)]);
    } else {
      return selected.map(selection => question.options?.find(({ slug }) => slug === selection)?.label ?? selection);
    }
  }

  if (inputType === "date") {
    if (!(initialValue instanceof Date)) return initialValue;
    return DateTime.fromJSDate(initialValue).toFormat("yyyy-MM-dd HH:mm:ss");
  }

  return initialValue;
};

export function fieldCollector(logger: LoggerService): FieldResourceCollector {
  const propertyQuestions: Dictionary<{ modelType: FormModelType; property: string; inputType: FieldInputType }> = {};
  const virtualQuestions: Dictionary<{ props: VirtualLinkedFieldProps; modelType: FormModelType }> = {};

  return {
    addField(field, modelType, questionName) {
      if (isPropertyField(field)) {
        propertyQuestions[questionName] = { modelType, property: field.property, inputType: field.inputType };
      } else {
        virtualQuestions[questionName] = { props: field.virtual, modelType };
      }
    },

    async collect(answers, models, { forExport }) {
      const laravelTypes = mapLaravelTypes(models);

      const propertyQuestionUuids = Object.keys(propertyQuestions);
      const questions =
        !forExport || propertyQuestionUuids.length === 0
          ? []
          : await FormQuestion.findAll({
              where: { uuid: propertyQuestionUuids, inputType: OPTIONS_TYPES },
              attributes: ["uuid", "id", "optionsList"],
              include: [{ association: "options", attributes: ["slug", "label"] }]
            });

      for (const [questionUuid, { modelType, property, inputType }] of Object.entries(propertyQuestions)) {
        if (models[modelType] == null) {
          logger.error(`Model for type not found: ${modelType}`);
          continue;
        }

        const initialValue = (models[modelType] as unknown as Dictionary<unknown>)[property];
        if (forExport) {
          answers[questionUuid] = prepareValueForExport(initialValue, inputType, questionUuid, questions);
        } else {
          answers[questionUuid] = initialValue;
        }
      }

      // Pull all demographics for affected model types in one query. The entries are not being
      // pulled here in order to limit row count in the query. Not all field collections will
      // need entries, and usually when entries are required (for aggregate demographics), the
      // set of entries needed is constrained and may be pulled sequentially.
      const virtualQuestionModels = uniq(Object.values(virtualQuestions).map(({ modelType }) => modelType))
        .map(type => models[type])
        .filter(isNotNull);
      const trackings =
        virtualQuestionModels.length === 0 ? [] : await Tracking.forAll(virtualQuestionModels).findAll();

      for (const [questionUuid, { props, modelType }] of Object.entries(virtualQuestions)) {
        if (props.type === "trackingAggregate") {
          // Find the first visible demographic that matches our config
          const tracking = trackings.find(({ hidden, trackableType, trackableId, domain, type, collection }) => {
            if (hidden) return false;
            if (trackableType !== laravelTypes[modelType] || trackableId !== models[modelType]?.id) return false;
            return domain === props.domain && type === props.trackingType && collection === props.collection;
          });

          answers[questionUuid] =
            tracking == null ? 0 : ((await TrackingEntry.tracking(tracking.id).gender().sum("amount")) ?? 0);
        } else if (props.type === "trackingDescription") {
          // Pull the description from the first matching demographic that has a non-null description.
          // For this one we ignore the "visible" flag.
          answers[questionUuid] = trackings.find(
            ({ trackableType, trackableId, domain, type, collection, description }) => {
              if (description == null || collection == null) return false;
              if (trackableType !== laravelTypes[modelType] || trackableId !== models[modelType]?.id) return false;
              if (domain !== props.domain || type !== props.trackingType) return false;
              return props.collections.includes(collection);
            }
          )?.description;
        } else if (props.type === "projectBoundary") {
          const model = models[modelType];
          if (model == null) {
            logger.error(`Model for type not found: ${modelType}`);
            continue;
          }

          const polygon = await ProjectPolygon.findOne({
            where: { entityType: laravelType(model), entityId: model.id },
            order: [["createdAt", "DESC"]],
            attributes: ["polyUuid"]
          });
          if (polygon?.polyUuid != null) answers[questionUuid] = { polygonUuid: polygon?.polyUuid };
        } else {
          throw new InternalServerErrorException(
            `Unrecognized virtual props type: ${(props as VirtualLinkedFieldProps).type}`
          );
        }
      }
    },

    async syncField(model: FormModel, question: FormQuestion, field: LinkedField, answers: Dictionary<unknown>) {
      const answer = answers[question.formName];
      if (isPropertyField(field)) {
        const property = String(field.property);
        if (property === "plantingStatus") {
          Object.assign(model, { plantingStatus: normalizePlantingStatusValue(answer) });
          return;
        }

        if (
          ["communityProgress", "landscapeCommunityContribution"].includes(property) &&
          isCompletedPlantingAnswer(answer)
        ) {
          Object.assign(model, { plantingStatus: "completed", [property]: null });
          return;
        }

        if (isJsonArrayField(model.constructor as ModelStatic<FormModel>, field)) {
          Object.assign(model, { [property]: answer == null || answer === "" ? null : castArray(answer) });
          return;
        }

        // A cleared date input arrives as an empty string, which is not a valid DATE column value.
        Object.assign(model, { [property]: field.inputType === "date" && answer === "" ? null : answer });
        return;
      }

      const { virtual } = field;
      if (virtual.type === "trackingAggregate") {
        const value = answer == null ? null : Number(answer);
        if (value != null && (!isInteger(value) || value < 0)) {
          throw new BadRequestException(
            `Invalid demographics aggregate value: [${question.linkedFieldKey}, ${answer}]`
          );
        }

        const tracking = await Tracking.for(model)
          .domain(virtual.domain)
          .type(virtual.trackingType)
          .collection(virtual.collection)
          .findOne();
        if (value == null) {
          // We only get null as a value when the entity is being approved and the field was hidden.
          if (tracking != null) {
            await TrackingEntry.destroy({ where: { trackingId: tracking.id } });
            await tracking.destroy();
          }
          return;
        }

        if (tracking == null) {
          const { id: trackingId } = await Tracking.create({
            trackableType: laravelType(model),
            trackableId: model.id,
            domain: virtual.domain,
            type: virtual.trackingType,
            collection: virtual.collection
          });

          await TrackingEntry.bulkCreate(
            virtual.entryTypes.map(type => ({ trackingId, type, subtype: "unknown", amount: value }))
          );
        } else {
          // make sure it hasn't been used for a typical demographics entry, as in that case we
          // don't want to handle trying to balance with this single integer value.
          const entries = await TrackingEntry.tracking(tracking.id).findAll();
          if (
            entries.length !== virtual.entryTypes.length ||
            entries.find(({ subtype }) => subtype !== "unknown") != null
          ) {
            throw new BadRequestException(
              `Illegal attempt to update complicated demographics through aggregate accessor. [${question.linkedFieldKey}]`
            );
          }

          // Make sure this demographic isn't hidden
          if (tracking.hidden) await tracking.update({ hidden: false });

          await TrackingEntry.update({ amount: value }, { where: { id: entries.map(({ id }) => id) } });
        }
      } else if (virtual.type === "trackingDescription") {
        if (answer != null && !isString(answer)) {
          throw new BadRequestException(`Invalid demographics description: [${question.linkedFieldKey}, ${answer}]`);
        }

        const demographicWhere: WhereOptions<Tracking> = {
          trackableType: laravelType(model),
          trackableId: model.id,
          domain: virtual.domain,
          type: virtual.trackingType,
          collection: virtual.collections
        };

        // If we're setting a non-empty value, make sure that each collection / type combination exists
        if (!isEmpty(answer)) {
          const collections = (await Tracking.findAll({ where: demographicWhere, attributes: ["collection"] }))
            .map(({ collection }) => collection)
            .filter(isNotNull);
          const missing = difference(virtual.collections, collections);
          if (missing.length > 0) {
            await Tracking.bulkCreate(
              missing.map(collection => ({
                trackableType: laravelType(model),
                trackableId: model.id as number,
                domain: virtual.domain,
                type: virtual.trackingType,
                collection
              }))
            );
          }
        }

        await Tracking.update({ description: answer }, { where: demographicWhere });
      } else if (virtual.type === "projectBoundary") {
        // NOOP, the data saving happened in the FE.
      } else {
        throw new InternalServerErrorException(
          `Unrecognized virtual props type: ${(field.virtual as VirtualLinkedFieldProps).type}`
        );
      }
    }
  };
}
