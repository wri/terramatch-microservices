import { Model, ModelCtor } from "sequelize-typescript";
import { Response } from "express";
import { Attributes, col, CreationAttributes, fn, Op, WhereOptions } from "sequelize";
import { DocumentBuilder, getStableRequestQuery, IndexData } from "@terramatch-microservices/common/util";
import { EntitiesService, ProcessableEntity, ProgressTick } from "../entities.service";
import { EntityQueryDto, SideloadType } from "../dto/entity-query.dto";
import { BadRequestException, InternalServerErrorException, Type } from "@nestjs/common";
import { EntityDto } from "../dto/entity.dto";
import { EntityModel, isReport, ReportModel } from "@terramatch-microservices/database/constants/entities";
import { Action } from "@terramatch-microservices/database/entities/action.entity";
import { EntityUpdateData, ReportUpdateAttributes, DisturbanceReportUpdateAttributes } from "../dto/entity-update.dto";
import {
  APPROVED,
  PENDING_APPROVAL,
  INFORMATION_REQUIRED,
  entityAllowsChangeRequest
} from "@terramatch-microservices/database/constants/status";
import { DisturbanceReport, Media, ProjectReport, UpdateRequest } from "@terramatch-microservices/database/entities";
import { EntityCreateAttributes, EntityCreateData } from "../dto/entity-create.dto";
import { LinkedFieldsConfiguration } from "@terramatch-microservices/common/linkedFields";
import { uniq } from "lodash";
import { isPropertyField } from "@terramatch-microservices/database/constants/linked-fields";
import { FrameworkKey } from "@terramatch-microservices/database/constants";
import { Archiver } from "archiver";
import { Literal } from "sequelize/types/utils";
import { ReportsMetaQueryDto } from "../dto/report-counts-query.dto";
import { ProjectMetaFilterOptionsDto, ProjectsMetaQueryDto } from "../dto/project-meta.dto";
import { NurseriesMetaQueryDto, SitesMetaQueryDto } from "../dto/nurseries-meta.dto";

export type Aggregate<M extends Model> = {
  func: string;
  attr: keyof Attributes<M>;
};

export async function aggregateColumns<M extends Model>(
  model: ModelCtor<M>,
  aggregates: Aggregate<M>[],
  where?: WhereOptions<M>
) {
  return (
    await model.findAll({
      where,
      raw: true,
      attributes: aggregates.map(({ func, attr }) => [
        fn(func, col(model.getAttributes()[attr].field as string)),
        attr as string
      ])
    })
  )[0];
}

export type PaginatedResult<ModelType extends EntityModel> = {
  models: ModelType[];
  paginationTotal: number;
};

export type DtoResult<DtoType extends EntityDto> = {
  id: string;
  dto: DtoType;
};

const getIndexData = (
  resource: ProcessableEntity,
  query: EntityQueryDto,
  total: number,
  pageNumber: number
): Omit<IndexData, "ids"> => {
  const requestPath = `/entities/v3/${resource}${getStableRequestQuery(query)}`;
  return { resource, requestPath, total, pageNumber };
};

const APPROVAL_STATUSES = [APPROVED, INFORMATION_REQUIRED];

export type ExportAllOptions = {
  // filter by framework
  frameworkKey?: FrameworkKey;
  // filter by project
  projectUuid?: string;
  // filter by specific entity UUIDs
  uuids?: string[];
  // If undefined, the export will go to S3 instead.
  target?: Response | Archiver;
  // If undefined, the filename will be generated
  fileNamePrefix?: string;
};

export type FuzzySearchMatch = { uuid: string; name: string | null };

/**
 * Keeps the names that contain the search term, ignoring case, so a search can suggest the names of related
 * records (project, organisation) as well as the entity's own name. Matches the index search.
 */
export const matchingFuzzyNames = (
  search: string,
  candidates: ({ uuid?: string | null; name?: string | null } | null | undefined)[]
): FuzzySearchMatch[] => {
  const term = search.toLowerCase();
  return candidates
    .filter(candidate => candidate?.uuid != null && candidate.name?.toLowerCase().includes(term) === true)
    .map(candidate => ({ uuid: candidate?.uuid as string, name: candidate?.name ?? null }))
    .sort((a, b) => {
      const byLength = (a.name ?? "").length - (b.name ?? "").length;
      return byLength !== 0 ? byLength : (a.name ?? "").localeCompare(b.name ?? "");
    });
};

export abstract class EntityProcessor<
  ModelType extends EntityModel,
  LightDto extends EntityDto,
  FullDto extends EntityDto,
  UpdateDto extends EntityUpdateData,
  CreateDto extends EntityCreateData = EntityCreateAttributes
> {
  abstract readonly LIGHT_DTO: Type<LightDto>;
  abstract readonly FULL_DTO: Type<FullDto>;

  constructor(
    protected readonly entitiesService: EntitiesService,
    protected readonly resource: ProcessableEntity
  ) {}

  abstract findOne(uuid: string): Promise<ModelType | null>;
  abstract findMany(query: EntityQueryDto): Promise<PaginatedResult<ModelType>>;

  abstract getFullDto(model: ModelType): Promise<DtoResult<FullDto>>;
  abstract getLightDto(model: ModelType, associatedData?: object): Promise<DtoResult<LightDto>>;

  abstract export(uuid: string, target: Response | Archiver): Promise<void>;
  abstract exportAll(opts: ExportAllOptions): Promise<void>;

  /* eslint-disable @typescript-eslint/no-unused-vars */
  /* istanbul ignore next */
  async exportMedia(uuids: string[] | Literal, target: Archiver, progressTick?: ProgressTick): Promise<void> {
    throw new InternalServerErrorException("Export media not supported on this entity processor");
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */

  async getLightDtos(models: ModelType[]): Promise<DtoResult<LightDto>[]> {
    const results: DtoResult<LightDto>[] = [];

    const associateData = (await this.loadAssociationData(models.map(m => m.id))) as Record<number, LightDto>;

    for (const model of models) {
      const dto = await this.getLightDto(model, associateData[model.id]);
      results.push(dto);
    }
    return results;
  }

  /* eslint-disable @typescript-eslint/no-unused-vars */
  async processSideload(
    document: DocumentBuilder,
    model: ModelType,
    entity: SideloadType,
    pageSize: number
  ): Promise<void> {
    throw new BadRequestException("This entity does not support sideloading");
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */

  async addIndex(document: DocumentBuilder, query: EntityQueryDto, sideloaded = false) {
    const { models, paginationTotal } = await this.findMany(query);
    const indexData = getIndexData(this.resource, query, paginationTotal, query.page?.number ?? 1);

    const indexIds: string[] = [];
    if (models.length !== 0) {
      await this.entitiesService.authorize("read", models);

      const dtoResults = await this.getLightDtos(models);

      for (const { id, dto } of dtoResults) {
        indexIds.push(id);
        if (sideloaded) document.addData(id, dto);
        else document.addData(id, dto);
      }
    }

    document.addIndex({ ...indexData, ids: indexIds });

    if (models.length > 0 && !sideloaded && query.sideloads != null && query.sideloads.length > 0) {
      for (const model of models) {
        for (const { entity, pageSize } of query.sideloads) {
          await this.processSideload(document, model, entity, pageSize);
        }
      }
    }
  }

  /* eslint-disable @typescript-eslint/no-unused-vars */
  /* istanbul ignore next */
  async addReportsMetaIndex(document: DocumentBuilder, query: ReportsMetaQueryDto): Promise<void> {
    throw new BadRequestException("Reports meta is not supported for this entity type");
  }

  /* istanbul ignore next */
  async addNurseriesMetaIndex(document: DocumentBuilder, query: NurseriesMetaQueryDto): Promise<void> {
    throw new BadRequestException("Nurseries meta is not supported for this entity type");
  }

  /* istanbul ignore next */
  async addSitesMetaIndex(document: DocumentBuilder, query: SitesMetaQueryDto): Promise<void> {
    throw new BadRequestException("Sites meta is not supported for this entity type");
  }

  /* istanbul ignore next */
  async addProjectsMetaIndex(document: DocumentBuilder, query: ProjectsMetaQueryDto): Promise<void> {
    throw new BadRequestException("Projects meta is not supported for this entity type");
  }

  /* istanbul ignore next */
  async getProjectsMetaFilterOptions(): Promise<ProjectMetaFilterOptionsDto> {
    throw new BadRequestException("Projects meta is not supported for this entity type");
  }

  /**
   * The entities matching a fuzzy search, limited to the ones the current user may read. Processors that support
   * fuzzy search override this; the rest reject the search.
   */
  async fuzzySearchMatches(_search: string, _projectUuid?: string): Promise<FuzzySearchMatch[]> {
    throw new BadRequestException("Search is not supported for this entity type");
  }

  async delete(model: ModelType) {
    await Action.for(model).destroy();
    await model.destroy();
  }

  /**
   * Performs the basic function of setting fields in EntityUpdateAttributes and saving the model.
   * If this concrete processor needs to support more fields on the update dto, override this method
   * and set the appropriate fields and then call super.update()
   */
  async update(model: ModelType, update: UpdateDto) {
    if (update.status != null) {
      if (APPROVAL_STATUSES.includes(update.status)) {
        await this.entitiesService.authorize("approve", model);

        // If an admin is doing an update, set the feedback / feedbackFields to whatever is in the
        // request, even if it's null. We ignore feedback / feedbackFields if the status is not
        // also being updated.
        model.feedback = update.feedback ?? null;
        model.feedbackFields = update.feedbackFields ?? null;
        if (isReport(model)) model.completion = 100;
        // First-review transitions must not leave a stale change request on draft/pending-approval.
        if (!entityAllowsChangeRequest(model.status)) {
          model.updateRequestStatus = null;
        }
        model.status = update.status as ModelType["status"];
      } else if (update.status === PENDING_APPROVAL) {
        // If we're submitting for approval, check for an update request and submit that instead if there is one
        const updateRequest = await UpdateRequest.for(model).current().findOne();
        if (updateRequest != null && entityAllowsChangeRequest(model.status)) {
          await updateRequest.update({ status: PENDING_APPROVAL });
        } else if (model.status === APPROVED) {
          // Approved with no change request: there is nothing to review, so the submit is accepted as-is.
          return;
        } else {
          if (updateRequest != null) {
            await updateRequest.destroy();
          }
          model.status = PENDING_APPROVAL;
          model.updateRequestStatus = null;
        }
        if (isReport(model)) model.submittedAt = new Date();
      } else {
        model.status = update.status as ModelType["status"];
        if (!entityAllowsChangeRequest(update.status)) {
          model.updateRequestStatus = null;
        }
      }
    }

    await model.save();
  }

  /**
   * Creates a new entity with the provided attributes.
   * This method must be implemented by concrete processors.
   */
  /* eslint-disable @typescript-eslint/no-unused-vars */
  /* istanbul ignore next */
  async create(attributes: CreateDto): Promise<ModelType> {
    throw new BadRequestException("Creation not supported for this entity type");
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected loadAssociationData(ids: number[]): Promise<Record<number, object>> {
    return Promise.resolve({});
  }

  protected async authorizedCreation(modelCtor: ModelCtor<ModelType>, attributes: CreationAttributes<ModelType>) {
    if (modelCtor.sequelize == null) {
      throw new InternalServerErrorException("Sequelize instance not found");
    }
    const transaction = await modelCtor.sequelize.transaction();
    const model = (await modelCtor.create(attributes, { transaction })) as ModelType;
    try {
      await this.entitiesService.authorize("create", model);
    } catch (e) {
      await transaction.rollback();
      throw e;
    }
    await transaction.commit();
    return model;
  }

  protected async getFeedback(entity: ModelType) {
    const currentUpdateRequest = await UpdateRequest.for(entity)
      .current()
      .findOne({ attributes: ["feedback", "feedbackFields"] });
    const hasURFeedback = currentUpdateRequest?.feedback != null || currentUpdateRequest?.feedbackFields != null;
    const { feedback, feedbackFields } = hasURFeedback ? currentUpdateRequest : entity;
    return { feedback, feedbackFields };
  }
}

export abstract class ReportProcessor<
  ModelType extends ReportModel,
  LightDto extends EntityDto,
  FullDto extends EntityDto,
  UpdateDto extends ReportUpdateAttributes | DisturbanceReportUpdateAttributes,
  CreateDto extends EntityCreateAttributes = EntityCreateAttributes
> extends EntityProcessor<ModelType, LightDto, FullDto, UpdateDto, CreateDto> {
  async update(model: ModelType, update: UpdateDto) {
    // This is a testing utility available in lower environments only and is not covered by unit tests.
    /* istanbul ignore next */
    if (update.status === "due") {
      // special case for reports - in lower envs, we allow a "reset" of a report, setting it back
      // to a pristine state for testing.
      await this.resetReport(model);
      return;
    }

    if (update.nothingToReport != null) {
      if (model instanceof ProjectReport) {
        throw new BadRequestException("ProjectReport does not support nothingToReport");
      }

      if (update.nothingToReport !== model.nothingToReport) {
        model.nothingToReport = update.nothingToReport;

        if (model.nothingToReport) {
          const statusChanged = update.status != null && update.status !== model.status;
          if (statusChanged && update.status !== "pending-approval") {
            throw new BadRequestException(
              "Cannot set status to anything other than 'pending-approval' with nothingToReport: true"
            );
          }

          if (model.submittedAt == null) {
            model.completion = 100;
            model.submittedAt = new Date();
          }

          model.status = "pending-approval";
          model.updateRequestStatus = null;
        }
      }
    }

    await super.update(model, update);
  }

  // istanbul ignore next
  protected nothingToReportConditions = (queryValue: boolean) => {
    if (queryValue) {
      return true;
    } else {
      return { [Op.or]: [null, false] };
    }
  };

  // This is a testing utility available in lower environments only and is not covered by unit tests.
  /* istanbul ignore next */
  protected async resetReport(model: ModelType) {
    if (this.entitiesService.isProd) {
      throw new BadRequestException("Cannot reset a report in production");
    }

    await UpdateRequest.for(model).destroy();

    // @ts-expect-error the typing on setDataValue() makes this expression "not callable"
    // Disturbance reports do not use "due"; reset them to started instead.
    model.setDataValue("status", model instanceof DisturbanceReport ? "draft" : "due");
    model.submittedAt = null;
    model.completion = 0;
    if (!(model instanceof ProjectReport)) model.nothingToReport = null;
    model.approvedBy = null;
    model.updateRequestStatus = null;
    model.answers = null;
    model.feedback = null;
    model.feedbackFields = null;

    // go through all the form fields and clear associations / properties that match.
    const linkedFields = LinkedFieldsConfiguration[this.resource];
    const resources = Object.values(linkedFields.relations).map(({ resource }) => resource);
    const collector = this.entitiesService.createLinkedAnswerCollector();
    const attributes = (model.constructor as ModelCtor).getAttributes();

    for (const field of Object.values(linkedFields.fields)) {
      if (isPropertyField(field)) {
        if (attributes[field.property] == null) continue;
        // @ts-expect-error Generic access to ReportModel is confusing the TS compiler here
        model[field.property] = attributes[field.property].defaultValue ?? null;
      } else if (field.virtual.type === "trackingAggregate" || field.virtual.type === "trackingDescription") {
        resources.push(field.virtual.domain);
      }
    }
    await model.save();

    if (Object.keys(linkedFields.fileCollections).length > 0) {
      await Media.for(model).destroy();
    }

    for (const resource of uniq(resources)) {
      await collector[resource].clearRelations(model);
    }
  }

  protected async getReportTitleBase(dueAt: Date | null, title: string, frameworkKey?: FrameworkKey) {
    if (dueAt == null) return title ?? "";

    const locale = this.entitiesService.userLocale;

    const getRangeTitle = async () => {
      const adjustedDate = new Date(dueAt);
      adjustedDate.setMonth(adjustedDate.getMonth() - 1);
      const endDate = adjustedDate.toLocaleString(locale, { month: "long", year: "numeric" });

      adjustedDate.setMonth(adjustedDate.getMonth() - 5);
      const startDate = adjustedDate.toLocaleString(locale, { month: "long" });

      return await this.entitiesService.localizeText(`{title} for {startDate} - {endDate}`, {
        title,
        startDate,
        endDate
      });
    };

    if (frameworkKey !== "ppc") {
      return await getRangeTitle();
    }

    const cutoffOneMonth = new Date("2023-04-07T23:59:59.999Z");
    const cutoffThreeMonths = new Date("2023-07-01T00:00:00.000Z");

    if (dueAt <= cutoffOneMonth) {
      const prevMonth = new Date(dueAt);
      prevMonth.setMonth(prevMonth.getMonth() - 1);
      const month = prevMonth.toLocaleString(locale, { month: "long" });
      const year = prevMonth.getFullYear();
      return await this.entitiesService.localizeText(`{title} for {month} {year}`, {
        title,
        month,
        year
      });
    }

    if (dueAt >= cutoffThreeMonths) {
      const endMonth = new Date(dueAt);
      endMonth.setMonth(endMonth.getMonth() - 1);
      const startMonth = new Date(dueAt);
      startMonth.setMonth(startMonth.getMonth() - 3);
      const startMonthName = startMonth.toLocaleString(locale, { month: "long" });
      const endMonthName = endMonth.toLocaleString(locale, { month: "long" });
      const year = endMonth.getFullYear();
      return await this.entitiesService.localizeText(`{title} for {startMonth}-{endMonth} {year}`, {
        title,
        startMonth: startMonthName,
        endMonth: endMonthName,
        year
      });
    }

    return await getRangeTitle();
  }
}
