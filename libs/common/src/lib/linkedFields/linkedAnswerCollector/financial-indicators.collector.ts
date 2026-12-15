import { FinancialIndicator, FinancialReport, Media, Organisation } from "@terramatch-microservices/database/entities";
import { InternalServerErrorException, LoggerService } from "@nestjs/common";
import { RelationResourceCollector } from "./index";
import { Dictionary, isEmpty, isString } from "lodash";
import { EmbeddedFinancialIndicatorDto } from "../../dto/financial-indicator.dto";
import { CreationAttributes, Op } from "sequelize";
import { MediaService } from "../../media/media.service";
import { FormModel, FormModelType } from "@terramatch-microservices/database/constants/entities";
import { LinkedRelation } from "@terramatch-microservices/database/constants/linked-fields";
import { FINANCIAL_INDICATOR_GROUPS, isFinancialIndicatorGroup } from "@terramatch-microservices/database/constants";

type FinancialIndicatorQuestion = {
  modelType: FormModelType;
  questionName: string;
  // undefined means the question owns every collection (the legacy single financial indicators question).
  collections?: readonly string[];
};

const getGroupCollections = (field: LinkedRelation) => {
  if (field.collection == null) return undefined;
  if (!isFinancialIndicatorGroup(field.collection)) {
    throw new InternalServerErrorException(`Invalid financial indicators collection: ${field.collection}`);
  }
  return FINANCIAL_INDICATOR_GROUPS[field.collection];
};

const collectionWhere = (collections?: readonly string[]) =>
  collections == null ? {} : { collection: { [Op.in]: collections } };

const ownsCollection = (collections: readonly string[] | undefined, collection: string) =>
  collections == null || collections.includes(collection);

export function financialIndicatorsCollector(
  logger: LoggerService,
  mediaService: MediaService
): RelationResourceCollector {
  const questions: Dictionary<FinancialIndicatorQuestion> = {};

  const orgInfo = (model: FormModel) => {
    const isOrg = model instanceof Organisation;
    if (!isOrg && !(model instanceof FinancialReport)) {
      throw new InternalServerErrorException("Only orgs and financialReports are supported for financialIndicators");
    }

    const orgId = isOrg ? model.id : model.organisationId;
    return { isOrg, orgId };
  };

  return {
    addField(field, modelType, questionName) {
      const key = `${modelType}:${field.collection ?? ""}`;
      if (questions[key] != null) {
        logger.warn(`Duplicate field for financialIndicators on ${key}`);
      }
      questions[key] = { modelType, questionName, collections: getGroupCollections(field) };
    },

    async collect(answers, models, { forExport }) {
      if (models.organisations != null && models.financialReports != null) {
        throw new InternalServerErrorException(
          "Only one of financialReports or organisations can be set for financialIndicators."
        );
      }
      const modelType = Object.keys(models)[0] as FormModelType;
      const modelQuestions = Object.values(questions).filter(question => question.modelType === modelType);
      if (modelQuestions.length === 0) return;

      const financialIndicators = await FinancialIndicator.findAll({
        where:
          modelType === "organisations"
            ? { organisationId: models.organisations?.id, financialReportId: null }
            : { financialReportId: models.financialReports?.id },
        include: [
          { association: "organisation", attributes: ["finStartMonth", "currency"] },
          { association: "financialReport", attributes: ["finStartMonth", "currency"] }
        ]
      });

      const medias =
        financialIndicators.length === 0 || forExport
          ? []
          : await Media.for(financialIndicators).findAll({ where: { collectionName: "documentation" } });
      const createMediaDto = (media: Media) => mediaService.embeddedMediaDto(media);

      for (const { questionName, collections } of modelQuestions) {
        const questionIndicators = financialIndicators.filter(({ collection }) =>
          ownsCollection(collections, collection)
        );
        answers[questionName] = forExport
          ? questionIndicators.map(({ collection, amount, year }) => `${collection}:${amount}(${year})`)
          : questionIndicators.map(financialIndicator => {
              const documentationMedia = medias.filter(({ modelId }) => modelId === financialIndicator.id);
              return new EmbeddedFinancialIndicatorDto(financialIndicator, {
                startMonth:
                  financialIndicator.financialReport?.finStartMonth ??
                  financialIndicator.organisation?.finStartMonth ??
                  null,
                currency:
                  financialIndicator.financialReport?.currency ?? financialIndicator.organisation?.currency ?? null,
                documentation: documentationMedia.length === 0 ? [] : documentationMedia.map(createMediaDto)
              });
            });
      }
    },

    async syncRelation(formModel, field, answer) {
      const { isOrg, orgId } = orgInfo(formModel);
      const model = formModel as Organisation | FinancialReport;
      const collections = getGroupCollections(field);
      const scope = isOrg ? FinancialIndicator.organisation(orgId) : FinancialIndicator.financialReport(model.id);

      // Only rows in the collections this question owns may be touched, so that other financial
      // indicator questions on the same form keep their data.
      const dtos = ((answer ?? []) as EmbeddedFinancialIndicatorDto[]).filter(dto => {
        if (ownsCollection(collections, dto.collection)) return true;
        logger.error("Answer has an invalid collection set, ignoring", { answer: dto, field });
        return false;
      });
      if (dtos.length === 0) {
        await scope.destroy({ where: collectionWhere(collections) });
        return;
      }

      const dtoUuids = dtos.map(({ uuid }) => uuid).filter(isString);
      await scope.destroy({
        where: {
          ...collectionWhere(collections),
          ...(dtoUuids.length === 0 ? {} : { uuid: { [Op.notIn]: dtoUuids } })
        }
      });

      const toCreate: CreationAttributes<FinancialIndicator>[] = [];
      const indicators = await scope.findAll({ where: collectionWhere(collections) });
      await Promise.all(
        dtos.map(async dto => {
          const existing = indicators.find(({ uuid }) => uuid === dto.uuid);

          if (existing != null) {
            await existing.update({
              collection: dto.collection,
              amount: dto.amount,
              year: dto.year,
              description: dto.description,
              exchangeRate: dto.exchangeRate
            });
          } else {
            const creationUuid =
              !isString(dto.uuid) ||
              (await FinancialIndicator.count({ where: { uuid: dto.uuid }, paranoid: false })) !== 0
                ? undefined
                : dto.uuid;
            toCreate.push({
              uuid: creationUuid,
              organisationId: orgId,
              financialReportId: isOrg ? null : model.id,
              collection: dto.collection,
              amount: dto.amount,
              year: dto.year,
              description: dto.description,
              exchangeRate: dto.exchangeRate
            });
          }
        })
      );

      if (toCreate.length > 0) await FinancialIndicator.bulkCreate(toCreate);

      const startMonth = Number(dtos[0].startMonth);
      const currency = dtos[0].currency;
      if (!isNaN(startMonth) || !isEmpty(currency)) {
        model.finStartMonth = isNaN(startMonth) ? 0 : (startMonth ?? model.finStartMonth ?? 0);
        model.currency = currency ?? model.currency;
        await model.save();
      }
    },

    // Only used in the lower-env only testing feature "clear reports", not covered in specs.
    /* istanbul ignore next */
    async clearRelations(model) {
      const { isOrg, orgId } = orgInfo(model);
      const scope = isOrg ? FinancialIndicator.organisation(orgId) : FinancialIndicator.financialReport(model.id);
      await scope.destroy();
    }
  };
}
