import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { EntitiesController } from "./entities.controller";
import { EntitiesService } from "./entities.service";
import { Test, TestingModule } from "@nestjs/testing";
import { EntityProcessor } from "./processors/entity-processor";
import { ProjectFullDto, ProjectLightDto } from "./dto/project.dto";
import { DelayedJob, Project } from "@terramatch-microservices/database/entities";
import { PolicyService } from "@terramatch-microservices/common";
import { ProjectFactory, ProjectReportFactory } from "@terramatch-microservices/database/factories";
import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  NotImplementedException,
  UnauthorizedException
} from "@nestjs/common";
import { EntityQueryDto } from "./dto/entity-query.dto";
import { faker } from "@faker-js/faker";
import { EntityUpdateData } from "./dto/entity-update.dto";
import { mockUserContext, serialize } from "@terramatch-microservices/common/util/testing";
import { Response } from "express";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { Resource, ResourceBuilder } from "@terramatch-microservices/common/util";
import { FileDownloadDto } from "@terramatch-microservices/common/dto/file-download.dto";
import { getQueueToken } from "@nestjs/bullmq";
import {
  ENTITY_SERVICE_EXPORT_QUEUE,
  MEDIA_EXPORT,
  PROJECT_EXPORT,
  PUSH_TRANSLATIONS
} from "../jobs/entity-service-delayed-jobs.processor";
import { Queue } from "bullmq";
import { EntityTranslationsService } from "./entity-translations.service";
import { LocalizationService } from "@terramatch-microservices/common/localization/localization.service";
import { ReportCountsQueryDto, ReportsMetaQueryDto } from "./dto/report-counts-query.dto";
import { ProjectMetaFilterOptionsDto, ProjectsMetaQueryDto } from "./dto/project-meta.dto";

export class StubProcessor extends EntityProcessor<Project, ProjectLightDto, ProjectFullDto, EntityUpdateData> {
  LIGHT_DTO = ProjectLightDto;
  FULL_DTO = ProjectFullDto;

  findOne = jest.fn(() => Promise.resolve<Project | null>(null));
  findMany = jest.fn(() => Promise.resolve({ models: [], paginationTotal: 0 }));
  getFullDto = jest.fn(() =>
    Promise.resolve({
      id: "uuid",
      dto: new ProjectFullDto(new Project(), {} as ConstructorParameters<typeof ProjectFullDto>[1])
    })
  );
  getLightDto = jest.fn(() => Promise.resolve({ id: faker.string.uuid(), dto: new ProjectLightDto() }));
  delete = jest.fn(() => Promise.resolve());
  update = jest.fn(() => Promise.resolve());
  create = jest.fn(() => Promise.resolve(new Project()));
  export = jest.fn(() => Promise.resolve());
  exportAll = jest.fn(() => Promise.resolve());
  exportMedia = jest.fn(() => Promise.resolve());
}

describe("EntitiesController", () => {
  let module: TestingModule;
  let controller: EntitiesController;
  let processor: StubProcessor;

  const entitiesService = (): DeepMocked<EntitiesService> => module.get(EntitiesService);
  const policyService = () => module.get(PolicyService);
  const csvExportService = (): DeepMocked<CsvExportService> => module.get(CsvExportService);
  const exportQueue = (): DeepMocked<Queue> => module.get(getQueueToken(ENTITY_SERVICE_EXPORT_QUEUE));
  const entityTranslationsService = (): DeepMocked<EntityTranslationsService> => module.get(EntityTranslationsService);
  const localizationService = (): DeepMocked<LocalizationService> => module.get(LocalizationService);

  beforeEach(async () => {
    module = await Test.createTestingModule({
      controllers: [EntitiesController],
      providers: [
        PolicyService,
        { provide: EntitiesService, useValue: createMock<EntitiesService>() },
        { provide: CsvExportService, useValue: createMock<CsvExportService>() },
        { provide: EntityTranslationsService, useValue: createMock<EntityTranslationsService>() },
        { provide: LocalizationService, useValue: createMock<LocalizationService>() },
        { provide: getQueueToken(ENTITY_SERVICE_EXPORT_QUEUE), useValue: createMock<Queue>() }
      ]
    }).compile();

    controller = module.get(EntitiesController);
    processor = new StubProcessor(entitiesService(), "projects");
    entitiesService().createEntityProcessor.mockImplementation(() => processor);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("entityIndex", () => {
    it("should call findMany", async () => {
      mockUserContext({ permissions: ["projects-read"] });
      const query = { page: { number: 2 }, sort: { field: "name" }, status: "approved" } as EntityQueryDto;
      await controller.entityIndex({ entity: "projects" }, query);
      expect(processor.findMany).toHaveBeenCalledWith(query);
    });

    it("should add DTOs to the document", async () => {
      const projects = await ProjectFactory.createMany(2);
      // @ts-expect-error stub processor type issues
      processor.findMany.mockResolvedValue({ models: projects, paginationTotal: 2 });
      jest.spyOn(policyService(), "authorize").mockResolvedValue();

      const result = serialize(await controller.entityIndex({ entity: "projects" }, {} as EntityQueryDto));
      expect(processor.getLightDto).toHaveBeenCalledTimes(2);
      expect(result.meta.indices?.[0]?.pageNumber).toBe(1);
      expect(result.meta.indices?.[0]?.total).toBe(2);
      expect(result.meta.resourceType).toBe("projects");
    });
  });

  describe("reportCountsGet", () => {
    it("returns the total from the service", async () => {
      entitiesService().countReports.mockResolvedValue(42);
      const reportingPeriods = [{ dueYear: 2025, dueMonth: 6 }];
      entitiesService().reportingPeriods.mockResolvedValue(reportingPeriods);
      entitiesService().needsActionReportFilters.mockResolvedValue({
        statuses: ["due", "approved"],
        updateRequestStatuses: ["information-required"]
      });
      const query = { statuses: ["due"], needsAction: true } as ReportCountsQueryDto;
      const result = serialize(await controller.reportCountsGet(query));
      expect(entitiesService().countReports).toHaveBeenCalledWith(query);
      expect(entitiesService().reportingPeriods).toHaveBeenCalledWith(query);
      expect(entitiesService().needsActionReportFilters).toHaveBeenCalledWith(query);
      expect(result.data).toEqual({
        id: "?needsAction=true&statuses%5B0%5D=due",
        type: "reportCounts",
        attributes: {
          totalReports: 42,
          reportingPeriods,
          needsActionStatuses: ["due", "approved"],
          needsActionUpdateRequestStatuses: ["information-required"]
        }
      });
    });
  });

  describe("sitesCountsGet", () => {
    it("returns the total, with an ID that is tied to the requested filters", async () => {
      processor.findMany.mockResolvedValue({ models: [], paginationTotal: 729 });
      const query = { status: ["draft", "approved"] };
      const result = serialize(await controller.sitesCountsGet(query));
      expect(entitiesService().createEntityProcessor).toHaveBeenCalledWith("sites");
      expect(processor.findMany).toHaveBeenCalledWith({ ...query, page: { number: 1, size: 1 } });
      expect(result.data).toEqual({
        id: "sitesCounts?status%5B0%5D=approved&status%5B1%5D=draft",
        type: "entityCounts",
        attributes: { total: 729, needsActionStatuses: null, needsActionUpdateRequestStatuses: null }
      });
    });

    it("lists the needs action statuses that are present with needsAction", async () => {
      processor.findMany
        .mockResolvedValueOnce({ models: [], paginationTotal: 5 })
        .mockResolvedValueOnce({ models: [], paginationTotal: 3 })
        .mockResolvedValueOnce({ models: [], paginationTotal: 0 })
        .mockResolvedValueOnce({ models: [], paginationTotal: 2 });
      const query = { status: ["draft", "information-required"], needsAction: true };
      const result = serialize(await controller.sitesCountsGet(query));
      expect(processor.findMany).toHaveBeenCalledWith({
        ...query,
        status: ["draft"],
        updateRequestStatus: [],
        page: { number: 1, size: 1 }
      });
      expect(processor.findMany).toHaveBeenCalledWith({
        ...query,
        status: ["information-required"],
        updateRequestStatus: [],
        page: { number: 1, size: 1 }
      });
      expect(processor.findMany).toHaveBeenCalledWith({
        ...query,
        status: ["approved"],
        updateRequestStatus: ["information-required"],
        page: { number: 1, size: 1 }
      });
      expect(result.data).toMatchObject({
        attributes: {
          total: 5,
          needsActionStatuses: ["draft", "approved"],
          needsActionUpdateRequestStatuses: ["information-required"]
        }
      });
    });
  });

  describe("nurseriesCountsGet", () => {
    it("returns the total for the nurseries entity, with an ID that differs from the sites one for the same filters", async () => {
      processor.findMany.mockResolvedValue({ models: [], paginationTotal: 12 });
      const result = serialize(await controller.nurseriesCountsGet({ status: ["draft", "approved"] }));
      expect(entitiesService().createEntityProcessor).toHaveBeenCalledWith("nurseries");
      expect(result.data).toEqual({
        id: "nurseriesCounts?status%5B0%5D=approved&status%5B1%5D=draft",
        type: "entityCounts",
        attributes: { total: 12, needsActionStatuses: null, needsActionUpdateRequestStatuses: null }
      });
    });
  });

  describe("entityReportsMetaIndex", () => {
    it("should add the reports meta index to the document", async () => {
      const addReportsMetaIndex = jest.spyOn(processor, "addReportsMetaIndex").mockResolvedValue();
      const query: ReportsMetaQueryDto = { page: { number: 2 }, statuses: ["approved"] };
      const result = serialize(await controller.entityReportsMetaIndex({ entity: "projects" }, query));
      expect(addReportsMetaIndex).toHaveBeenCalledWith(expect.anything(), query);
      expect(result.meta.resourceType).toBe("projectReportsMetas");
    });
  });

  describe("entityProjectsMetaIndex", () => {
    it("should return the projects meta index document", async () => {
      const addProjectsMetaIndex = jest.spyOn(processor, "addProjectsMetaIndex").mockResolvedValue();
      const query: ProjectsMetaQueryDto = { page: { number: 2 }, status: ["approved"] };
      const result = serialize(await controller.entityProjectsMetaIndex({ entity: "projects" }, query));
      expect(addProjectsMetaIndex).toHaveBeenCalledWith(expect.anything(), query);
      expect(result.meta.resourceType).toBe("projectMetas");
    });
  });

  describe("entityProjectsMetaFilterOptions", () => {
    it("should return the filter options resource", async () => {
      const options = new ProjectMetaFilterOptionsDto({ frameworkKeys: ["ppc"], countries: ["KEN"] });
      jest.spyOn(processor, "getProjectsMetaFilterOptions").mockResolvedValue(options);
      const result = serialize(await controller.entityProjectsMetaFilterOptions({ entity: "projects" }));
      expect(result.data).toMatchObject({ type: "projectMetaFilterOptions", id: "projects", attributes: options });
    });
  });

  describe("entityFuzzySearch", () => {
    it("should add the search results to the document", async () => {
      entitiesService().addFuzzySearchResults.mockResolvedValue();
      const result = serialize(await controller.entityFuzzySearch({ entity: "sites" }, { search: "fore" }));
      expect(entitiesService().addFuzzySearchResults).toHaveBeenCalledWith(
        expect.anything(),
        "sites",
        "fore",
        undefined
      );
      expect(result.meta.resourceType).toBe("entitySearchResults");
    });

    it("should pass the project to limit the search results", async () => {
      entitiesService().addFuzzySearchResults.mockResolvedValue();
      const projectUuid = "7d1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b";
      await controller.entityFuzzySearch({ entity: "sites" }, { search: "fore", projectUuid });
      expect(entitiesService().addFuzzySearchResults).toHaveBeenCalledWith(
        expect.anything(),
        "sites",
        "fore",
        projectUuid
      );
    });
  });

  describe("entityExportAll", () => {
    it("should throw an error if the policy does not authorize", async () => {
      jest.spyOn(policyService(), "authorize").mockRejectedValue(new UnauthorizedException());
      await expect(
        controller.entityExportAll({ entity: "projects" }, { frameworkKey: "ppc" }, {} as Response)
      ).rejects.toThrow(UnauthorizedException);
    });

    it("should call exportAll on the processor", async () => {
      const target = {} as Response;
      await controller.entityExportAll({ entity: "projects" }, {}, target);
      expect(processor.exportAll).toHaveBeenCalledWith({
        target,
        frameworkKey: undefined,
        projectUuid: undefined,
        uuids: undefined
      });
    });

    it("should pass uuids to exportAll", async () => {
      const target = {} as Response;
      const uuids = ["uuid-1", "uuid-2"];
      await controller.entityExportAll({ entity: "siteReports" }, { uuids }, target);
      expect(processor.exportAll).toHaveBeenCalledWith({
        target,
        frameworkKey: undefined,
        projectUuid: undefined,
        uuids
      });
    });

    it("should return a presigned url", async () => {
      mockUserContext({ userId: 123, permissions: ["framework-ppc"] });
      csvExportService().generateExportDto.mockResolvedValue(new FileDownloadDto("fake-url"));
      const result = serialize(
        (await controller.entityExportAll(
          { entity: "projects" },
          { frameworkKey: "ppc" },
          {} as Response
        )) as ResourceBuilder
      );
      expect(csvExportService().generateExportDto).toHaveBeenCalledTimes(1);
      expect((result.data as Resource).type).toEqual("fileDownloads");
      expect((result.data as Resource).id).toEqual("projectsExport");
      expect((result.data as Resource).attributes.url).toEqual("fake-url");
    });
  });

  describe("entityGet", () => {
    it("should call findMany", async () => {
      await expect(controller.entityGet({ entity: "projects", uuid: "asdf" })).rejects.toThrow(NotFoundException);
      expect(processor.findOne).toHaveBeenCalledWith("asdf");
    });

    it("should throw an error if the policy does not authorize", async () => {
      processor.findOne.mockResolvedValue(new Project());
      jest.spyOn(policyService(), "authorize").mockRejectedValue(new UnauthorizedException());
      await expect(controller.entityGet({ entity: "projects", uuid: "asdf" })).rejects.toThrow(UnauthorizedException);
    });

    it("should add the DTO to the document", async () => {
      const project = await ProjectFactory.create();
      processor.findOne.mockResolvedValue(project);
      jest.spyOn(policyService(), "authorize").mockResolvedValue();
      const result = serialize(await controller.entityGet({ entity: "projects", uuid: "asdf" }));
      expect(processor.getFullDto).toHaveBeenCalledWith(project);
      expect(result.meta.resourceType).toBe("projects");
    });
  });

  describe("entityExport", () => {
    describe("projects", () => {
      it("should throw if the project is missing", async () => {
        processor.findOne.mockResolvedValue(null);
        await expect(controller.entityExport({ entity: "projects", uuid: "asdf" }, {} as Response)).rejects.toThrow(
          NotFoundException
        );
      });

      it("should throw an internal error if the framework is missing", async () => {
        const { uuid } = await ProjectFactory.create({ frameworkKey: null });
        await expect(controller.entityExport({ entity: "projects", uuid }, {} as Response)).rejects.toThrow(
          InternalServerErrorException
        );
      });

      it("should queue the project export", async () => {
        const authSpy = jest.spyOn(policyService(), "authorize").mockResolvedValue();
        const { id, uuid, name } = await ProjectFactory.create();

        const result = serialize(
          (await controller.entityExport({ entity: "projects", uuid }, {} as Response)) as ResourceBuilder
        );
        expect(authSpy).toHaveBeenCalledWith("read", expect.objectContaining({ id }));
        const data = result.data as Resource;
        expect(data.type).toEqual("delayedJobs");
        const job = await DelayedJob.findOne({ where: { uuid: data.id } });
        expect(job).toBeDefined();
        expect(exportQueue().add).toHaveBeenCalledWith(PROJECT_EXPORT, {
          delayedJobId: job?.id,
          projectUuid: uuid,
          projectName: name
        });
      });
    });

    describe("other entities", () => {
      it("should call export on the processor", async () => {
        const response = {} as Response;
        await controller.entityExport({ entity: "sites", uuid: "fake-uuid" }, response);
        expect(processor.export).toHaveBeenCalledWith("fake-uuid", response);
      });
    });
  });

  describe("entityAssetGet", () => {
    it("throws if the entity type is not supported", async () => {
      await expect(controller.entityAssetGet({ entity: "financialReports", uuid: "fake-uuid" })).rejects.toThrow(
        "Unsupported direct asset export entity type: financialReports"
      );
    });

    it("throws if the entity is not found", async () => {
      await expect(controller.entityAssetGet({ entity: "sites", uuid: "fake-uuid" })).rejects.toThrow(
        NotFoundException
      );
    });

    it("queues the asset export task", async () => {
      const authSpy = jest.spyOn(policyService(), "authorize").mockResolvedValue();
      const project = await ProjectFactory.create();
      const { id, uuid, name } = project;
      processor.findOne.mockResolvedValue(project);
      entitiesService().localizeText.mockResolvedValue("Job Title");

      const result = serialize((await controller.entityAssetGet({ entity: "projects", uuid })) as ResourceBuilder);
      expect(authSpy).toHaveBeenCalledWith("read", expect.objectContaining({ id }));
      const data = result.data as Resource;
      expect(data.type).toEqual("delayedJobs");
      const job = await DelayedJob.findOne({ where: { uuid: data.id } });
      expect(job).toBeDefined();
      expect(job?.name).toEqual("Job Title");
      expect(job?.metadata).toMatchObject({
        entity_type: "projects",
        entity_name: name
      });
      expect(exportQueue().add).toHaveBeenCalledWith(MEDIA_EXPORT, {
        delayedJobId: job?.id,
        entityType: "projects",
        entityUuid: uuid,
        entityName: name,
        totalContent: 0
      });
    });

    it("queues the asset export task for reports", async () => {
      const authSpy = jest.spyOn(policyService(), "authorize").mockResolvedValue();
      const report = await ProjectReportFactory.create({ title: "Report Assets" });
      const { id, uuid, title } = report;
      processor.findOne.mockResolvedValue(report as never);
      entitiesService().localizeText.mockResolvedValue("Job Title");

      const result = serialize(
        (await controller.entityAssetGet({ entity: "projectReports", uuid })) as ResourceBuilder
      );
      expect(authSpy).toHaveBeenCalledWith("read", expect.objectContaining({ id }));
      const data = result.data as Resource;
      expect(data.type).toEqual("delayedJobs");
      const job = await DelayedJob.findOne({ where: { uuid: data.id } });
      expect(job).toBeDefined();
      expect(job?.metadata).toMatchObject({
        entity_type: "projectReports",
        entity_name: title
      });
      expect(exportQueue().add).toHaveBeenCalledWith(MEDIA_EXPORT, {
        delayedJobId: job?.id,
        entityType: "projectReports",
        entityUuid: uuid,
        entityName: title,
        totalContent: 0
      });
    });
  });

  describe("entityDelete", () => {
    it("should call findOne", async () => {
      await expect(controller.entityDelete({ entity: "projects", uuid: "asdf" })).rejects.toThrow(NotFoundException);
      expect(processor.findOne).toHaveBeenCalledWith("asdf");
    });

    it("should throw if the policy does not authorize", async () => {
      processor.findOne.mockResolvedValue(new Project());
      jest.spyOn(policyService(), "authorize").mockRejectedValue(new UnauthorizedException());
      await expect(controller.entityDelete({ entity: "projects", uuid: "asdf" })).rejects.toThrow(
        UnauthorizedException
      );
    });

    it("should call delete on the processor", async () => {
      const project = await ProjectFactory.create();
      processor.findOne.mockResolvedValue(project);
      jest.spyOn(policyService(), "authorize").mockResolvedValue();
      const result = serialize(await controller.entityDelete({ entity: "projects", uuid: project.uuid }));
      expect(processor.delete).toHaveBeenCalledWith(project);
      expect(result.meta.resourceType).toBe("projects");
      expect(result.meta.resourceIds).toStrictEqual([project.uuid]);
      expect(result.data).toBeUndefined();
    });
  });

  describe("entityUpdate", () => {
    it("should throw if the entity payload type does not match the path type", async () => {
      await expect(
        controller.entityUpdate(
          { entity: "sites", uuid: "asdf" },
          { data: { type: "projects", id: "asdf", attributes: {} } }
        )
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw if the entity payload id does not match the path uuid", async () => {
      await expect(
        controller.entityUpdate(
          { entity: "projects", uuid: "asdf" },
          { data: { type: "projects", id: "qwerty", attributes: {} } }
        )
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw if the model is not found", async () => {
      jest.spyOn(processor, "findOne").mockResolvedValue(null);
      await expect(
        controller.entityUpdate(
          { entity: "projects", uuid: "asdf" },
          { data: { type: "projects", id: "asdf", attributes: {} } }
        )
      ).rejects.toThrow(NotFoundException);
    });

    it("authorizes access to the model", async () => {
      const project = await ProjectFactory.create();
      processor.findOne.mockResolvedValue(project);
      const { id, uuid } = project;
      const authorizeSpy = jest.spyOn(policyService(), "authorize").mockRejectedValueOnce(new UnauthorizedException());
      await expect(
        controller.entityUpdate({ entity: "projects", uuid }, { data: { type: "projects", id: uuid, attributes: {} } })
      ).rejects.toThrow(UnauthorizedException);

      authorizeSpy.mockReset();
      authorizeSpy.mockResolvedValueOnce(undefined);
      await controller.entityUpdate(
        { entity: "projects", uuid },
        { data: { type: "projects", id: uuid, attributes: {} } }
      );
      expect(authorizeSpy).toHaveBeenCalledWith("update", expect.objectContaining({ id, uuid }));
    });

    it("calls update on the processor and creates the DTO", async () => {
      const project = await ProjectFactory.create();
      processor.findOne.mockResolvedValue(project);
      const { uuid } = project;
      jest.spyOn(policyService(), "authorize").mockResolvedValueOnce(undefined);
      const attributes = { status: "approved", feedback: "foo" } as const;
      await controller.entityUpdate({ entity: "projects", uuid }, { data: { type: "projects", id: uuid, attributes } });

      expect(processor.update).toHaveBeenCalledWith(project, attributes);
      expect(processor.getFullDto).toHaveBeenCalledWith(project);
    });
  });

  describe("entityCreate", () => {
    it("should throw if the entity payload type does not match the path type", async () => {
      await expect(
        controller.entityCreate(
          { entity: "sites" },
          {
            data: {
              type: "disturbanceReports",
              attributes: { parentUuid: "123e4567-e89b-12d3-a456-426614174000" }
            }
          }
        )
      ).rejects.toThrow(BadRequestException);
    });

    it("should call create on the processor and return the created entity", async () => {
      const project = await ProjectFactory.create();
      processor.create.mockResolvedValue(project);
      const attributes = { parentUuid: "123e4567-e89b-12d3-a456-426614174000" };

      const result = serialize(
        await controller.entityCreate({ entity: "projects" }, { data: { type: "projects", attributes } })
      );

      expect(processor.create).toHaveBeenCalledWith(attributes);
      expect(processor.getFullDto).toHaveBeenCalledWith(project);
      expect(result.meta.resourceType).toBe("projects");
    });
  });

  describe("entityPushTranslations", () => {
    it("queues a delayed job to push translations without uuid", async () => {
      const labels = ["label-1", "label-2"];
      entityTranslationsService().authorizeAndGetPushContext.mockResolvedValue({
        uuid: "localizationKeys",
        i18nLabels: labels,
        entityType: "localizationKeys",
        entityName: "localizationKeys"
      });
      const delayedJob = { id: 42, uuid: "job-uuid" } as DelayedJob;
      jest.spyOn(DelayedJob, "create").mockResolvedValue(delayedJob);

      await controller.entityPushTranslations({ entity: "localizationKeys" });

      expect(entityTranslationsService().authorizeAndGetPushContext).toHaveBeenCalledWith(
        "localizationKeys",
        undefined
      );
      expect(exportQueue().add).toHaveBeenCalledWith(PUSH_TRANSLATIONS, {
        delayedJobId: 42,
        uuid: "localizationKeys",
        i18nLabels: labels
      });
    });

    it("queues a delayed job to push translations by uuid", async () => {
      const uuid = faker.string.uuid();
      const labels = ["label-1", "label-2"];
      entityTranslationsService().authorizeAndGetPushContext.mockResolvedValue({
        uuid,
        i18nLabels: labels,
        entityType: "forms",
        entityName: "Form Title"
      });
      const delayedJob = { id: 42, uuid: "job-uuid" } as DelayedJob;
      jest.spyOn(DelayedJob, "create").mockResolvedValue(delayedJob);

      await controller.entityPushTranslationsByUuid({ entity: "forms", uuid });

      expect(entityTranslationsService().authorizeAndGetPushContext).toHaveBeenCalledWith("forms", uuid);
      expect(exportQueue().add).toHaveBeenCalledWith(PUSH_TRANSLATIONS, {
        delayedJobId: 42,
        uuid,
        i18nLabels: labels
      });
    });
  });

  describe("entityPullTranslations", () => {
    it("delegates to the translations service without uuid", async () => {
      entityTranslationsService().pullTranslations.mockResolvedValue([1, 2]);
      localizationService().addTranslationDto.mockImplementation(document => document);

      await controller.entityPullTranslations({ entity: "localizationKeys" });

      expect(entityTranslationsService().pullTranslations).toHaveBeenCalledWith("localizationKeys", undefined);
      expect(localizationService().addTranslationDto).toHaveBeenCalled();
    });

    it("delegates to the translations service by uuid", async () => {
      const uuid = faker.string.uuid();
      entityTranslationsService().pullTranslations.mockRejectedValue(
        new NotImplementedException("Entity translation pull is not implemented yet")
      );

      await expect(controller.entityPullTranslationsByUuid({ entity: "forms", uuid })).rejects.toThrow(
        NotImplementedException
      );
      expect(entityTranslationsService().pullTranslations).toHaveBeenCalledWith("forms", uuid);
      expect(localizationService().addTranslationDto).not.toHaveBeenCalled();
    });
  });
});
