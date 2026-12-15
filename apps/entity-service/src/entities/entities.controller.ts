import { Response } from "express";
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  InternalServerErrorException,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UnauthorizedException
} from "@nestjs/common";
import { ApiExtraModels, ApiOperation, ApiResponse } from "@nestjs/swagger";
import { ExceptionResponse, JsonApiResponse } from "@terramatch-microservices/common/decorators";
import { ANRDto, ProjectApplicationDto, ProjectFullDto, ProjectLightDto } from "./dto/project.dto";
import { SpecificEntityDto } from "./dto/specific-entity.dto";
import { EntitiesService } from "./entities.service";
import { PolicyService } from "@terramatch-microservices/common";
import {
  buildDeletedResponse,
  buildJsonApi,
  getDtoType,
  getStableRequestQuery
} from "@terramatch-microservices/common/util";
import { SiteFullDto, SiteLightDto } from "./dto/site.dto";
import {
  EntityIndexParamsDto,
  NurseriesMetaParamsDto,
  ProjectsMetaParamsDto,
  ReportsMetaParamsDto,
  SitesMetaParamsDto
} from "./dto/entity-index-params.dto";
import { EntityQueryDto, EntitySideload } from "./dto/entity-query.dto";
import { MediaDto } from "@terramatch-microservices/common/dto/media.dto";
import { ProjectReportFullDto, ProjectReportLightDto } from "./dto/project-report.dto";
import { NurseryFullDto, NurseryLightDto } from "./dto/nursery.dto";
import {
  CACHED_EXPORT_ENTITY_TYPES,
  ENTITY_MODELS,
  EntityModel,
  EntityType
} from "@terramatch-microservices/database/constants/entities";
import { JsonApiDeletedResponse } from "@terramatch-microservices/common/decorators/json-api-response.decorator";
import { NurseryReportFullDto, NurseryReportLightDto } from "./dto/nursery-report.dto";
import { SiteReportFullDto, SiteReportLightDto } from "./dto/site-report.dto";
import { EntityUpdateBody } from "./dto/entity-update.dto";
import { SupportedEntities } from "./dto/entity.dto";
import { FinancialReportFullDto, FinancialReportLightDto } from "./dto/financial-report.dto";
import { DisturbanceReportFullDto, DisturbanceReportLightDto } from "./dto/disturbance-report.dto";
import { EntityCreateBody } from "./dto/entity-create.dto";
import { SrpReportFullDto, SrpReportLightDto } from "./dto/srp-report.dto";
import { EntityExportQueryDto } from "./dto/entity-export-query.dto";
import { FileDownloadDto } from "@terramatch-microservices/common/dto/file-download.dto";
import { kebabCase } from "lodash";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { DelayedJobDto } from "@terramatch-microservices/common/dto";
import {
  ENTITY_SERVICE_EXPORT_QUEUE,
  EntityServiceDelayedJobsProcessor
} from "../jobs/entity-service-delayed-jobs.processor";
import { Queue } from "bullmq";
import { InjectQueue } from "@nestjs/bullmq";
import {
  Nursery,
  NurseryReport,
  Project,
  ProjectReport,
  Site,
  SiteReport
} from "@terramatch-microservices/database/entities";
import { EntityTranslationsService } from "./entity-translations.service";
import { TranslatableEntityParamsDto } from "./dto/translatable-entity-params.dto";
import { FormTranslationDto } from "@terramatch-microservices/common/dto/form-translation.dto";
import { LocalizationService } from "@terramatch-microservices/common/localization/localization.service";
import { ProjectReportMetaDto, ReportMetaDto } from "./dto/project-report-meta.dto";
import { ReportCountsQueryDto, ReportsMetaQueryDto } from "./dto/report-counts-query.dto";
import {
  NurseriesMetaQueryDto,
  ProjectNurseriesMetaDto,
  ProjectSitesMetaDto,
  SitesMetaQueryDto
} from "./dto/nurseries-meta.dto";
import { ProjectMetaDto, ProjectMetaFilterOptionsDto, ProjectsMetaQueryDto } from "./dto/project-meta.dto";
import { ReportCountsDto } from "./dto/report-counts.dto";
import { EntityCountsDto, EntityCountsQueryDto } from "./dto/entity-counts.dto";
import { ENTITY_NEEDS_ACTION_STATUSES, EntityNeedsActionFilterStatus } from "./entity-needs-action";
import { NEEDS_ACTION_UPDATE_REQUEST_STATUSES } from "./report-filters";
import { APPROVED } from "@terramatch-microservices/database/constants/status";
import { EntitySearchParamsDto, EntitySearchQueryDto, EntitySearchResultDto } from "./dto/entity-search.dto";

const ASSET_EXPORT_ENTITIES: EntityType[] = [
  "projects",
  "sites",
  "nurseries",
  "projectReports",
  "siteReports",
  "nurseryReports"
];
type AssetExportEntity = Project | Site | Nursery | ProjectReport | SiteReport | NurseryReport;

const getAssetExportEntityName = (model: AssetExportEntity, fallbackName: string) => {
  return ("name" in model ? model.name : model.title) ?? fallbackName;
};

@Controller("entities/v3")
@ApiExtraModels(ANRDto, ProjectApplicationDto, MediaDto, EntitySideload, SupportedEntities, ReportMetaDto)
export class EntitiesController {
  constructor(
    private readonly policyService: PolicyService,
    private readonly entitiesService: EntitiesService,
    private readonly csvExportService: CsvExportService,
    private readonly entityTranslationsService: EntityTranslationsService,
    private readonly localizationService: LocalizationService,
    @InjectQueue(ENTITY_SERVICE_EXPORT_QUEUE) private readonly exportQueue: Queue
  ) {}

  @Get("reportCounts")
  @ApiOperation({
    operationId: "reportCountsGet",
    summary: "Get the total number of reports and the available reporting periods matching the given filters."
  })
  @JsonApiResponse(ReportCountsDto)
  @ExceptionResponse(BadRequestException, { description: "Query params invalid" })
  async reportCountsGet(@Query() query: ReportCountsQueryDto) {
    const [totalReports, reportingPeriods, needsActionFilters] = await Promise.all([
      this.entitiesService.countReports(query),
      this.entitiesService.reportingPeriods(query),
      this.entitiesService.needsActionReportFilters(query)
    ]);
    return buildJsonApi(ReportCountsDto).addData(
      getStableRequestQuery(query),
      new ReportCountsDto({
        totalReports,
        reportingPeriods,
        needsActionStatuses: needsActionFilters?.statuses ?? null,
        needsActionUpdateRequestStatuses: needsActionFilters?.updateRequestStatuses ?? null
      })
    );
  }

  @Get("sitesCounts")
  @ApiOperation({
    operationId: "sitesCountsGet",
    summary: "Get the total number of sites matching the given filters."
  })
  @JsonApiResponse(EntityCountsDto)
  @ExceptionResponse(BadRequestException, { description: "Query params invalid" })
  async sitesCountsGet(@Query() query: EntityCountsQueryDto) {
    return await this.countEntities("sites", query);
  }

  @Get("nurseriesCounts")
  @ApiOperation({
    operationId: "nurseriesCountsGet",
    summary: "Get the total number of nurseries matching the given filters."
  })
  @JsonApiResponse(EntityCountsDto)
  @ExceptionResponse(BadRequestException, { description: "Query params invalid" })
  async nurseriesCountsGet(@Query() query: EntityCountsQueryDto) {
    return await this.countEntities("nurseries", query);
  }

  /**
   * Counts with the same filters and permission scope as the index, using findMany, which does not authorize the
   * rows it returns. The count therefore never fails because of a single row the user can't read.
   */
  private async countEntities(entity: "sites" | "nurseries", query: EntityCountsQueryDto) {
    const processor = this.entitiesService.createEntityProcessor(entity);
    const count = async (filters: Pick<EntityCountsQueryDto, "status" | "updateRequestStatus"> = {}) =>
      (await processor.findMany({ ...query, ...filters, page: { number: 1, size: 1 } })).paginationTotal;
    // With needsAction, also find which needs action groups are present, selecting each of them in turn.
    const needsAction = query.needsAction === true;
    const [total, statusTotals, updateTotal] = await Promise.all([
      count(),
      needsAction
        ? Promise.all(ENTITY_NEEDS_ACTION_STATUSES.map(status => count({ status: [status], updateRequestStatus: [] })))
        : [],
      needsAction ? count({ status: [APPROVED], updateRequestStatus: [...NEEDS_ACTION_UPDATE_REQUEST_STATUSES] }) : 0
    ]);
    const statuses: EntityNeedsActionFilterStatus[] = ENTITY_NEEDS_ACTION_STATUSES.filter(
      (_, index) => statusTotals[index] > 0
    );
    const hasUpdateGroup = updateTotal > 0;
    // Sites and nurseries share the entityCounts resource, so the entity is part of the ID.
    return buildJsonApi(EntityCountsDto).addData(
      `${entity}Counts${getStableRequestQuery(query)}`,
      new EntityCountsDto({
        total,
        needsActionStatuses: needsAction ? (hasUpdateGroup ? [...statuses, APPROVED] : statuses) : null,
        needsActionUpdateRequestStatuses: needsAction
          ? hasUpdateGroup
            ? [...NEEDS_ACTION_UPDATE_REQUEST_STATUSES]
            : []
          : null
      })
    );
  }

  @Get(":entity")
  @ApiOperation({
    operationId: "entityIndex",
    summary: "Get a paginated and filtered list of light entity resources."
  })
  @JsonApiResponse([
    { data: ProjectLightDto, pagination: "number" },
    { data: SiteLightDto, pagination: "number" },
    { data: NurseryLightDto, pagination: "number" },
    { data: ProjectReportLightDto, pagination: "number" },
    { data: NurseryReportLightDto, pagination: "number" },
    { data: SiteReportLightDto, pagination: "number" },
    { data: FinancialReportLightDto, pagination: "number" },
    { data: DisturbanceReportLightDto, pagination: "number" },
    { data: SrpReportLightDto, pagination: "number" }
  ])
  @ExceptionResponse(BadRequestException, { description: "Query params invalid" })
  async entityIndex<T extends EntityModel>(@Param() { entity }: EntityIndexParamsDto, @Query() query: EntityQueryDto) {
    const processor = this.entitiesService.createEntityProcessor<T>(entity);
    const document = buildJsonApi(processor.LIGHT_DTO, { pagination: "number" });
    await processor.addIndex(document, query);
    return document;
  }

  @Get(":entity/reportsMeta")
  @ApiOperation({
    operationId: "entityReportsMetaIndex",
    summary: "Get a paginated and filtered list of report meta for each entity."
  })
  @JsonApiResponse({ data: ProjectReportMetaDto, pagination: "number" })
  @ExceptionResponse(BadRequestException, { description: "Query params invalid" })
  async entityReportsMetaIndex(@Param() { entity }: ReportsMetaParamsDto, @Query() query: ReportsMetaQueryDto) {
    const processor = this.entitiesService.createEntityProcessor(entity);
    const document = buildJsonApi(ProjectReportMetaDto, { pagination: "number" });
    await processor.addReportsMetaIndex(document, query);
    return document;
  }

  @Get(":entity/nurseriesMeta")
  @ApiOperation({
    operationId: "entityNurseriesMetaIndex",
    summary: "Get a paginated and filtered list of projects with nursery meta for the nurseries index."
  })
  @JsonApiResponse({ data: ProjectNurseriesMetaDto, pagination: "number" })
  @ExceptionResponse(BadRequestException, { description: "Query params invalid" })
  async entityNurseriesMetaIndex(@Param() { entity }: NurseriesMetaParamsDto, @Query() query: NurseriesMetaQueryDto) {
    const processor = this.entitiesService.createEntityProcessor(entity);
    const document = buildJsonApi(ProjectNurseriesMetaDto, { pagination: "number" });
    await processor.addNurseriesMetaIndex(document, query);
    return document;
  }

  @Get(":entity/sitesMeta")
  @ApiOperation({
    operationId: "entitySitesMetaIndex",
    summary: "Get a paginated and filtered list of projects with site meta for the sites index."
  })
  @JsonApiResponse({ data: ProjectSitesMetaDto, pagination: "number" })
  @ExceptionResponse(BadRequestException, { description: "Query params invalid" })
  async entitySitesMetaIndex(@Param() { entity }: SitesMetaParamsDto, @Query() query: SitesMetaQueryDto) {
    const processor = this.entitiesService.createEntityProcessor(entity);
    const document = buildJsonApi(ProjectSitesMetaDto, { pagination: "number" });
    await processor.addSitesMetaIndex(document, query);
    return document;
  }

  @Get(":entity/projectsMeta")
  @ApiOperation({
    operationId: "entityProjectsMetaIndex",
    summary: "Get a paginated and filtered list of project meta for the My Projects index."
  })
  @JsonApiResponse({ data: ProjectMetaDto, pagination: "number" })
  @ExceptionResponse(BadRequestException, { description: "Query params invalid" })
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed" })
  async entityProjectsMetaIndex(@Param() { entity }: ProjectsMetaParamsDto, @Query() query: ProjectsMetaQueryDto) {
    const processor = this.entitiesService.createEntityProcessor(entity);
    const document = buildJsonApi(ProjectMetaDto, { pagination: "number" });
    await processor.addProjectsMetaIndex(document, query);
    return document;
  }

  @Get(":entity/projectsMetaFilterOptions")
  @ApiOperation({
    operationId: "entityProjectsMetaFilterOptions",
    summary: "Get the programmes and countries of the projects the My Projects index can list."
  })
  @JsonApiResponse(ProjectMetaFilterOptionsDto)
  @ExceptionResponse(BadRequestException, { description: "Path params invalid" })
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed" })
  async entityProjectsMetaFilterOptions(@Param() { entity }: ProjectsMetaParamsDto) {
    const processor = this.entitiesService.createEntityProcessor(entity);
    return buildJsonApi(ProjectMetaFilterOptionsDto).addData(entity, await processor.getProjectsMetaFilterOptions());
  }

  @Get(":entity/fuzzySearch")
  @ApiOperation({
    operationId: "entityFuzzySearch",
    summary:
      "Search entity names, matching the search text anywhere in the name. Returns up to 10 entities that " +
      "the current user has access to, with the shortest matching names first."
  })
  @JsonApiResponse({ data: EntitySearchResultDto, hasMany: true })
  @ExceptionResponse(BadRequestException, { description: "Query params invalid" })
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed" })
  async entityFuzzySearch(
    @Param() { entity }: EntitySearchParamsDto,
    @Query() { search, projectUuid }: EntitySearchQueryDto
  ) {
    const document = buildJsonApi(EntitySearchResultDto, { forceDataArray: true });
    await this.entitiesService.addFuzzySearchResults(document, entity, search, projectUuid);
    document.addIndex({
      requestPath: `/entities/v3/${entity}/fuzzySearch${getStableRequestQuery({ search, projectUuid })}`
    });
    return document;
  }

  @Get(":entity/exportAll")
  @ApiOperation({
    operationId: "entityExportAll",
    summary: "Export all of a given entity as CSV."
  })
  @JsonApiResponse(FileDownloadDto)
  @ApiResponse({
    status: 200,
    description: "CSV file",
    content: { "text/csv": { schema: { type: "string" } } }
  })
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed" })
  async entityExportAll<T extends EntityModel>(
    @Param() { entity }: EntityIndexParamsDto,
    @Query() { frameworkKey, projectUuid, uuids }: EntityExportQueryDto,
    @Res({ passthrough: true }) response: Response
  ) {
    // if we're some kind of admin and we have a framework key set, the intention is to access the
    // automatically generated reports that are sent to S3.
    if (
      (uuids == null || uuids.length === 0) &&
      CACHED_EXPORT_ENTITY_TYPES.includes(entity) &&
      frameworkKey != null &&
      this.policyService.permissions.find(p => p.startsWith("framework-")) != null
    ) {
      // These reports are generated twice a day and stored in S3
      await this.policyService.authorize("exportAll", ENTITY_MODELS[entity].build({ frameworkKey }));
      const fileName = `all-entity-records/${kebabCase(entity)}-${frameworkKey}.csv`;
      const dto = await this.csvExportService.generateExportDto(fileName);
      return buildJsonApi(FileDownloadDto).addData(`${entity}Export`, dto);
    }

    // Otherwise, we're either an admin accessing an entity type that isn't framework specific, or
    // we're a non-admin trying to get an export of all of the entities of this type we have access
    // to. Either way, it writes directly to the response, and the permissions are checked in
    // the processor.
    const processor = this.entitiesService.createEntityProcessor<T>(entity);
    await processor.exportAll({ target: response, frameworkKey, projectUuid, uuids });
  }

  @Post(":entity/translations")
  @ApiOperation({
    operationId: "entityPushTranslations",
    summary: "Push translations to Transifex for a translatable entity (no UUID, e.g. localizationKeys)"
  })
  @JsonApiResponse(DelayedJobDto)
  @ExceptionResponse(UnauthorizedException, { description: "Entity translation not allowed." })
  @ExceptionResponse(BadRequestException, { description: "Entity type is not translatable." })
  @ExceptionResponse(NotFoundException, { description: "Entity not found." })
  async entityPushTranslations(@Param() { entity }: TranslatableEntityParamsDto) {
    return await this.queueEntityPushTranslations(entity);
  }

  @Post(":entity/:uuid/translations")
  @ApiOperation({
    operationId: "entityPushTranslationsByUuid",
    summary: "Push translations to Transifex for a translatable entity by UUID"
  })
  @JsonApiResponse(DelayedJobDto)
  @ExceptionResponse(UnauthorizedException, { description: "Entity translation not allowed." })
  @ExceptionResponse(BadRequestException, { description: "Entity type is not translatable." })
  @ExceptionResponse(NotFoundException, { description: "Entity not found." })
  async entityPushTranslationsByUuid(@Param() { entity, uuid }: TranslatableEntityParamsDto) {
    return await this.queueEntityPushTranslations(entity, uuid);
  }

  @Get(":entity/translations")
  @ApiOperation({
    operationId: "entityPullTranslations",
    summary: "Pull translations from Transifex for a translatable entity (no UUID, e.g. localizationKeys)"
  })
  @JsonApiResponse(FormTranslationDto)
  @ExceptionResponse(UnauthorizedException, { description: "Entity translation not allowed." })
  @ExceptionResponse(BadRequestException, { description: "Entity type is not translatable." })
  @ExceptionResponse(NotFoundException, { description: "Entity not found." })
  async entityPullTranslations(@Param() { entity }: TranslatableEntityParamsDto) {
    return await this.pullEntityTranslations(entity, undefined);
  }

  @Get(":entity/:uuid/translations")
  @ApiOperation({
    operationId: "entityPullTranslationsByUuid",
    summary: "Pull translations from Transifex for a translatable entity by UUID"
  })
  @JsonApiResponse(FormTranslationDto)
  @ExceptionResponse(UnauthorizedException, { description: "Entity translation not allowed." })
  @ExceptionResponse(BadRequestException, { description: "Entity type is not translatable." })
  @ExceptionResponse(NotFoundException, { description: "Entity not found." })
  async entityPullTranslationsByUuid(@Param() { entity, uuid }: TranslatableEntityParamsDto) {
    return await this.pullEntityTranslations(entity, uuid);
  }

  private async queueEntityPushTranslations(entity: TranslatableEntityParamsDto["entity"], uuid?: string | null) {
    const {
      uuid: entityUuid,
      i18nLabels,
      entityType,
      entityName
    } = await this.entityTranslationsService.authorizeAndGetPushContext(entity, uuid);
    return await EntityServiceDelayedJobsProcessor.queuePushTranslations(this.exportQueue, entityUuid, i18nLabels, {
      entity_type: entityType,
      entity_name: entityName
    });
  }

  private async pullEntityTranslations(entity: TranslatableEntityParamsDto["entity"], uuid: string | null | undefined) {
    const i18nItemIds = await this.entityTranslationsService.pullTranslations(entity, uuid);
    return this.localizationService.addTranslationDto(
      buildJsonApi<FormTranslationDto>(FormTranslationDto),
      uuid ?? entity,
      i18nItemIds
    );
  }

  @Get(":entity/:uuid")
  @ApiOperation({
    operationId: "entityGet",
    summary: "Get a single full entity resource by UUID"
  })
  @JsonApiResponse([
    ProjectFullDto,
    SiteFullDto,
    NurseryFullDto,
    NurseryFullDto,
    ProjectReportFullDto,
    NurseryReportFullDto,
    SiteReportFullDto,
    FinancialReportFullDto,
    DisturbanceReportFullDto,
    SrpReportFullDto
  ])
  @ExceptionResponse(UnauthorizedException, {
    description: "Authentication failed, or resource unavailable to current user."
  })
  @ExceptionResponse(NotFoundException, { description: "Resource not found." })
  async entityGet<T extends EntityModel>(@Param() { entity, uuid }: SpecificEntityDto) {
    const processor = this.entitiesService.createEntityProcessor<T>(entity);
    const model = await processor.findOne(uuid);
    if (model == null) throw new NotFoundException();

    await this.policyService.authorize("read", model);

    const { id, dto } = await processor.getFullDto(model);
    return buildJsonApi(processor.FULL_DTO).addData(id, dto);
  }

  @Get(":entity/:uuid/exportAssets")
  @ApiOperation({
    operationId: "entityAssetGet",
    summary: "Get all assets associated with a given entity in a zip file"
  })
  @JsonApiResponse([FileDownloadDto, DelayedJobDto])
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed" })
  async entityAssetGet<T extends EntityModel>(@Param() { entity, uuid }: SpecificEntityDto) {
    if (!ASSET_EXPORT_ENTITIES.includes(entity)) {
      throw new BadRequestException(`Unsupported direct asset export entity type: ${entity})`);
    }

    const processor = this.entitiesService.createEntityProcessor<T>(entity);
    const model = (await processor.findOne(uuid)) as AssetExportEntity | null;
    if (model == null) throw new NotFoundException();

    await this.policyService.authorize("read", model);

    const entityName = getAssetExportEntityName(model, await this.entitiesService.localizeText("Unnamed"));
    const jobName = await this.entitiesService.localizeText("Generating Asset .zip");
    return await EntityServiceDelayedJobsProcessor.queueMediaExport(
      this.exportQueue,
      entity,
      uuid,
      entityName,
      jobName
    );
  }

  @Get(":entity/:uuid/export")
  @ApiOperation({
    operationId: "entityExport",
    summary: "Export a given entity as CSV or ZIP archive."
  })
  @JsonApiResponse([FileDownloadDto, DelayedJobDto])
  @ApiResponse({
    status: 200,
    description: "CSV file",
    content: { "text/csv": { schema: { type: "string" } } }
  })
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed" })
  async entityExport<T extends EntityModel>(
    @Param() { entity, uuid }: SpecificEntityDto,
    @Res({ passthrough: true }) response: Response
  ) {
    // All of our entity types generate quickly enough to do right on the response except for projects.
    // It just includes too much and needs to go to a delayed job.
    if (entity === "projects") {
      const project = await Project.findOne({
        where: { uuid },
        attributes: ["id", "organisationId", "frameworkKey", "name"]
      });
      if (project == null) throw new NotFoundException();
      if (project.frameworkKey == null) throw new InternalServerErrorException("Cannot export without a framework key");
      await this.policyService.authorize("read", project);

      return await EntityServiceDelayedJobsProcessor.queueProjectExport(this.exportQueue, uuid, project.name ?? "");
    }

    const processor = this.entitiesService.createEntityProcessor<T>(entity);
    await processor.export(uuid, response);
  }

  @Delete(":entity/:uuid")
  @ApiOperation({
    operationId: "entityDelete",
    summary:
      "Soft delete entity resource by UUID. For non-admins / project managers, only entities with " +
      '"draft" status may be deleted. Additionally, reports may only be deleted by admins.'
  })
  @JsonApiDeletedResponse([getDtoType(ProjectFullDto), getDtoType(SiteFullDto)], {
    description: "Associated entity was deleted"
  })
  @ExceptionResponse(UnauthorizedException, {
    description: "Authentication failed, or resource unavailable to current user."
  })
  @ExceptionResponse(NotFoundException, { description: "Resource not found." })
  async entityDelete<T extends EntityModel>(@Param() { entity, uuid }: SpecificEntityDto) {
    const processor = this.entitiesService.createEntityProcessor<T>(entity);
    const model = await processor.findOne(uuid);
    if (model == null) throw new NotFoundException();

    await this.policyService.authorize("delete", model);

    await processor.delete(model);

    return buildDeletedResponse(getDtoType(processor.FULL_DTO), model.uuid);
  }

  @Patch(":entity/:uuid")
  @ApiOperation({
    operationId: "entityUpdate",
    summary: "Update various supported entity fields directly. Typically used for status transitions"
  })
  @ExceptionResponse(UnauthorizedException, {
    description: "Authentication failed, or resource unavailable to current user."
  })
  @ExceptionResponse(NotFoundException, { description: "Resource not found." })
  @ExceptionResponse(BadRequestException, { description: "Request params are malformed." })
  async entityUpdate<T extends EntityModel>(
    @Param() { entity, uuid }: SpecificEntityDto,
    @Body() updatePayload: EntityUpdateBody
  ) {
    // The structure of the EntityUpdateBody ensures that the `type` field in the body controls
    // which update body is used for validation, but it doesn't make sure that the body of the
    // request matches the type in the URL path.
    if (entity !== updatePayload.data.type) {
      throw new BadRequestException("Entity type in path and payload do not match");
    }
    if (uuid !== updatePayload.data.id) {
      throw new BadRequestException("Entity id in path and payload do not match");
    }

    const processor = this.entitiesService.createEntityProcessor<T>(entity);
    const model = await processor.findOne(uuid);
    if (model == null) throw new NotFoundException();

    await this.policyService.authorize("update", model);

    await processor.update(model, updatePayload.data.attributes);

    const { id, dto } = await processor.getFullDto(model);
    return buildJsonApi(processor.FULL_DTO).addData(id, dto);
  }

  @Post(":entity")
  @ApiOperation({
    operationId: "entityCreate",
    summary: "Create a new entity resource"
  })
  @JsonApiResponse([DisturbanceReportFullDto])
  @ExceptionResponse(UnauthorizedException, {
    description: "Authentication failed, or resource unavailable to current user."
  })
  @ExceptionResponse(BadRequestException, { description: "Request params are malformed." })
  async entityCreate<T extends EntityModel>(
    @Param() { entity }: EntityIndexParamsDto,
    @Body() createPayload: EntityCreateBody
  ) {
    if (entity !== createPayload.data.type) {
      throw new BadRequestException("Entity type in path and payload do not match");
    }

    const processor = this.entitiesService.createEntityProcessor<T>(entity);
    const model = await processor.create(createPayload.data.attributes);
    const { id, dto } = await processor.getFullDto(model);
    return buildJsonApi(processor.FULL_DTO).addData(id, dto);
  }
}
