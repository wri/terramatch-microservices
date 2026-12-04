/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { SitePolygonsController } from "./site-polygons.controller";
import { SitePolygonsService } from "./site-polygons.service";
import { SitePolygonCreationService } from "./site-polygon-creation.service";
import { SitePolygonVersioningService } from "./site-polygon-versioning.service";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { Test } from "@nestjs/testing";
import { PolicyService } from "@terramatch-microservices/common";
import { BadRequestException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import {
  buildDelayedJobResponse,
  buildJsonApi,
  getStableRequestQuery,
  Resource
} from "@terramatch-microservices/common/util";
import { SitePolygon, User } from "@terramatch-microservices/database/entities";
import { SitePolygonFactory, UserFactory } from "@terramatch-microservices/database/factories";
import { SitePolygonBulkUpdateBodyDto } from "./dto/site-polygon-update.dto";
import type { SitePolygonBulkDeleteBodyDto } from "./dto/site-polygon-bulk-delete.dto";
import { CreateSitePolygonJsonApiRequestDto } from "./dto/create-site-polygon-request.dto";
import { Sequelize, Transaction } from "sequelize";
import { SitePolygonFullDto, SitePolygonLightDto } from "./dto/site-polygon.dto";
import { LandscapeSlug } from "@terramatch-microservices/database/types/landscapeGeometry";
import { serialize } from "@terramatch-microservices/common/util/testing";
import { PolygonGeometryCreationService } from "./polygon-geometry-creation.service";
import { DuplicateGeometryValidator } from "../validations/validators/duplicate-geometry.validator";
import { GeometryFileProcessingService } from "./geometry-file-processing.service";
import { getQueueToken } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { Site, DelayedJob } from "@terramatch-microservices/database/entities";
import { SiteFactory } from "@terramatch-microservices/database/factories";
import { GeometryUploadRequestDto } from "./dto/geometry-upload.dto";
import { FeatureCollection, Polygon } from "geojson";
import { Job } from "bullmq";
import { VersionUpdateBody } from "./dto/version-update.dto";
import { GeometryUploadComparisonService } from "./geometry-upload-comparison.service";
import { GeoJsonExportService } from "../geojson-export/geojson-export.service";
import { GeoJsonQueryDto } from "../geojson-export/dto/geojson-query.dto";
import { GeoJsonExportBodyDto } from "../geojson-export/dto/geojson-export-request.dto";
import { GEOJSON_EXPORT_QUEUE, GeoJsonExportProcessor } from "../geojson-export/geojson-export.processor";
import { SitePolygonMapIndexService } from "./site-polygon-map-index.service";
import { SitePolygonMapIndexDto } from "./dto/site-polygon-map-index.dto";
import { SitePolygonMapIndexQueryDto } from "./dto/site-polygon-map-index-query.dto";
import { SitePolygonSummaryService } from "./site-polygon-summary.service";
import { SitePolygonSummaryDto } from "./dto/site-polygon-summary.dto";
import { SitePolygonSummaryQueryDto } from "./dto/site-polygon-summary-query.dto";
import { SitePolygonBulkUpdateService } from "./site-polygon-bulk-update.service";
import { BULK_ASYNC_THRESHOLD, SITE_POLYGON_BULK_QUEUE, SitePolygonBulkProcessor } from "./site-polygon-bulk.processor";
import * as scopeFilters from "./site-polygon-scope-filters";

function getSharedSequelize(): Sequelize {
  const connection = User.sequelize;
  if (connection == null) {
    throw new Error("Test database connection is not initialized");
  }
  return connection;
}

function restoreSitePolygonSequelize(): void {
  Object.defineProperty(SitePolygon, "sequelize", {
    value: getSharedSequelize(),
    writable: true,
    configurable: true
  });
}

const buildSelection = (count: number) =>
  Promise.all(Array.from({ length: count }, (_, index) => SitePolygonFactory.build({ uuid: `polygon-${index}` })));

describe("SitePolygonsController", () => {
  let controller: SitePolygonsController;
  let sitePolygonService: DeepMocked<SitePolygonsService>;
  let policyService: DeepMocked<PolicyService>;
  let sitePolygonCreationService: DeepMocked<SitePolygonCreationService>;
  let versioningService: DeepMocked<SitePolygonVersioningService>;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  let polygonGeometryService: DeepMocked<PolygonGeometryCreationService>;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  let duplicateGeometryValidator: DeepMocked<DuplicateGeometryValidator>;
  let geometryFileProcessingService: DeepMocked<GeometryFileProcessingService>;
  let geometryUploadQueue: DeepMocked<Queue>;
  let geoJsonExportQueue: DeepMocked<Queue>;
  let sitePolygonBulkQueue: DeepMocked<Queue>;
  let geometryUploadComparisonService: DeepMocked<GeometryUploadComparisonService>;
  let geoJsonExportService: DeepMocked<GeoJsonExportService>;
  let sitePolygonMapIndexService: DeepMocked<SitePolygonMapIndexService>;
  let sitePolygonSummaryService: DeepMocked<SitePolygonSummaryService>;

  interface MockQueryBuilder {
    execute: jest.Mock;
    paginationTotal: jest.Mock;
    hasStatuses: jest.Mock;
    modifiedSince: jest.Mock;
    isMissingIndicators: jest.Mock;
    hasPresentIndicators: jest.Mock;
    lightResource: jest.Mock;
    order: jest.Mock;
    filterProjectUuids: jest.Mock;
    filterProjectAttributes: jest.Mock;
    filterSiteUuids: jest.Mock;
    excludeTestProjects: jest.Mock;
    filterValidationStatus: jest.Mock;
    filterProjectShortNames: jest.Mock;
    filterPolygonUuids: jest.Mock;
    addSearch: jest.Mock;
    filterPlantStartRange: jest.Mock;
    filterCalcAreaRange: jest.Mock;
    filterPractice: jest.Mock;
    filterDistr: jest.Mock;
    filterSubmissionCycle: jest.Mock;
    filterTargetSys: jest.Mock;
    filterSource: jest.Mock;
    filterHasOverlap: jest.Mock;
    filterHasDisturbance: jest.Mock;
    filterProjectContext: jest.Mock;
  }

  const mockQueryBuilder = (executeResult: SitePolygon[] = [], totalResult = 0): MockQueryBuilder => {
    const builder = {
      execute: jest.fn(),
      paginationTotal: jest.fn(),
      hasStatuses: jest.fn().mockReturnThis(),
      modifiedSince: jest.fn().mockReturnThis(),
      isMissingIndicators: jest.fn().mockReturnThis(),
      hasPresentIndicators: jest.fn().mockReturnThis(),
      lightResource: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      filterProjectUuids: jest.fn().mockResolvedValue(undefined),
      filterProjectAttributes: jest.fn().mockResolvedValue(undefined),
      filterSiteUuids: jest.fn().mockResolvedValue(undefined),
      excludeTestProjects: jest.fn().mockResolvedValue(undefined),
      filterValidationStatus: jest.fn().mockResolvedValue(undefined),
      filterProjectShortNames: jest.fn().mockResolvedValue(undefined),
      filterPolygonUuids: jest.fn().mockResolvedValue(undefined),
      addSearch: jest.fn().mockResolvedValue(undefined),
      filterPlantStartRange: jest.fn().mockReturnThis(),
      filterCalcAreaRange: jest.fn().mockReturnThis(),
      filterPractice: jest.fn().mockReturnThis(),
      filterDistr: jest.fn().mockReturnThis(),
      filterSubmissionCycle: jest.fn().mockReturnThis(),
      filterTargetSys: jest.fn().mockReturnThis(),
      filterSource: jest.fn().mockReturnThis(),
      filterHasOverlap: jest.fn().mockReturnThis(),
      filterHasDisturbance: jest.fn().mockReturnThis(),
      filterProjectContext: jest.fn().mockReturnThis()
    } as unknown as MockQueryBuilder;

    builder.filterProjectUuids.mockResolvedValue(builder);
    builder.filterProjectAttributes.mockResolvedValue(builder);
    builder.filterSiteUuids.mockResolvedValue(builder);
    builder.excludeTestProjects.mockResolvedValue(builder);
    builder.filterValidationStatus.mockResolvedValue(builder);
    builder.filterProjectShortNames.mockResolvedValue(builder);
    builder.filterPolygonUuids.mockResolvedValue(builder);
    builder.addSearch.mockResolvedValue(builder);

    builder.execute.mockResolvedValue(executeResult);
    builder.paginationTotal.mockResolvedValue(totalResult);
    sitePolygonService.buildQuery.mockResolvedValue(
      builder as unknown as Awaited<ReturnType<typeof sitePolygonService.buildQuery>>
    );

    return builder;
  };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      controllers: [SitePolygonsController],
      providers: [
        { provide: SitePolygonsService, useValue: (sitePolygonService = createMock<SitePolygonsService>()) },
        { provide: PolicyService, useValue: (policyService = createMock<PolicyService>()) },
        {
          provide: SitePolygonCreationService,
          useValue: (sitePolygonCreationService = createMock<SitePolygonCreationService>())
        },
        {
          provide: SitePolygonVersioningService,
          useValue: (versioningService = createMock<SitePolygonVersioningService>())
        },
        {
          provide: PolygonGeometryCreationService,
          useValue: (polygonGeometryService = createMock<PolygonGeometryCreationService>())
        },
        {
          provide: DuplicateGeometryValidator,
          useValue: (duplicateGeometryValidator = createMock<DuplicateGeometryValidator>())
        },
        {
          provide: GeometryFileProcessingService,
          useValue: (geometryFileProcessingService = createMock<GeometryFileProcessingService>())
        },
        {
          provide: GeometryUploadComparisonService,
          useValue: (geometryUploadComparisonService = createMock<GeometryUploadComparisonService>())
        },
        {
          provide: getQueueToken("geometry-upload"),
          useValue: (geometryUploadQueue = createMock<Queue>())
        },
        {
          provide: getQueueToken(GEOJSON_EXPORT_QUEUE),
          useValue: (geoJsonExportQueue = createMock<Queue>())
        },
        {
          provide: getQueueToken(SITE_POLYGON_BULK_QUEUE),
          useValue: (sitePolygonBulkQueue = createMock<Queue>())
        },
        {
          provide: GeoJsonExportService,
          useValue: (geoJsonExportService = createMock<GeoJsonExportService>())
        },
        {
          provide: SitePolygonMapIndexService,
          useValue: (sitePolygonMapIndexService = createMock<SitePolygonMapIndexService>())
        },
        {
          provide: SitePolygonSummaryService,
          useValue: (sitePolygonSummaryService = createMock<SitePolygonSummaryService>())
        },
        SitePolygonBulkUpdateService
      ]
    }).compile();

    controller = module.get(SitePolygonsController);

    sitePolygonService.buildLightDto.mockImplementation(sitePolygon => {
      return Promise.resolve(new SitePolygonLightDto(sitePolygon, []));
    });

    sitePolygonService.buildFullDto.mockImplementation(sitePolygon => {
      return Promise.resolve(new SitePolygonFullDto(sitePolygon, [], [], []));
    });

    sitePolygonCreationService.createSitePolygons.mockImplementation(async () => ({
      data: [],
      included: []
    }));

    // Controller chains .catch() on this Promise; ensure GH auto-validation path never receives undefined.
    sitePolygonService.enqueuePolygonValidation.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    restoreSitePolygonSequelize();
  });

  describe("findMany", () => {
    it("should should throw an error if the policy does not authorize", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      await expect(controller.findMany({})).rejects.toThrow(UnauthorizedException);
    });

    it("should throw when more than one exclusive query param is provided", async () => {
      const landscape = "gcb" as LandscapeSlug;
      const projectId = ["asdf"];
      const projectCohort = ["pants"];
      const siteId = ["asdf"];
      const cases = [
        { landscape, projectId },
        { landscape, siteId },
        { projectCohort, projectId },
        { projectCohort, siteId }
      ];

      for (const query of cases) {
        await expect(controller.findMany(query)).rejects.toThrow(BadRequestException);
      }
    });

    it("should throw an error if presentIndicator and missingIndicator are both provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      await expect(
        controller.findMany({
          siteId: ["123"],
          presentIndicator: ["treeCoverLoss"],
          missingIndicator: ["treeCover"]
        })
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw an error if the page size is invalid", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      await expect(controller.findMany({ page: { size: 300 } })).rejects.toThrow(BadRequestException);
      await expect(controller.findMany({ page: { size: -1 } })).rejects.toThrow(BadRequestException);
    });

    it("should throw an error if the page after is invalid", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonService.buildQuery.mockRejectedValue(new BadRequestException());
      await expect(controller.findMany({ page: { after: "asdfasdf" } })).rejects.toThrow(BadRequestException);
    });

    it("should throw an error if the page number is invalid", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonService.buildQuery.mockRejectedValue(new BadRequestException());
      await expect(controller.findMany({ page: { size: 5, number: 0 } })).rejects.toThrow(BadRequestException);
    });

    it("should returns a valid value if the request is valid", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const sitePolygon = await SitePolygonFactory.build();
      mockQueryBuilder([sitePolygon], 1);
      const result = serialize(await controller.findMany({}));
      expect(result.meta).not.toBe(null);
      expect(result.meta!.indices?.[0].total).toBe(1);
      expect(result.meta!.indices?.[0].cursor).toBe(sitePolygon.uuid);

      const resources = result.data as Resource[];
      expect(resources.length).toBe(1);
      expect(resources[0].id).toBe(sitePolygon.uuid);
    });

    it("should return a number page document shape if a number page is requested", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const sitePolygon = await SitePolygonFactory.build();
      mockQueryBuilder([sitePolygon], 1);
      const result = serialize(await controller.findMany({ page: { size: 5, number: 1 } }));
      expect(result.meta).not.toBe(null);
      expect(result.meta!.indices?.[0].total).toBe(1);
      expect(result.meta!.indices?.[0].pageNumber).toBe(1);

      const resources = result.data as Resource[];
      expect(resources.length).toBe(1);
      expect(resources[0].id).toBe(sitePolygon.uuid);
    });

    it("should exclude test projects by default", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();
      const result = serialize(await controller.findMany({}));
      expect(result.meta?.indices?.[0].total).toBe(0);

      expect(builder.excludeTestProjects).toHaveBeenCalled();
    });

    it("should honor projectIds, projectCohort, landscape, siteIds, includeTestProjects when provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ projectId: ["asdf"] });
      expect(builder.filterProjectUuids).toHaveBeenCalledWith(["asdf"]);
      expect(builder.excludeTestProjects).not.toHaveBeenCalled();
      builder.filterProjectUuids.mockClear();

      await controller.findMany({ projectCohort: ["pants"] });
      expect(builder.filterProjectAttributes).toHaveBeenCalledWith(["pants"], undefined);
      expect(builder.excludeTestProjects).toHaveBeenCalled();
      builder.excludeTestProjects.mockClear();
      builder.filterProjectAttributes.mockClear();

      await controller.findMany({ landscape: "gcb" });
      expect(builder.filterProjectAttributes).toHaveBeenCalledWith(undefined, "gcb");
      expect(builder.excludeTestProjects).toHaveBeenCalled();
      builder.excludeTestProjects.mockClear();
      builder.filterProjectAttributes.mockClear();

      await controller.findMany({ projectCohort: ["shirts"], landscape: "ikr" });
      expect(builder.filterProjectAttributes).toHaveBeenCalledWith(["shirts"], "ikr");
      expect(builder.excludeTestProjects).toHaveBeenCalled();
      builder.excludeTestProjects.mockClear();
      builder.filterProjectAttributes.mockClear();

      await controller.findMany({ includeTestProjects: true });
      expect(builder.filterProjectUuids).not.toHaveBeenCalled();
      expect(builder.excludeTestProjects).not.toHaveBeenCalled();

      await controller.findMany({});
      expect(builder.filterProjectUuids).not.toHaveBeenCalled();
      expect(builder.excludeTestProjects).toHaveBeenCalled();

      await controller.findMany({ siteId: ["asdf"] });
      expect(builder.filterSiteUuids).toHaveBeenCalledWith(["asdf"]);
    });

    it("should combine siteId, projectId and the project context filters", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();
      const query = {
        siteId: ["site"],
        projectId: ["project"],
        frameworkKey: ["ppc" as const],
        country: ["KE"],
        organisationUuid: ["org"],
        plantingStatus: "in-progress" as const
      };

      await controller.findMany(query);

      expect(builder.filterSiteUuids).toHaveBeenCalledWith(["site"]);
      expect(builder.filterProjectUuids).toHaveBeenCalledWith(["project"]);
      expect(builder.filterProjectContext).toHaveBeenCalledWith(query, false);
    });

    it("should call filterValidationStatus when validationStatus is provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();
      builder.filterValidationStatus = jest.fn().mockResolvedValue(builder);

      await controller.findMany({ validationStatus: ["passed", "not_checked"] });
      expect(builder.filterValidationStatus).toHaveBeenCalledWith(["passed", "not_checked"]);
    });

    it("should execute real filterValidationStatus logic", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const poly1 = await SitePolygonFactory.build({ validationStatus: "passed" });
      const poly2 = await SitePolygonFactory.build({ validationStatus: null });

      mockQueryBuilder([poly1, poly2], 2);

      const result = serialize(
        await controller.findMany({
          validationStatus: ["passed", "not_checked"],
          page: { size: 10, number: 1 }
        })
      );
      expect(result.data).toHaveLength(2);
    });
    it("should throw BadRequestException when lightResource is true and pagination is not number-based", async () => {
      const query = {
        lightResource: true,
        page: { after: "cursor" }
      };

      await expect(controller.findMany(query)).rejects.toThrow(BadRequestException);
    });

    it("should call addSearch when search parameter is provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();
      builder.addSearch = jest.fn().mockResolvedValue(builder);

      const searchTerm = "forest site";
      await controller.findMany({ search: searchTerm });

      expect(builder.addSearch).toHaveBeenCalledWith(searchTerm, undefined);
    });

    it("should apply sorting when sort is provided with number pagination", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ page: { size: 10, number: 1 }, sort: { field: "name", direction: "DESC" } });

      expect(builder.order).toHaveBeenCalledWith([["polyName", "DESC"]]);
    });

    it("should apply sorting by status with number pagination", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ page: { size: 10, number: 1 }, sort: { field: "status", direction: "ASC" } });

      expect(builder.order).toHaveBeenCalledWith([["status", "ASC"]]);
    });

    it("should apply sorting by createdAt with number pagination", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ page: { size: 10, number: 1 }, sort: { field: "createdAt", direction: "DESC" } });

      expect(builder.order).toHaveBeenCalledWith([["createdAt", "DESC"]]);
    });

    it.each([
      ["validationStatus", "validationStatus"],
      ["plantStart", "plantStart"],
      ["numTrees", "numTrees"],
      ["calcArea", "calcArea"],
      ["targetSys", "targetSys"],
      ["submissionCycle", "submissionCycle"],
      ["source", "source"]
    ] as const)("should apply sorting by %s with number pagination", async (field, column) => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ page: { size: 10, number: 1 }, sort: { field, direction: "ASC" } });

      expect(builder.order).toHaveBeenCalledWith([[column, "ASC"]]);
    });

    it("should apply practice sort using joined-code expression", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ page: { size: 10, number: 1 }, sort: { field: "practice", direction: "ASC" } });

      expect(builder.order).toHaveBeenCalledTimes(1);
      const orderArg = builder.order.mock.calls[0][0];
      expect(orderArg[0][1]).toBe("ASC");
      expect(String(orderArg[0][0].val)).toContain("JSON_CONTAINS(SitePolygon.practice");
      expect(String(orderArg[0][0].val)).toContain("tree-planting");
    });

    it("should apply distr sort using joined-code expression", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ page: { size: 10, number: 1 }, sort: { field: "distr", direction: "DESC" } });

      expect(builder.order).toHaveBeenCalledTimes(1);
      const orderArg = builder.order.mock.calls[0][0];
      expect(orderArg[0][1]).toBe("DESC");
      expect(String(orderArg[0][0].val)).toContain("JSON_CONTAINS(SitePolygon.distr");
      expect(String(orderArg[0][0].val)).toContain("'full'");
    });

    it("should call isMissingIndicators when missingIndicator is provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ missingIndicator: ["treeCover"] });

      expect(builder.isMissingIndicators).toHaveBeenCalledWith(["treeCover"]);
      expect(builder.hasPresentIndicators).not.toHaveBeenCalled();
    });

    it("should call hasPresentIndicators when presentIndicator is provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ presentIndicator: ["treeCoverLoss"] });

      expect(builder.hasPresentIndicators).toHaveBeenCalledWith(["treeCoverLoss"]);
      expect(builder.isMissingIndicators).not.toHaveBeenCalled();
    });

    it("should call filterProjectShortNames when projectShortNames is provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ projectShortNames: ["ABC", "DEF"] });

      expect(builder.filterProjectShortNames).toHaveBeenCalledWith(["ABC", "DEF"]);
    });

    it("should call filterPolygonUuids when polygonUuid is provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();

      await controller.findMany({ polygonUuid: ["uuid-1", "uuid-2"] });

      expect(builder.filterPolygonUuids).toHaveBeenCalledWith(["uuid-1", "uuid-2"]);
    });

    it("should call attribute filters when provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockQueryBuilder();
      const from = new Date("2024-01-01");
      const to = new Date("2024-12-31");

      await controller.findMany({
        plantStartFrom: from,
        plantStartTo: to,
        calcAreaMin: 5,
        calcAreaMax: 20,
        practice: ["tree-planting"],
        distr: ["partial", "full"],
        targetSys: ["mangrove", "urban-forest"],
        submissionCycle: ["1", "3"],
        source: ["terramatch", "greenhouse"],
        hasOverlap: true,
        hasDisturbance: true
      });

      expect(builder.filterPlantStartRange).toHaveBeenCalledWith(from, to);
      expect(builder.filterCalcAreaRange).toHaveBeenCalledWith(5, 20);
      expect(builder.filterPractice).toHaveBeenCalledWith(["tree-planting"]);
      expect(builder.filterDistr).toHaveBeenCalledWith(["partial", "full"]);
      expect(builder.filterTargetSys).toHaveBeenCalledWith(["mangrove", "urban-forest"]);
      expect(builder.filterSubmissionCycle).toHaveBeenCalledWith(["1", "3"]);
      expect(builder.filterSource).toHaveBeenCalledWith(["terramatch", "greenhouse"]);
      expect(builder.filterHasOverlap).toHaveBeenCalledWith(true);
      expect(builder.filterHasDisturbance).toHaveBeenCalledWith(true);
    });

    it("should throw when plantStartFrom is after plantStartTo", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      mockQueryBuilder();

      await expect(
        controller.findMany({
          plantStartFrom: new Date("2024-12-31"),
          plantStartTo: new Date("2024-01-01")
        })
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw when sorting without number pagination", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      mockQueryBuilder();

      await expect(
        controller.findMany({ page: { after: "cursor" }, sort: { field: "name", direction: "ASC" } })
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw when sort field is invalid", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      mockQueryBuilder();

      await expect(
        controller.findMany({ page: { size: 10, number: 1 }, sort: { field: "invalid", direction: "ASC" } })
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("findMany with deletedOnly", () => {
    interface MockDeletedQueryBuilder {
      filterSiteUuids: jest.Mock;
      filterProjectUuids: jest.Mock;
      addSearch: jest.Mock;
      execute: jest.Mock;
      paginationTotal: jest.Mock;
    }

    const mockDeletedQueryBuilder = (executeResult: SitePolygon[] = [], totalResult = 0): MockDeletedQueryBuilder => {
      const builder: MockDeletedQueryBuilder = {
        filterSiteUuids: jest.fn(),
        filterProjectUuids: jest.fn(),
        addSearch: jest.fn(),
        execute: jest.fn().mockResolvedValue(executeResult),
        paginationTotal: jest.fn().mockResolvedValue(totalResult)
      };
      builder.filterSiteUuids.mockResolvedValue(builder);
      builder.filterProjectUuids.mockResolvedValue(builder);
      builder.addSearch.mockResolvedValue(builder);

      sitePolygonService.buildDeletedQuery.mockReturnValue(
        builder as unknown as ReturnType<typeof sitePolygonService.buildDeletedQuery>
      );

      return builder;
    };

    it("should throw when neither siteId nor projectId is provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      mockDeletedQueryBuilder();

      await expect(controller.findMany({ deletedOnly: true, page: { number: 1 } })).rejects.toThrow(
        BadRequestException
      );
    });

    it("should filter by every requested site when more than one siteId is provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockDeletedQueryBuilder();

      await controller.findMany({ deletedOnly: true, siteId: ["site-1", "site-2"], page: { number: 1 } });

      expect(builder.filterSiteUuids).toHaveBeenCalledWith(["site-1", "site-2"]);
    });

    it("should filter by the requested project when only projectId is provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockDeletedQueryBuilder();

      await controller.findMany({ deletedOnly: true, projectId: ["project-1"], page: { number: 1 } });

      expect(builder.filterProjectUuids).toHaveBeenCalledWith(["project-1"]);
      expect(builder.filterSiteUuids).not.toHaveBeenCalled();
    });

    it("should throw when number pagination is not used", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      mockDeletedQueryBuilder();

      await expect(
        controller.findMany({ deletedOnly: true, siteId: ["site-1"], page: { after: "cursor" } })
      ).rejects.toThrow(BadRequestException);
    });

    it("should filter by the requested site and return results", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const sitePolygon = await SitePolygonFactory.create();
      const builder = mockDeletedQueryBuilder([sitePolygon], 1);

      const result = serialize(
        await controller.findMany({ deletedOnly: true, siteId: ["site-1"], page: { number: 1 } })
      );

      expect(builder.filterSiteUuids).toHaveBeenCalledWith(["site-1"]);
      expect(result.meta?.indices?.[0].total).toBe(1);
      expect(result.meta?.indices?.[0].pageNumber).toBe(1);
    });

    it("should apply search when provided", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const builder = mockDeletedQueryBuilder();

      await controller.findMany({
        deletedOnly: true,
        siteId: ["site-1"],
        page: { number: 1 },
        search: "forest",
        searchFields: ["polyName"]
      });

      expect(builder.addSearch).toHaveBeenCalledWith("forest", ["polyName"]);
    });
  });

  describe("create", () => {
    beforeEach(() => {
      Object.defineProperty(policyService, "userId", {
        value: 1,
        writable: true,
        configurable: true
      });
    });

    it("should throw UnauthorizedException when userId is null", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      Object.defineProperty(policyService, "userId", {
        value: null,
        writable: true,
        configurable: true
      });
      const request = { data: { type: "sitePolygons", attributes: { geometries: [] } } };

      await expect(controller.create(request as CreateSitePolygonJsonApiRequestDto)).rejects.toThrow(
        UnauthorizedException
      );
    });

    it("should create site polygons with JSON:API format", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const sitePolygon = await SitePolygonFactory.build();
      sitePolygonCreationService.createSitePolygons.mockResolvedValue({
        data: [sitePolygon],
        included: []
      });
      sitePolygonService.loadAssociationDtos.mockResolvedValue({});
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(sitePolygon, []));

      const geometries = [{ type: "FeatureCollection", features: [] }];
      const request = { data: { type: "sitePolygons", attributes: { geometries } } };

      const result = await controller.create(request as CreateSitePolygonJsonApiRequestDto);

      expect(User.findByPk).toHaveBeenCalledWith(1, {
        attributes: ["firstName", "lastName", "roles"]
      });
      expect(sitePolygonCreationService.createSitePolygons).toHaveBeenCalledWith(
        { geometries },
        1,
        "terramatch",
        "Test User"
      );
      expect(result.data).toBeDefined();
    });

    it("should throw BadRequestException when geometries are missing for normal creation", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const request = { data: { type: "sitePolygons", attributes: { geometries: [] } } };

      await expect(controller.create(request as CreateSitePolygonJsonApiRequestDto)).rejects.toThrow(
        BadRequestException
      );
      expect(sitePolygonCreationService.createSitePolygons).not.toHaveBeenCalled();
    });

    it("should enqueue polygon validation when greenhouse creates polygons", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Green", lastName: "House" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("greenhouse");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const sitePolygon = await SitePolygonFactory.build({ polygonUuid: "polygon-uuid-1", siteUuid: "site-uuid-1" });
      sitePolygonCreationService.createSitePolygons.mockResolvedValue({
        data: [sitePolygon],
        included: []
      });
      sitePolygonService.loadAssociationDtos.mockResolvedValue({});
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(sitePolygon, []));

      const geometries = [{ type: "FeatureCollection", features: [] }];
      const request = { data: { type: "sitePolygons", attributes: { geometries } } };

      await controller.create(request as CreateSitePolygonJsonApiRequestDto);

      expect(sitePolygonService.enqueuePolygonValidation).toHaveBeenCalledWith(["polygon-uuid-1"], 1, {
        siteUuid: "site-uuid-1",
        triggerType: "gh_push"
      });
    });

    it("should include validations in response when present", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const sitePolygon = await SitePolygonFactory.build();
      const validation = {
        type: "validation" as const,
        id: "validation-123",
        attributes: {
          polygonUuid: sitePolygon.uuid,
          criteriaList: []
        }
      };
      sitePolygonCreationService.createSitePolygons.mockResolvedValue({
        data: [sitePolygon],
        included: [validation]
      });
      sitePolygonService.loadAssociationDtos.mockResolvedValue({});
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(sitePolygon, []));

      const geometries = [{ type: "FeatureCollection", features: [] }];
      const request = { data: { type: "sitePolygons", attributes: { geometries } } };

      const result = await controller.create(request as CreateSitePolygonJsonApiRequestDto);

      expect(result.data).toBeDefined();
    });

    it("should throw BadRequestException when creating version with no changes", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const request = {
        data: {
          type: "sitePolygons",
          attributes: {
            baseSitePolygonUuid: "base-uuid",
            geometries: [],
            attributeChanges: {},
            changeReason: "Test"
          }
        }
      };

      await expect(controller.create(request as CreateSitePolygonJsonApiRequestDto)).rejects.toThrow(
        BadRequestException
      );
    });

    it("should throw BadRequestException when database connection is not available for versioning", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const originalSequelize = SitePolygon.sequelize;
      Object.defineProperty(SitePolygon, "sequelize", {
        value: null,
        writable: true,
        configurable: true
      });

      const geometries = [{ type: "FeatureCollection", features: [] }];
      const request = {
        data: {
          type: "sitePolygons",
          attributes: {
            baseSitePolygonUuid: "base-uuid",
            geometries,
            changeReason: "Test"
          }
        }
      };

      await expect(controller.create(request as CreateSitePolygonJsonApiRequestDto)).rejects.toThrow(
        BadRequestException
      );

      Object.defineProperty(SitePolygon, "sequelize", {
        value: originalSequelize,
        writable: true,
        configurable: true
      });
    });

    it("should successfully create a version with geometry changes", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const newVersion = await SitePolygonFactory.build({ uuid: "new-version-uuid" });

      const mockTransaction = {} as Transaction;
      const mockSequelize = {
        transaction: jest.fn().mockImplementation(callback => Promise.resolve(callback(mockTransaction)))
      };
      const originalSequelize = SitePolygon.sequelize;
      Object.defineProperty(SitePolygon, "sequelize", {
        value: mockSequelize,
        writable: true,
        configurable: true
      });

      sitePolygonCreationService.createSitePolygonVersion.mockResolvedValue(newVersion);
      sitePolygonService.loadAssociationDtos.mockResolvedValue({
        [newVersion.id]: {}
      });
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(newVersion, []));

      const geometries = [{ type: "FeatureCollection", features: [{ type: "Feature", geometry: {}, properties: {} }] }];
      const request = {
        data: {
          type: "sitePolygons",
          attributes: {
            baseSitePolygonUuid: "base-uuid",
            geometries,
            changeReason: "Updated geometry"
          }
        }
      };

      const result = await controller.create(request as CreateSitePolygonJsonApiRequestDto);

      expect(result.data).toBeDefined();
      expect(sitePolygonCreationService.createSitePolygonVersion).toHaveBeenCalledWith(
        "base-uuid",
        geometries,
        undefined,
        "Updated geometry",
        1,
        "Test User",
        "terramatch",
        mockTransaction,
        false,
        true,
        false
      );

      Object.defineProperty(SitePolygon, "sequelize", {
        value: originalSequelize,
        writable: true,
        configurable: true
      });
    });

    it("should successfully create a version with attribute changes", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const newVersion = await SitePolygonFactory.build({ uuid: "new-version-uuid" });

      const mockTransaction = {} as Transaction;
      const mockSequelize = {
        transaction: jest.fn().mockImplementation(callback => Promise.resolve(callback(mockTransaction)))
      };
      const originalSequelize = SitePolygon.sequelize;
      Object.defineProperty(SitePolygon, "sequelize", {
        value: mockSequelize,
        writable: true,
        configurable: true
      });

      sitePolygonCreationService.createSitePolygonVersion.mockResolvedValue(newVersion);
      sitePolygonService.loadAssociationDtos.mockResolvedValue({
        [newVersion.id]: {}
      });
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(newVersion, []));

      const attributeChanges = { polyName: "Updated Name" };
      const request = {
        data: {
          type: "sitePolygons",
          attributes: {
            baseSitePolygonUuid: "base-uuid",
            attributeChanges,
            changeReason: "Updated attributes"
          }
        }
      };

      const result = await controller.create(request as CreateSitePolygonJsonApiRequestDto);

      expect(result.data).toBeDefined();
      expect(sitePolygonCreationService.createSitePolygonVersion).toHaveBeenCalledWith(
        "base-uuid",
        undefined,
        attributeChanges,
        "Updated attributes",
        1,
        "Test User",
        "terramatch",
        mockTransaction,
        false,
        true,
        false
      );

      Object.defineProperty(SitePolygon, "sequelize", {
        value: originalSequelize,
        writable: true,
        configurable: true
      });
    });
  });

  describe("bulkUpdateAttributes", () => {
    beforeEach(() => {
      Object.defineProperty(policyService, "userId", {
        value: 1,
        writable: true,
        configurable: true
      });
    });

    describe("with a selection", () => {
      const selection = { siteUuids: ["site-1"], practice: ["planting"] };
      const attributeChanges = { numTrees: 100 };

      it("authorizes the selected polygons, validates up front and always queues a job", async () => {
        policyService.authorize.mockResolvedValue(undefined);
        const selected = await buildSelection(2);
        const findSelection = jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue(selected);
        const delayedJobResponse = buildDelayedJobResponse(new DelayedJob());
        const queueBulkAttributeUpdate = jest
          .spyOn(SitePolygonBulkProcessor, "queueBulkAttributeUpdate")
          .mockResolvedValue(delayedJobResponse);
        const uuids = selected.map(({ uuid }) => uuid);

        const result = await controller.bulkUpdateAttributes({ selection, attributeChanges });

        expect(findSelection).toHaveBeenCalledWith(selection, expect.arrayContaining(["primaryUuid", "polygonUuid"]));
        expect(policyService.authorize).toHaveBeenCalledWith("update", selected);
        expect(sitePolygonCreationService.validateBulkAttributeUpdate).toHaveBeenCalledWith(uuids, attributeChanges);
        expect(queueBulkAttributeUpdate).toHaveBeenCalledWith(sitePolygonBulkQueue, selected, {
          userId: 1,
          sitePolygonUuids: uuids,
          attributeChanges,
          fromSelection: true
        });
        expect(result).toBe(delayedJobResponse);
      });

      it("does not queue anything when the user may not update the selection", async () => {
        policyService.authorize.mockRejectedValue(new UnauthorizedException());
        jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue(await buildSelection(2));
        const queueBulkAttributeUpdate = jest.spyOn(SitePolygonBulkProcessor, "queueBulkAttributeUpdate");

        await expect(controller.bulkUpdateAttributes({ selection, attributeChanges })).rejects.toThrow(
          UnauthorizedException
        );
        expect(sitePolygonCreationService.validateBulkAttributeUpdate).not.toHaveBeenCalled();
        expect(queueBulkAttributeUpdate).not.toHaveBeenCalled();
      });

      it("rejects an empty selection and a body with both data and selection", async () => {
        jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue([]);

        await expect(controller.bulkUpdateAttributes({ selection, attributeChanges })).rejects.toThrow(
          BadRequestException
        );
        await expect(
          controller.bulkUpdateAttributes({
            data: [{ type: "sitePolygons", id: "polygon-0" }],
            selection,
            attributeChanges
          })
        ).rejects.toThrow(BadRequestException);
        expect(policyService.authorize).not.toHaveBeenCalled();
      });
    });

    it("should throw NotFoundException when no polygons are found", async () => {
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([]);

      await expect(
        controller.bulkUpdateAttributes({
          data: [{ type: "sitePolygons", id: "123e4567-e89b-12d3-a456-426614174000" }],
          attributeChanges: { numTrees: 100 }
        })
      ).rejects.toThrow(NotFoundException);
    });

    it("should throw NotFoundException when some requested polygons are missing", async () => {
      const sitePolygon = await SitePolygonFactory.build({ uuid: "found-uuid" });
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);

      await expect(
        controller.bulkUpdateAttributes({
          data: [
            { type: "sitePolygons", id: "found-uuid" },
            { type: "sitePolygons", id: "missing-uuid" }
          ],
          attributeChanges: { numTrees: 100 }
        })
      ).rejects.toThrow("Site polygons not found for UUIDs: missing-uuid");
    });

    it("should authorize every polygon and call bulkUpdateSitePolygonAttributes", async () => {
      const sitePolygon1 = await SitePolygonFactory.build();
      const sitePolygon2 = await SitePolygonFactory.build();
      const newVersion1 = await SitePolygonFactory.build({ uuid: "new-version-1" });
      const newVersion2 = await SitePolygonFactory.build({ uuid: "new-version-2" });

      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon1, sitePolygon2]);
      policyService.authorize.mockResolvedValue(undefined);
      jest.spyOn(User, "findByPk").mockResolvedValue({
        id: 1,
        firstName: "Test",
        lastName: "User",
        getSourceFromRoles: () => "terramatch",
        fullName: "Test User"
      } as User);
      sitePolygonCreationService.bulkUpdateSitePolygonAttributes.mockResolvedValue([newVersion1, newVersion2]);
      const document = buildJsonApi(SitePolygonLightDto);
      sitePolygonService.buildLightDocument.mockResolvedValue(document);

      const attributeChanges = { plantStart: "2024-01-01T00:00:00Z", numTrees: 200 };
      const data = [
        { type: "sitePolygons", id: sitePolygon1.uuid },
        { type: "sitePolygons", id: sitePolygon2.uuid }
      ];

      const result = await controller.bulkUpdateAttributes({ data, attributeChanges });

      expect(policyService.authorize).toHaveBeenCalledWith("update", [sitePolygon1, sitePolygon2]);
      expect(sitePolygonService.buildLightDocument).toHaveBeenCalledWith([newVersion1, newVersion2]);
      expect(result).toBe(document);
      expect(sitePolygonCreationService.bulkUpdateSitePolygonAttributes).toHaveBeenCalledWith(
        [sitePolygon1.uuid, sitePolygon2.uuid],
        attributeChanges,
        1,
        "Test User",
        "terramatch",
        expect.anything(),
        false,
        false
      );
    });

    it("should enqueue polygon validation when greenhouse bulk attribute update creates versions", async () => {
      const sitePolygon = await SitePolygonFactory.build();
      const newVersion = await SitePolygonFactory.build({
        uuid: "new-version-greenhouse",
        polygonUuid: "polygon-greenhouse",
        siteUuid: "site-greenhouse"
      });

      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);
      policyService.authorize.mockResolvedValue(undefined);
      jest.spyOn(User, "findByPk").mockResolvedValue({
        id: 1,
        firstName: "Green",
        lastName: "House",
        getSourceFromRoles: () => "greenhouse",
        fullName: "Green House"
      } as User);
      sitePolygonCreationService.bulkUpdateSitePolygonAttributes.mockResolvedValue([newVersion]);

      await controller.bulkUpdateAttributes({
        data: [{ type: "sitePolygons", id: sitePolygon.uuid }],
        attributeChanges: { numTrees: 100 }
      });

      expect(sitePolygonService.enqueuePolygonValidation).toHaveBeenCalledWith(["polygon-greenhouse"], 1, {
        siteUuid: "site-greenhouse",
        triggerType: "gh_push"
      });
    });

    it("should validate and queue a delayed job for a selection over the threshold", async () => {
      const sitePolygons = await buildSelection(BULK_ASYNC_THRESHOLD + 1);
      const uuids = sitePolygons.map(({ uuid }) => uuid);
      const attributeChanges = { numTrees: 100 };
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue(sitePolygons);
      policyService.authorize.mockResolvedValue(undefined);
      const delayedJobResponse = buildDelayedJobResponse(new DelayedJob());
      const queueBulkAttributeUpdate = jest
        .spyOn(SitePolygonBulkProcessor, "queueBulkAttributeUpdate")
        .mockResolvedValue(delayedJobResponse);

      const result = await controller.bulkUpdateAttributes({
        data: uuids.map(id => ({ type: "sitePolygons", id })),
        attributeChanges
      });

      expect(sitePolygonCreationService.validateBulkAttributeUpdate).toHaveBeenCalledWith(uuids, attributeChanges);
      expect(queueBulkAttributeUpdate).toHaveBeenCalledWith(sitePolygonBulkQueue, sitePolygons, {
        userId: 1,
        sitePolygonUuids: uuids,
        attributeChanges,
        fromSelection: false
      });
      expect(sitePolygonCreationService.bulkUpdateSitePolygonAttributes).not.toHaveBeenCalled();
      expect(result).toBe(delayedJobResponse);
    });

    it("should reject an invalid update over the threshold without queueing it", async () => {
      const sitePolygons = await buildSelection(BULK_ASYNC_THRESHOLD + 1);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue(sitePolygons);
      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonCreationService.validateBulkAttributeUpdate.mockRejectedValue(
        new BadRequestException("numTrees must be a non-negative integer")
      );
      const queueBulkAttributeUpdate = jest.spyOn(SitePolygonBulkProcessor, "queueBulkAttributeUpdate");

      await expect(
        controller.bulkUpdateAttributes({
          data: sitePolygons.map(({ uuid }) => ({ type: "sitePolygons", id: uuid })),
          attributeChanges: { numTrees: -1 }
        })
      ).rejects.toThrow(BadRequestException);
      expect(queueBulkAttributeUpdate).not.toHaveBeenCalled();
    });
  });

  describe("bulkStatusUpdate", () => {
    const mockFoundPolygons = (sitePolygons: SitePolygon[]) =>
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue(sitePolygons);

    it("should throw BadRequestException for invalid status", async () => {
      await expect(
        controller.updateBulkStatus("not-a-status", {
          comment: "comment",
          data: [{ type: "sitePolygons", id: "1234" }]
        })
      ).rejects.toThrow(BadRequestException);
      expect(policyService.authorize).not.toHaveBeenCalled();
    });

    it("should require exactly one of data or selection", async () => {
      await expect(controller.updateBulkStatus("approved", {})).rejects.toThrow(BadRequestException);
      await expect(
        controller.updateBulkStatus("approved", {
          data: [{ type: "sitePolygons", id: "1234" }],
          selection: { siteUuids: ["site-1"] }
        })
      ).rejects.toThrow(BadRequestException);
      expect(policyService.authorize).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when a site polygon is missing", async () => {
      mockFoundPolygons([]);
      await expect(
        controller.updateBulkStatus("approved", { data: [{ type: "sitePolygons", id: "1234" }] })
      ).rejects.toThrow(NotFoundException);
      expect(policyService.authorize).not.toHaveBeenCalled();
    });

    it("should authorize each requested site polygon", async () => {
      const sitePolygon = await SitePolygonFactory.build();
      mockFoundPolygons([sitePolygon]);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      await expect(
        controller.updateBulkStatus("pending-approval", {
          comment: "comment",
          data: [{ type: "sitePolygons", id: sitePolygon.uuid }]
        })
      ).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("update", [sitePolygon]);
    });

    it("should call updateBulkStatus on sitePolygonService", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const userParams = { id: 1, firstName: "Test", lastName: "User", emailAddress: "test@example.com" };
      jest.spyOn(User, "findByPk").mockResolvedValue(userParams as User);
      const sitePolygon = await SitePolygonFactory.build();
      mockFoundPolygons([sitePolygon]);
      const data = [{ type: "sitePolygons", id: sitePolygon.uuid }];
      Object.defineProperty(policyService, "userId", { value: userParams.id });
      await controller.updateBulkStatus("pending-approval", { comment: "comment", data });
      expect(sitePolygonService.updateBulkStatus).toHaveBeenCalledWith("pending-approval", data, "comment", userParams);
    });

    it("should return the shared light DTO document for the updated polygons", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      jest.spyOn(User, "findByPk").mockResolvedValue(null);
      const sitePolygon = await SitePolygonFactory.build();
      mockFoundPolygons([sitePolygon]);
      sitePolygonService.updateBulkStatus.mockResolvedValue([sitePolygon]);
      const document = buildJsonApi(SitePolygonLightDto);
      sitePolygonService.buildLightDocument.mockResolvedValue(document);

      const result = await controller.updateBulkStatus("approved", {
        comment: "",
        data: [{ type: "sitePolygons", id: sitePolygon.uuid }]
      });

      expect(sitePolygonService.buildLightDocument).toHaveBeenCalledWith([sitePolygon]);
      expect(result).toBe(document);
    });

    it("should validate and queue a delayed job for a list over the threshold", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      Object.defineProperty(policyService, "userId", { value: 1 });
      const sitePolygons = await buildSelection(BULK_ASYNC_THRESHOLD + 1);
      mockFoundPolygons(sitePolygons);
      const delayedJobResponse = buildDelayedJobResponse(new DelayedJob());
      const queueBulkStatusUpdate = jest
        .spyOn(SitePolygonBulkProcessor, "queueBulkStatusUpdate")
        .mockResolvedValue(delayedJobResponse);
      const data = sitePolygons.map(({ uuid }) => ({ type: "sitePolygons", id: uuid }));

      const result = await controller.updateBulkStatus("pending-approval", { comment: "Ready for review", data });

      expect(sitePolygonService.assertStatusUpdateAllowed).toHaveBeenCalledWith(
        "pending-approval",
        sitePolygons.map(({ uuid }) => uuid)
      );
      expect(queueBulkStatusUpdate).toHaveBeenCalledWith(sitePolygonBulkQueue, sitePolygons, {
        userId: 1,
        status: "pending-approval",
        data,
        comment: "Ready for review"
      });
      expect(sitePolygonService.updateBulkStatus).not.toHaveBeenCalled();
      expect(result).toBe(delayedJobResponse);
    });

    it("should reject an ineligible submission over the threshold without queueing it", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const sitePolygons = await buildSelection(BULK_ASYNC_THRESHOLD + 1);
      mockFoundPolygons(sitePolygons);
      sitePolygonService.assertStatusUpdateAllowed.mockRejectedValue(new BadRequestException("Ineligible UUIDs"));
      const queueBulkStatusUpdate = jest.spyOn(SitePolygonBulkProcessor, "queueBulkStatusUpdate");

      await expect(
        controller.updateBulkStatus("pending-approval", {
          data: sitePolygons.map(({ uuid }) => ({ type: "sitePolygons", id: uuid }))
        })
      ).rejects.toThrow(BadRequestException);
      expect(queueBulkStatusUpdate).not.toHaveBeenCalled();
    });

    describe("with a selection", () => {
      const selection = { projectUuids: ["project-1"], validationStatus: ["passed"] };

      it("should authorize the selected polygons and queue only the eligible ones", async () => {
        policyService.authorize.mockResolvedValue(undefined);
        Object.defineProperty(policyService, "userId", { value: 1 });
        const selected = await buildSelection(3);
        const findSelection = jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue(selected);
        const eligible = selected.slice(0, 2);
        sitePolygonService.filterEligibleForStatus.mockReturnValue(eligible);
        const delayedJobResponse = buildDelayedJobResponse(new DelayedJob());
        const queueBulkStatusUpdate = jest
          .spyOn(SitePolygonBulkProcessor, "queueBulkStatusUpdate")
          .mockResolvedValue(delayedJobResponse);

        const result = await controller.updateBulkStatus("approved", { selection, comment: "All good" });

        expect(findSelection).toHaveBeenCalledWith(selection, expect.arrayContaining(["uuid", "validationStatus"]));
        expect(policyService.authorize).toHaveBeenCalledWith("update", selected);
        expect(sitePolygonService.filterEligibleForStatus).toHaveBeenCalledWith("approved", selected);
        expect(queueBulkStatusUpdate).toHaveBeenCalledWith(sitePolygonBulkQueue, eligible, {
          userId: 1,
          status: "approved",
          data: eligible.map(({ uuid }) => ({ type: "sitePolygons", id: uuid })),
          comment: "All good",
          skippedCount: 1
        });
        expect(result).toBe(delayedJobResponse);
      });

      it("should not queue anything when the user may not update the selection", async () => {
        policyService.authorize.mockRejectedValue(new UnauthorizedException());
        jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue(await buildSelection(2));
        const queueBulkStatusUpdate = jest.spyOn(SitePolygonBulkProcessor, "queueBulkStatusUpdate");

        await expect(controller.updateBulkStatus("approved", { selection })).rejects.toThrow(UnauthorizedException);
        expect(queueBulkStatusUpdate).not.toHaveBeenCalled();
      });

      it("should reject a selection with no eligible polygons", async () => {
        policyService.authorize.mockResolvedValue(undefined);
        jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue(await buildSelection(2));
        sitePolygonService.filterEligibleForStatus.mockReturnValue([]);
        const queueBulkStatusUpdate = jest.spyOn(SitePolygonBulkProcessor, "queueBulkStatusUpdate");

        await expect(controller.updateBulkStatus("approved", { selection })).rejects.toThrow(BadRequestException);
        expect(queueBulkStatusUpdate).not.toHaveBeenCalled();
      });
    });
  });

  describe("bulkUpdate", () => {
    it("Should authorize", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      await expect(controller.bulkUpdate({} as SitePolygonBulkUpdateBodyDto)).rejects.toThrow(UnauthorizedException);
    });

    it("should use a transaction for updates", async () => {
      const transaction = {} as Transaction;
      sitePolygonService.updateIndicator.mockResolvedValue();
      sitePolygonService.transaction.mockImplementation(callback => callback(transaction));
      const indicator = {
        indicatorSlug: "restorationByLandUse",
        yearOfAnalysis: 2025,
        value: {
          "Northern Acacia-Commiphora bushlands and thickets": 0.114
        }
      };
      const payload = {
        data: [{ type: "sitePolygons", id: "1234", attributes: { indicators: [indicator] } }]
      } as SitePolygonBulkUpdateBodyDto;
      await controller.bulkUpdate(payload);
      expect(sitePolygonService.updateIndicator).toHaveBeenCalledWith("1234", indicator, transaction);
    });

    it("should call update for each indicator in the payload", async () => {
      const transaction = {} as Transaction;
      sitePolygonService.updateIndicator.mockResolvedValue();
      sitePolygonService.transaction.mockImplementation(callback => callback(transaction));
      const indicator1 = {
        indicatorSlug: "restorationByLandUse",
        yearOfAnalysis: 2025,
        value: {
          "Northern Acacia-Commiphora bushlands and thickets": 0.114
        }
      };
      const indicator2 = {
        indicatorSlug: "treeCoverLoss",
        yearOfAnalysis: 2025,
        value: {
          "2023": 0.45,
          "2024": 0.6,
          "2025": 0.8
        }
      };
      const payload = {
        data: [
          { type: "sitePolygons", id: "1234", attributes: { indicators: [indicator1, indicator2] } },
          { type: "sitePolygons", id: "2345", attributes: { indicators: [indicator2] } }
        ]
      } as SitePolygonBulkUpdateBodyDto;
      await controller.bulkUpdate(payload);
      expect(sitePolygonService.updateIndicator).toHaveBeenCalledTimes(3);
      expect(sitePolygonService.updateIndicator).toHaveBeenNthCalledWith(1, "1234", indicator1, transaction);
      expect(sitePolygonService.updateIndicator).toHaveBeenNthCalledWith(2, "1234", indicator2, transaction);
      expect(sitePolygonService.updateIndicator).toHaveBeenNthCalledWith(3, "2345", indicator2, transaction);
    });
  });

  describe("deleteOne", () => {
    it("should throw UnauthorizedException when user is not authorized", async () => {
      const sitePolygon = await SitePolygonFactory.build();
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(sitePolygon);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.deleteOne(sitePolygon.uuid)).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("delete", sitePolygon);
      expect(sitePolygonService.deleteSitePolygon).not.toHaveBeenCalled();
    });

    it("should successfully delete a site polygon when authorized", async () => {
      const sitePolygon = await SitePolygonFactory.build();
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(sitePolygon);
      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonService.deleteSitePolygon.mockResolvedValue(undefined);

      const result = await controller.deleteOne(sitePolygon.uuid);

      expect(policyService.authorize).toHaveBeenCalledWith("delete", sitePolygon);
      expect(sitePolygonService.deleteSitePolygon).toHaveBeenCalledWith(sitePolygon.uuid);
      expect(result).toHaveProperty("meta");
      expect(result.meta).toHaveProperty("resourceType", "sitePolygons");
      expect(result.meta).toHaveProperty("resourceIds", [sitePolygon.uuid]);
    });

    it("should throw NotFoundException when site polygon is not found", async () => {
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(null);
      policyService.authorize.mockResolvedValue(undefined);

      await expect(controller.deleteOne("non-existent-uuid")).rejects.toThrow(NotFoundException);
      expect(policyService.authorize).not.toHaveBeenCalled();
      expect(sitePolygonService.deleteSitePolygon).not.toHaveBeenCalled();
    });
  });

  describe("bulkDelete", () => {
    const bulkDeletePayload = (ids: string[]): SitePolygonBulkDeleteBodyDto => ({
      data: ids.map(id => ({ type: "sitePolygons", id }))
    });

    it("should throw NotFoundException when no polygons are found", async () => {
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([]);

      await expect(controller.bulkDelete(bulkDeletePayload(["missing-uuid"]))).rejects.toThrow(NotFoundException);
      expect(policyService.authorize).not.toHaveBeenCalled();
      expect(sitePolygonService.bulkDeleteSitePolygons).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when some requested polygons are missing", async () => {
      const sitePolygon = await SitePolygonFactory.build({ uuid: "found-uuid" });
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);

      await expect(controller.bulkDelete(bulkDeletePayload(["found-uuid", "missing-uuid"]))).rejects.toThrow(
        "Site polygons not found for UUIDs: missing-uuid"
      );
      expect(policyService.authorize).not.toHaveBeenCalled();
      expect(sitePolygonService.bulkDeleteSitePolygons).not.toHaveBeenCalled();
    });

    it("should throw UnauthorizedException when delete authorization fails", async () => {
      const sitePolygon = await SitePolygonFactory.build({ uuid: "delete-me" });
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.bulkDelete(bulkDeletePayload(["delete-me"]))).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("delete", [sitePolygon]);
      expect(sitePolygonService.bulkDeleteSitePolygons).not.toHaveBeenCalled();
    });

    it("should authorize every polygon and return a deleted response", async () => {
      const sitePolygon1 = await SitePolygonFactory.build({ uuid: "delete-me-1" });
      const sitePolygon2 = await SitePolygonFactory.build({ uuid: "delete-me-2" });
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon1, sitePolygon2]);
      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonService.bulkDeleteSitePolygons.mockResolvedValue(["delete-me-1", "delete-me-2"]);

      const result = await controller.bulkDelete(bulkDeletePayload(["delete-me-1", "delete-me-2"]));

      expect(policyService.authorize).toHaveBeenCalledWith("delete", [sitePolygon1, sitePolygon2]);
      expect(sitePolygonService.bulkDeleteSitePolygons).toHaveBeenCalledWith([sitePolygon1, sitePolygon2]);
      expect(sitePolygonBulkQueue.add).not.toHaveBeenCalled();
      expect(serialize(result).meta).toHaveProperty("resourceIds", ["delete-me-1", "delete-me-2"]);
    });

    it("should delete a selection at the threshold in the request", async () => {
      const sitePolygons = await buildSelection(BULK_ASYNC_THRESHOLD);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue(sitePolygons);
      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonService.bulkDeleteSitePolygons.mockResolvedValue(sitePolygons.map(({ uuid }) => uuid));

      await controller.bulkDelete(bulkDeletePayload(sitePolygons.map(({ uuid }) => uuid)));

      expect(sitePolygonService.bulkDeleteSitePolygons).toHaveBeenCalledWith(sitePolygons);
      expect(sitePolygonBulkQueue.add).not.toHaveBeenCalled();
    });

    it("should queue a delayed job for a selection over the threshold", async () => {
      const sitePolygons = await buildSelection(BULK_ASYNC_THRESHOLD + 1);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue(sitePolygons);
      policyService.authorize.mockResolvedValue(undefined);
      const delayedJobResponse = buildDelayedJobResponse(new DelayedJob());
      const queueBulkDelete = jest
        .spyOn(SitePolygonBulkProcessor, "queueBulkDelete")
        .mockResolvedValue(delayedJobResponse);

      const result = await controller.bulkDelete(bulkDeletePayload(sitePolygons.map(({ uuid }) => uuid)));

      expect(policyService.authorize).toHaveBeenCalledWith("delete", sitePolygons);
      expect(queueBulkDelete).toHaveBeenCalledWith(sitePolygonBulkQueue, sitePolygons);
      expect(sitePolygonService.bulkDeleteSitePolygons).not.toHaveBeenCalled();
      expect(result).toBe(delayedJobResponse);
    });

    describe("with a selection", () => {
      const selection = { projectUuids: ["project-1"], hasOverlap: true };

      it("authorizes every selected polygon and always queues the delete", async () => {
        policyService.authorize.mockResolvedValue(undefined);
        const selected = await buildSelection(3);
        const findSelection = jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue(selected);
        const delayedJobResponse = buildDelayedJobResponse(new DelayedJob());
        const queueBulkDelete = jest
          .spyOn(SitePolygonBulkProcessor, "queueBulkDelete")
          .mockResolvedValue(delayedJobResponse);

        const result = await controller.bulkDelete({ selection });

        expect(findSelection).toHaveBeenCalledWith(selection, expect.arrayContaining(["primaryUuid", "createdBy"]));
        expect(policyService.authorize).toHaveBeenCalledWith("delete", selected);
        expect(queueBulkDelete).toHaveBeenCalledWith(sitePolygonBulkQueue, selected);
        expect(sitePolygonService.bulkDeleteSitePolygons).not.toHaveBeenCalled();
        expect(result).toBe(delayedJobResponse);
      });

      it("does not delete anything when the user may not delete the selection", async () => {
        policyService.authorize.mockRejectedValue(new UnauthorizedException());
        jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue(await buildSelection(2));
        const queueBulkDelete = jest.spyOn(SitePolygonBulkProcessor, "queueBulkDelete");

        await expect(controller.bulkDelete({ selection })).rejects.toThrow(UnauthorizedException);
        expect(queueBulkDelete).not.toHaveBeenCalled();
        expect(sitePolygonService.bulkDeleteSitePolygons).not.toHaveBeenCalled();
      });

      it("rejects an empty selection, and a body with neither or both of data and selection", async () => {
        jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue([]);

        await expect(controller.bulkDelete({ selection })).rejects.toThrow(BadRequestException);
        await expect(controller.bulkDelete({})).rejects.toThrow(BadRequestException);
        await expect(
          controller.bulkDelete({ data: [{ type: "sitePolygons", id: "polygon-0" }], selection })
        ).rejects.toThrow(BadRequestException);
        expect(policyService.authorize).not.toHaveBeenCalled();
      });
    });
  });

  describe("uploadGeometryFile", () => {
    beforeEach(() => {
      Object.defineProperty(policyService, "userId", {
        value: 1,
        writable: true,
        configurable: true
      });
    });

    it("should throw UnauthorizedException when authorization fails", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      await expect(controller.uploadGeometryFile(file, payload as GeometryUploadRequestDto)).rejects.toThrow(
        UnauthorizedException
      );
    });

    it("should throw NotFoundException when site is not found", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      jest.spyOn(Site, "findOne").mockResolvedValue(null);
      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "non-existent-uuid" } } };

      await expect(controller.uploadGeometryFile(file, payload as GeometryUploadRequestDto)).rejects.toThrow(
        NotFoundException
      );
      expect(geometryFileProcessingService.parseGeometryFile).not.toHaveBeenCalled();
    });

    it("should throw BadRequestException when file parsing fails", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const site = await SiteFactory.build({ uuid: "site-uuid", name: "Test Site" });
      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      const user = await UserFactory.build();
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      geometryFileProcessingService.parseGeometryFile.mockRejectedValue(
        new BadRequestException("Failed to parse file")
      );

      await expect(controller.uploadGeometryFile(file, payload as GeometryUploadRequestDto)).rejects.toThrow(
        BadRequestException
      );
    });

    it("should successfully upload geometry file and create delayed job", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const site = await SiteFactory.build({ uuid: "site-uuid", name: "Test Site" });
      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const geojson: FeatureCollection = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [0, 0],
                  [1, 0],
                  [1, 1],
                  [0, 1],
                  [0, 0]
                ]
              ]
            },
            properties: {}
          }
        ]
      };
      geometryFileProcessingService.parseGeometryFile.mockResolvedValue(geojson);

      const delayedJob = {
        id: 1,
        uuid: "job-uuid",
        isAcknowledged: false,
        name: "Geometry Upload",
        totalContent: 1,
        processedContent: 0,
        progressMessage: "Parsing geometry file...",
        createdBy: 1
      } as DelayedJob;
      jest.spyOn(DelayedJob, "create").mockResolvedValue(delayedJob);
      geometryUploadQueue.add.mockResolvedValue({} as Job);

      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      const result = await controller.uploadGeometryFile(file, payload as GeometryUploadRequestDto);

      expect(geometryFileProcessingService.parseGeometryFile).toHaveBeenCalledWith(file);
      expect(DelayedJob.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Geometry Upload",
          totalContent: 1,
          processedContent: 0,
          progressMessage: "Parsing geometry file...",
          createdBy: 1,
          metadata: {
            entity_id: site.id,
            entity_type: Site.LARAVEL_TYPE,
            entity_name: "Test Site"
          }
        })
      );
      expect(geometryUploadQueue.add).toHaveBeenCalledWith("geometryUpload", {
        delayedJobId: 1,
        siteId: "site-uuid",
        geojson,
        userId: 1,
        source: "terramatch",
        userFullName: "Test User",
        isAdminSession: false
      });
      const serialized = serialize(result);
      expect(serialized.data).toBeDefined();
      if (Array.isArray(serialized.data)) {
        expect(serialized.data[0].id).toBe("job-uuid");
      } else if (serialized.data != null) {
        expect(serialized.data.id).toBe("job-uuid");
      }
    });

    it("should handle user with null fullName", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const site = await SiteFactory.build({ uuid: "site-uuid", name: "Test Site" });
      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      const user = await UserFactory.build({ firstName: null, lastName: null });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const geojson: FeatureCollection = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [0, 0],
                  [1, 0],
                  [1, 1],
                  [0, 1],
                  [0, 0]
                ]
              ]
            },
            properties: {}
          }
        ]
      };
      geometryFileProcessingService.parseGeometryFile.mockResolvedValue(geojson);

      const delayedJob = {
        id: 1,
        uuid: "job-uuid",
        isAcknowledged: false,
        name: "Geometry Upload",
        totalContent: 1,
        processedContent: 0,
        progressMessage: "Parsing geometry file...",
        createdBy: 1
      } as DelayedJob;
      jest.spyOn(DelayedJob, "create").mockResolvedValue(delayedJob);
      geometryUploadQueue.add.mockResolvedValue({} as Job);

      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      await controller.uploadGeometryFile(file, payload as GeometryUploadRequestDto);

      expect(geometryUploadQueue.add).toHaveBeenCalledWith("geometryUpload", {
        delayedJobId: 1,
        siteId: "site-uuid",
        geojson,
        userId: 1,
        source: "terramatch",
        userFullName: null,
        isAdminSession: false
      });
    });
  });

  describe("compareGeometryFile", () => {
    const createGeoJSON = (features: Array<{ uuid?: string }>): FeatureCollection => ({
      type: "FeatureCollection",
      features: features.map(f => ({
        type: "Feature" as const,
        geometry: {
          type: "Polygon" as const,
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 1],
              [0, 0]
            ]
          ]
        },
        properties: f.uuid != null && f.uuid.length > 0 ? { uuid: f.uuid } : {}
      }))
    });

    it("should throw UnauthorizedException when authorization fails", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      await expect(controller.compareGeometryFile(file, payload as GeometryUploadRequestDto)).rejects.toThrow(
        UnauthorizedException
      );
    });

    it("should throw NotFoundException when site is not found", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      jest.spyOn(Site, "findOne").mockResolvedValue(null);
      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "non-existent-uuid" } } };

      await expect(controller.compareGeometryFile(file, payload as GeometryUploadRequestDto)).rejects.toThrow(
        NotFoundException
      );
    });

    it("should throw BadRequestException when file parsing fails", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const site = await SiteFactory.build({ uuid: "site-uuid" });
      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      geometryFileProcessingService.parseGeometryFile.mockRejectedValue(
        new BadRequestException("Failed to parse file")
      );
      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      await expect(controller.compareGeometryFile(file, payload as GeometryUploadRequestDto)).rejects.toThrow(
        BadRequestException
      );
    });

    it("should return comparison summary with existing UUIDs", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const site = await SiteFactory.build({ uuid: "site-uuid" });
      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      const geojson = createGeoJSON([{ uuid: "existing-uuid-1" }, { uuid: "new-uuid-1" }, {}]);
      geometryFileProcessingService.parseGeometryFile.mockResolvedValue(geojson);
      geometryUploadComparisonService.compareUploadedFeaturesWithExisting.mockResolvedValue({
        existingUuids: ["existing-uuid-1"],
        totalFeatures: 3,
        featuresForVersioning: 1,
        featuresForCreation: 2
      });

      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      const result = await controller.compareGeometryFile(file, payload as GeometryUploadRequestDto);
      const serialized = serialize(result);

      expect(geometryUploadComparisonService.compareUploadedFeaturesWithExisting).toHaveBeenCalledWith(
        geojson,
        "site-uuid"
      );
      expect(serialized.data).toBeDefined();
      if (Array.isArray(serialized.data)) {
        expect(serialized.data[0].attributes.existingUuids).toEqual(["existing-uuid-1"]);
        expect(serialized.data[0].attributes.totalFeatures).toBe(3);
        expect(serialized.data[0].attributes.featuresForVersioning).toBe(1);
        expect(serialized.data[0].attributes.featuresForCreation).toBe(2);
      }
    });
  });

  describe("uploadGeometryFileWithVersions", () => {
    beforeEach(() => {
      Object.defineProperty(policyService, "userId", {
        value: 1,
        writable: true,
        configurable: true
      });
    });

    const createGeoJSON = (): FeatureCollection => ({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature" as const,
          geometry: {
            type: "Polygon" as const,
            coordinates: [
              [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 1],
                [0, 0]
              ]
            ]
          },
          properties: { uuid: "existing-uuid", polyName: "Test Polygon" }
        }
      ]
    });

    it("should throw UnauthorizedException when authorization fails", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      await expect(
        controller.uploadGeometryFileWithVersions(file, payload as GeometryUploadRequestDto)
      ).rejects.toThrow(UnauthorizedException);
    });

    it("should throw NotFoundException when site is not found", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      jest.spyOn(Site, "findOne").mockResolvedValue(null);
      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "non-existent-uuid" } } };

      await expect(
        controller.uploadGeometryFileWithVersions(file, payload as GeometryUploadRequestDto)
      ).rejects.toThrow(NotFoundException);
    });

    it("should successfully upload with versioning and create delayed job", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const site = await SiteFactory.build({ uuid: "site-uuid", name: "Test Site" });
      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);
      const geojson = createGeoJSON();
      geometryFileProcessingService.parseGeometryFile.mockResolvedValue(geojson);

      const delayedJob = {
        id: 1,
        uuid: "job-uuid",
        isAcknowledged: false,
        name: "Geometry Upload with Versioning",
        totalContent: 1,
        processedContent: 0,
        progressMessage: "Parsing geometry file...",
        createdBy: 1
      } as DelayedJob;
      jest.spyOn(DelayedJob, "create").mockResolvedValue(delayedJob);
      geometryUploadQueue.add.mockResolvedValue({} as Job);

      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      const result = await controller.uploadGeometryFileWithVersions(file, payload as GeometryUploadRequestDto);

      expect(DelayedJob.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Geometry Upload with Versioning",
          totalContent: 1,
          createdBy: 1
        })
      );
      expect(geometryUploadQueue.add).toHaveBeenCalledWith("geometryUploadWithVersions", {
        delayedJobId: 1,
        siteId: "site-uuid",
        geojson,
        userId: 1,
        source: "terramatch",
        userFullName: "Test User",
        isAdminSession: false,
        canReviewPolygons: false
      });
      const serialized = serialize(result);
      expect(serialized.data).toBeDefined();
    });

    it("should pass the reviewer flag to the versioning job", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      jest.spyOn(Site, "findOne").mockResolvedValue(await SiteFactory.build({ uuid: "site-uuid", name: "Test Site" }));
      const user = await UserFactory.build({ firstName: "Test", lastName: "User", roles: ["admin-super"] });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);
      geometryFileProcessingService.parseGeometryFile.mockResolvedValue(createGeoJSON());
      jest.spyOn(DelayedJob, "create").mockResolvedValue({ id: 1, uuid: "job-uuid" } as DelayedJob);
      geometryUploadQueue.add.mockResolvedValue({} as Job);

      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      await controller.uploadGeometryFileWithVersions(file, payload as GeometryUploadRequestDto);

      expect(geometryUploadQueue.add).toHaveBeenCalledWith(
        "geometryUploadWithVersions",
        expect.objectContaining({ canReviewPolygons: true })
      );
    });
  });

  describe("uploadVersionForSitePolygon", () => {
    let originalSequelize: typeof SitePolygon.sequelize;

    beforeEach(() => {
      originalSequelize = SitePolygon.sequelize;
      Object.defineProperty(policyService, "userId", {
        value: 1,
        writable: true,
        configurable: true
      });
    });

    afterEach(() => {
      if (SitePolygon.sequelize !== originalSequelize) {
        Object.defineProperty(SitePolygon, "sequelize", {
          value: originalSequelize,
          writable: true,
          configurable: true
        });
      }
    });

    it("should successfully create version from uploaded file", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User" });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const newVersion = await SitePolygonFactory.build({ uuid: "new-version-uuid", id: 123 });
      sitePolygonCreationService.uploadVersionFromFile.mockResolvedValue(newVersion);
      sitePolygonService.loadAssociationDtos.mockResolvedValue({
        [newVersion.id]: {}
      });
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(newVersion, []));

      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      const result = await controller.uploadVersionForSitePolygon(
        "base-uuid",
        file,
        payload as GeometryUploadRequestDto
      );

      expect(sitePolygonCreationService.uploadVersionFromFile).toHaveBeenCalledWith(
        file,
        "base-uuid",
        "site-uuid",
        1,
        user.fullName,
        "terramatch",
        false,
        false
      );
      expect(sitePolygonService.loadAssociationDtos).toHaveBeenCalledWith([newVersion], true);
      const serialized = serialize(result);
      expect(serialized.data).toBeDefined();
    });

    it("should pass the reviewer flag when creating a version from an uploaded file", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const user = await UserFactory.build({ firstName: "Test", lastName: "User", roles: ["admin-super"] });
      user.getSourceFromRoles = jest.fn().mockReturnValue("terramatch");
      jest.spyOn(User, "findByPk").mockResolvedValue(user);

      const newVersion = await SitePolygonFactory.build({ uuid: "new-version-uuid", id: 123 });
      sitePolygonCreationService.uploadVersionFromFile.mockResolvedValue(newVersion);
      sitePolygonService.loadAssociationDtos.mockResolvedValue({ [newVersion.id]: {} });
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(newVersion, []));

      const file = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
      const payload = { data: { type: "sitePolygons", attributes: { siteId: "site-uuid" } } };

      await controller.uploadVersionForSitePolygon("base-uuid", file, payload as GeometryUploadRequestDto);

      expect(sitePolygonCreationService.uploadVersionFromFile).toHaveBeenCalledWith(
        file,
        "base-uuid",
        "site-uuid",
        1,
        user.fullName,
        "terramatch",
        true,
        true
      );
    });
  });

  describe("getVersions", () => {
    it("should throw UnauthorizedException when the user cannot read the loaded versions", async () => {
      const versions = [await SitePolygonFactory.build({ primaryUuid: "test-primary-uuid" })];
      versioningService.getVersionHistory.mockResolvedValue(versions);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.getVersions("test-primary-uuid")).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("read", versions);
      expect(sitePolygonService.loadAssociationDtos).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when polygon is not found", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      versioningService.getVersionHistory.mockResolvedValue([]);

      await expect(controller.getVersions("non-existent-primary-uuid")).rejects.toThrow(NotFoundException);
      expect(policyService.authorize).not.toHaveBeenCalled();
      expect(versioningService.getVersionHistory).toHaveBeenCalledWith("non-existent-primary-uuid");
    });

    it("should return all versions ordered by creation date", async () => {
      policyService.authorize.mockResolvedValue(undefined);

      const primaryUuid = "primary-uuid-123";

      const version1 = await SitePolygonFactory.build({
        uuid: "version-1-uuid",
        primaryUuid,
        createdAt: new Date("2024-01-01")
      });
      const version2 = await SitePolygonFactory.build({
        uuid: "version-2-uuid",
        primaryUuid,
        createdAt: new Date("2024-01-02")
      });
      const versions = [version2, version1];

      versioningService.getVersionHistory.mockResolvedValue(versions);
      sitePolygonService.loadAssociationDtos.mockResolvedValue({
        [version1.id]: {},
        [version2.id]: {}
      });
      sitePolygonService.buildLightDto.mockImplementation(sitePolygon => {
        return Promise.resolve(new SitePolygonLightDto(sitePolygon, []));
      });

      const result = serialize(await controller.getVersions(primaryUuid));

      expect(policyService.authorize).toHaveBeenCalledWith("read", versions);
      expect(versioningService.getVersionHistory).toHaveBeenCalledWith(primaryUuid);
      expect(sitePolygonService.loadAssociationDtos).toHaveBeenCalledWith(versions, true);
      expect(result.data).toBeDefined();
      expect(result.meta).toBeDefined();
      expect(result.meta?.indices).toBeDefined();
      expect(result.meta?.indices).toHaveLength(1);
      expect(result.meta?.indices?.[0].requestPath).toBe("/research/v3/sitePolygons/primary-uuid-123/versions");
      expect(result.meta?.indices?.[0].ids).toEqual(["version-2-uuid", "version-1-uuid"]);
      expect(result.meta?.indices?.[0].total).toBe(2);
    });
  });

  describe("updateVersion", () => {
    let originalSequelize: typeof SitePolygon.sequelize;
    let targetVersion: SitePolygon;

    beforeEach(async () => {
      originalSequelize = SitePolygon.sequelize;
      targetVersion = await SitePolygonFactory.build({ uuid: "test-uuid" });
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(targetVersion);
      Object.defineProperty(policyService, "userId", {
        value: 1,
        writable: true,
        configurable: true
      });
    });

    afterEach(() => {
      if (SitePolygon.sequelize !== originalSequelize) {
        Object.defineProperty(SitePolygon, "sequelize", {
          value: originalSequelize,
          writable: true,
          configurable: true
        });
      }
    });

    it("should throw UnauthorizedException when user is not authorized", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      const request: VersionUpdateBody = {
        data: {
          type: "sitePolygons",
          id: "test-uuid",
          attributes: {
            isActive: true
          }
        }
      };

      await expect(controller.updateVersion("test-uuid", request)).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("update", targetVersion);
      expect(versioningService.activateVersion).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when the version does not exist", async () => {
      jest.mocked(SitePolygon.findOne).mockResolvedValue(null);
      const request: VersionUpdateBody = {
        data: { type: "sitePolygons", id: "test-uuid", attributes: { isActive: true } }
      };

      await expect(controller.updateVersion("test-uuid", request)).rejects.toThrow(NotFoundException);
      expect(policyService.authorize).not.toHaveBeenCalled();
      expect(versioningService.activateVersion).not.toHaveBeenCalled();
    });

    it("should throw UnauthorizedException when userId is null", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      Object.defineProperty(policyService, "userId", {
        value: null,
        writable: true,
        configurable: true
      });
      const request: VersionUpdateBody = {
        data: {
          type: "sitePolygons",
          id: "test-uuid",
          attributes: {
            isActive: true
          }
        }
      };

      await expect(controller.updateVersion("test-uuid", request)).rejects.toThrow(UnauthorizedException);
    });

    it("should throw BadRequestException when id in path and payload do not match", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const request: VersionUpdateBody = {
        data: {
          type: "sitePolygons",
          id: "different-uuid",
          attributes: {
            isActive: true
          }
        }
      };

      await expect(controller.updateVersion("test-uuid", request)).rejects.toThrow(BadRequestException);
    });

    it("should throw BadRequestException when isActive is not true", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      const request: VersionUpdateBody = {
        data: {
          type: "sitePolygons",
          id: "test-uuid",
          attributes: {
            isActive: false
          }
        }
      };

      await expect(controller.updateVersion("test-uuid", request)).rejects.toThrow(BadRequestException);
    });

    it("should throw BadRequestException when database connection is not available", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      Object.defineProperty(SitePolygon, "sequelize", {
        value: null,
        writable: true,
        configurable: true
      });
      const request: VersionUpdateBody = {
        data: {
          type: "sitePolygons",
          id: "test-uuid",
          attributes: {
            isActive: true
          }
        }
      };

      await expect(controller.updateVersion("test-uuid", request)).rejects.toThrow(BadRequestException);
    });

    it("should successfully activate version without comment", async () => {
      policyService.authorize.mockResolvedValue(undefined);

      const activatedVersion = await SitePolygonFactory.build({
        uuid: "version-uuid",
        primaryUuid: "primary-uuid",
        versionName: "Test Version",
        isActive: true
      });

      const mockTransaction = {} as Transaction;
      const mockSequelize = {
        transaction: jest.fn().mockImplementation(callback => Promise.resolve(callback(mockTransaction)))
      };
      Object.defineProperty(SitePolygon, "sequelize", {
        value: mockSequelize,
        writable: true,
        configurable: true
      });

      versioningService.activateVersion.mockResolvedValue(activatedVersion);
      sitePolygonService.loadAssociationDtos.mockResolvedValue({
        [activatedVersion.id]: {}
      });
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(activatedVersion, []));

      const request: VersionUpdateBody = {
        data: {
          type: "sitePolygons",
          id: "version-uuid",
          attributes: {
            isActive: true
          }
        }
      };

      const result = await controller.updateVersion("version-uuid", request);

      expect(policyService.authorize).toHaveBeenCalledWith("update", targetVersion);
      expect(versioningService.activateVersion).toHaveBeenCalledWith("version-uuid", 1, mockTransaction);
      expect(versioningService.trackChange).not.toHaveBeenCalled();
      expect(result.data).toBeDefined();
    });

    it("should successfully activate version with comment", async () => {
      policyService.authorize.mockResolvedValue(undefined);

      const activatedVersion = await SitePolygonFactory.build({
        uuid: "version-uuid",
        primaryUuid: "primary-uuid",
        versionName: "Test Version",
        isActive: true
      });

      const mockTransaction = {} as Transaction;
      const mockSequelize = {
        transaction: jest.fn().mockImplementation(callback => Promise.resolve(callback(mockTransaction)))
      };
      Object.defineProperty(SitePolygon, "sequelize", {
        value: mockSequelize,
        writable: true,
        configurable: true
      });

      versioningService.activateVersion.mockResolvedValue(activatedVersion);
      versioningService.trackChange.mockResolvedValue();
      sitePolygonService.loadAssociationDtos.mockResolvedValue({
        [activatedVersion.id]: {}
      });
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(activatedVersion, []));

      const request: VersionUpdateBody = {
        data: {
          type: "sitePolygons",
          id: "version-uuid",
          attributes: {
            isActive: true,
            comment: "Reverting to previous version"
          }
        }
      };

      const result = await controller.updateVersion("version-uuid", request);

      expect(policyService.authorize).toHaveBeenCalledWith("update", targetVersion);
      expect(versioningService.activateVersion).toHaveBeenCalledWith("version-uuid", 1, mockTransaction);
      expect(versioningService.trackChange).toHaveBeenCalledWith(
        activatedVersion.primaryUuid,
        activatedVersion.versionName ?? "Unknown",
        "Comment: Reverting to previous version",
        1,
        "update",
        undefined,
        undefined,
        mockTransaction
      );
      expect(result.data).toBeDefined();
    });

    it("should not track change when comment is empty string", async () => {
      policyService.authorize.mockResolvedValue(undefined);

      const activatedVersion = await SitePolygonFactory.build({
        uuid: "version-uuid",
        primaryUuid: "primary-uuid",
        versionName: "Test Version",
        isActive: true
      });

      const mockTransaction = {} as Transaction;
      const mockSequelize = {
        transaction: jest.fn().mockImplementation(callback => Promise.resolve(callback(mockTransaction)))
      };
      Object.defineProperty(SitePolygon, "sequelize", {
        value: mockSequelize,
        writable: true,
        configurable: true
      });

      versioningService.activateVersion.mockResolvedValue(activatedVersion);
      sitePolygonService.loadAssociationDtos.mockResolvedValue({
        [activatedVersion.id]: {}
      });
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(activatedVersion, []));

      const request: VersionUpdateBody = {
        data: {
          type: "sitePolygons",
          id: "version-uuid",
          attributes: {
            isActive: true,
            comment: ""
          }
        }
      };

      await controller.updateVersion("version-uuid", request);

      expect(versioningService.trackChange).not.toHaveBeenCalled();
    });

    it("should not track change when comment is null", async () => {
      policyService.authorize.mockResolvedValue(undefined);

      const activatedVersion = await SitePolygonFactory.build({
        uuid: "version-uuid",
        primaryUuid: "primary-uuid",
        versionName: "Test Version",
        isActive: true
      });

      const mockTransaction = {} as Transaction;
      const mockSequelize = {
        transaction: jest.fn().mockImplementation(callback => Promise.resolve(callback(mockTransaction)))
      };
      Object.defineProperty(SitePolygon, "sequelize", {
        value: mockSequelize,
        writable: true,
        configurable: true
      });

      versioningService.activateVersion.mockResolvedValue(activatedVersion);
      sitePolygonService.loadAssociationDtos.mockResolvedValue({
        [activatedVersion.id]: {}
      });
      sitePolygonService.buildLightDto.mockResolvedValue(new SitePolygonLightDto(activatedVersion, []));

      const request: VersionUpdateBody = {
        data: {
          type: "sitePolygons",
          id: "version-uuid",
          attributes: {
            isActive: true
          }
        }
      };

      await controller.updateVersion("version-uuid", request);

      expect(versioningService.trackChange).not.toHaveBeenCalled();
    });
  });

  describe("deleteVersion", () => {
    it("should throw UnauthorizedException when user is not authorized", async () => {
      const sitePolygon = await SitePolygonFactory.build();
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(sitePolygon);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.deleteVersion(sitePolygon.uuid)).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("delete", sitePolygon);
      expect(sitePolygonService.deleteSingleVersion).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when polygon is not found", async () => {
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(null);
      policyService.authorize.mockResolvedValue(undefined);

      await expect(controller.deleteVersion("non-existent-uuid")).rejects.toThrow(NotFoundException);
      expect(sitePolygonService.deleteSingleVersion).not.toHaveBeenCalled();
    });

    it("should successfully delete a version when authorized", async () => {
      const sitePolygon = await SitePolygonFactory.build();
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(sitePolygon);
      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonService.deleteSingleVersion.mockResolvedValue(undefined);

      const result = await controller.deleteVersion(sitePolygon.uuid);

      expect(policyService.authorize).toHaveBeenCalledWith("delete", sitePolygon);
      expect(sitePolygonService.deleteSingleVersion).toHaveBeenCalledWith(sitePolygon.uuid);
      expect(result).toHaveProperty("meta");
      expect(result.meta).toHaveProperty("resourceType", "sitePolygons");
      expect(result.meta).toHaveProperty("resourceIds", [sitePolygon.uuid]);
    });
  });

  describe("createGeoJsonExport", () => {
    const payload = {
      data: { type: "geojsonExports", attributes: { projectUuids: ["project-uuid"] } }
    } as GeoJsonExportBodyDto;

    it("authorizes, validates the scope and queues the export", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getExportTarget.mockResolvedValue({ entityName: "Project", entityType: "project" });
      const delayedJob = await DelayedJob.create({ name: "Polygon GeoJSON Export" });
      const queueExport = jest
        .spyOn(GeoJsonExportProcessor, "queueExport")
        .mockResolvedValue(buildDelayedJobResponse(delayedJob));

      const result = serialize(await controller.createGeoJsonExport(payload));

      expect(policyService.authorize).toHaveBeenCalledWith("read", SitePolygon);
      expect(geoJsonExportService.getExportTarget).toHaveBeenCalledWith({ projectUuids: ["project-uuid"] });
      expect(queueExport).toHaveBeenCalledWith(
        geoJsonExportQueue,
        { projectUuids: ["project-uuid"] },
        "Project",
        "project",
        "geojson"
      );
      expect((result.data as Resource).id).toBe(delayedJob.uuid);
    });

    it("does not queue an export when authorization fails", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      const queueExport = jest.spyOn(GeoJsonExportProcessor, "queueExport");

      await expect(controller.createGeoJsonExport(payload)).rejects.toThrow(UnauthorizedException);
      expect(geoJsonExportService.getExportTarget).not.toHaveBeenCalled();
      expect(queueExport).not.toHaveBeenCalled();
    });

    it("does not queue an export for an invalid scope", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getExportTarget.mockRejectedValue(new BadRequestException());
      const queueExport = jest.spyOn(GeoJsonExportProcessor, "queueExport");

      await expect(controller.createGeoJsonExport(payload)).rejects.toThrow(BadRequestException);
      expect(queueExport).not.toHaveBeenCalled();
    });
  });

  describe("createGeoJsonExport with format", () => {
    const payload = {
      data: { type: "geojsonExports", attributes: { siteUuids: ["site-uuid"], format: "csv" } }
    } as GeoJsonExportBodyDto;

    it("queues a csv export for the scope when the format is csv", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getExportTarget.mockResolvedValue({ entityName: "Site", entityType: "site" });
      const delayedJob = await DelayedJob.create({ name: "Polygon Export" });
      const queueExport = jest
        .spyOn(GeoJsonExportProcessor, "queueExport")
        .mockResolvedValue(buildDelayedJobResponse(delayedJob));

      const result = serialize(await controller.createGeoJsonExport(payload));

      expect(policyService.authorize).toHaveBeenCalledWith("read", SitePolygon);
      expect(geoJsonExportService.getExportTarget).toHaveBeenCalledWith({ siteUuids: ["site-uuid"] });
      expect(queueExport).toHaveBeenCalledWith(geoJsonExportQueue, { siteUuids: ["site-uuid"] }, "Site", "site", "csv");
      expect((result.data as Resource).id).toBe(delayedJob.uuid);
    });
  });

  describe("getGeoJson", () => {
    const mockFeatureCollection: FeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [0, 0],
                [0, 1],
                [1, 1],
                [1, 0],
                [0, 0]
              ]
            ]
          } as Polygon,
          properties: {
            uuid: "polygon-uuid-123",
            polyName: "Test Polygon",
            siteId: "site-uuid-123"
          }
        }
      ]
    };

    it("should return GeoJSON FeatureCollection for single polygon", async () => {
      const query: GeoJsonQueryDto = {
        uuid: "polygon-uuid-123"
      };

      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getGeoJson.mockResolvedValue(mockFeatureCollection);

      const result = serialize(await controller.getGeoJson(query));

      expect(policyService.authorize).toHaveBeenCalledWith("read", SitePolygon);
      expect(geoJsonExportService.getGeoJson).toHaveBeenCalledWith(query);
      expect(result).toHaveProperty("data");
      expect(result.data).toBeDefined();
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data).toHaveProperty("type", "geojsonExports");
        expect(result.data).toHaveProperty("attributes");
        expect(result.data.attributes).toHaveProperty("type", "FeatureCollection");
        expect(result.data.attributes).toHaveProperty("features");
        expect(Array.isArray(result.data.attributes.features)).toBe(true);
      }
    });

    it("should return GeoJSON FeatureCollection for site polygons", async () => {
      const query: GeoJsonQueryDto = {
        siteUuid: "site-uuid-123"
      };

      const multiFeatureCollection: FeatureCollection = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [0, 0],
                  [0, 1],
                  [1, 1],
                  [1, 0],
                  [0, 0]
                ]
              ]
            } as Polygon,
            properties: {
              uuid: "polygon-uuid-1",
              polyName: "Polygon 1",
              siteId: "site-uuid-123"
            }
          },
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [2, 2],
                  [2, 3],
                  [3, 3],
                  [3, 2],
                  [2, 2]
                ]
              ]
            } as Polygon,
            properties: {
              uuid: "polygon-uuid-2",
              polyName: "Polygon 2",
              siteId: "site-uuid-123"
            }
          }
        ]
      };

      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getGeoJson.mockResolvedValue(multiFeatureCollection);

      const result = serialize(await controller.getGeoJson(query));

      expect(policyService.authorize).toHaveBeenCalledWith("read", SitePolygon);
      expect(geoJsonExportService.getGeoJson).toHaveBeenCalledWith(query);
      expect(result.data).toBeDefined();
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data.attributes.features).toHaveLength(2);
      }
    });

    it("should use uuid as resourceId when provided", async () => {
      const query: GeoJsonQueryDto = {
        uuid: "polygon-uuid-123"
      };

      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getGeoJson.mockResolvedValue(mockFeatureCollection);

      const result = serialize(await controller.getGeoJson(query));

      expect(result.data).toBeDefined();
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data).toHaveProperty("id", "polygon-uuid-123");
      }
    });

    it("should use siteUuid as resourceId when provided", async () => {
      const query: GeoJsonQueryDto = {
        siteUuid: "site-uuid-123"
      };

      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getGeoJson.mockResolvedValue(mockFeatureCollection);

      const result = serialize(await controller.getGeoJson(query));

      expect(result.data).toBeDefined();
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data).toHaveProperty("id", "site-uuid-123");
      }
    });

    it("should throw UnauthorizedException when user is not authorized", async () => {
      const query: GeoJsonQueryDto = {
        uuid: "polygon-uuid-123"
      };

      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.getGeoJson(query)).rejects.toThrow(UnauthorizedException);
      expect(geoJsonExportService.getGeoJson).not.toHaveBeenCalled();
    });

    it("should propagate BadRequestException from service", async () => {
      const query: GeoJsonQueryDto = {
        uuid: "polygon-uuid-123",
        siteUuid: "site-uuid-123"
      };

      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getGeoJson.mockRejectedValue(
        new BadRequestException("Cannot provide both uuid and siteUuid")
      );

      await expect(controller.getGeoJson(query)).rejects.toThrow(BadRequestException);
    });

    it("should propagate NotFoundException from service", async () => {
      const query: GeoJsonQueryDto = {
        uuid: "non-existent-uuid"
      };

      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getGeoJson.mockRejectedValue(new NotFoundException("Polygon geometry not found"));

      await expect(controller.getGeoJson(query)).rejects.toThrow(NotFoundException);
    });

    it("should handle empty FeatureCollection", async () => {
      const query: GeoJsonQueryDto = {
        siteUuid: "site-uuid-123"
      };

      const emptyFeatureCollection: FeatureCollection = {
        type: "FeatureCollection",
        features: []
      };

      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getGeoJson.mockResolvedValue(emptyFeatureCollection);

      const result = serialize(await controller.getGeoJson(query));

      expect(result.data).toBeDefined();
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data.attributes.features).toHaveLength(0);
        expect(result.data).toHaveProperty("id", "site-uuid-123");
      }
    });

    it("should return GeoJSON FeatureCollection for project polygons", async () => {
      const query: GeoJsonQueryDto = {
        projectUuid: "project-uuid-123"
      };

      const projectFeatureCollection: FeatureCollection = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [0, 0],
                  [0, 1],
                  [1, 1],
                  [1, 0],
                  [0, 0]
                ]
              ]
            } as Polygon,
            properties: {
              uuid: "polygon-uuid-1",
              polyName: "Project Polygon 1",
              siteId: "site-uuid-1"
            }
          },
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [2, 2],
                  [2, 3],
                  [3, 3],
                  [3, 2],
                  [2, 2]
                ]
              ]
            } as Polygon,
            properties: {
              uuid: "polygon-uuid-2",
              polyName: "Project Polygon 2",
              siteId: "site-uuid-1"
            }
          },
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [4, 4],
                  [4, 5],
                  [5, 5],
                  [5, 4],
                  [4, 4]
                ]
              ]
            } as Polygon,
            properties: {
              uuid: "polygon-uuid-3",
              polyName: "Project Polygon 3",
              siteId: "site-uuid-2"
            }
          }
        ]
      };

      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getGeoJson.mockResolvedValue(projectFeatureCollection);

      const result = serialize(await controller.getGeoJson(query));

      expect(policyService.authorize).toHaveBeenCalledWith("read", SitePolygon);
      expect(geoJsonExportService.getGeoJson).toHaveBeenCalledWith(query);
      expect(result.data).toBeDefined();
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data.attributes.features).toHaveLength(3);
      }
    });

    it("should use projectUuid as resourceId when provided", async () => {
      const query: GeoJsonQueryDto = {
        projectUuid: "project-uuid-123"
      };

      policyService.authorize.mockResolvedValue(undefined);
      geoJsonExportService.getGeoJson.mockResolvedValue(mockFeatureCollection);

      const result = serialize(await controller.getGeoJson(query));

      expect(result.data).toBeDefined();
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data).toHaveProperty("id", "project-uuid-123");
      }
    });
  });

  describe("mapIndex", () => {
    const mapIndexDto = new SitePolygonMapIndexDto([
      {
        uuid: "sp-1",
        polygonUuid: "poly-1",
        siteId: "site-1",
        status: "approved",
        name: "Poly One",
        numTrees: 100,
        calcArea: 1.5,
        validationStatus: "passed",
        practice: ["tree-planting"],
        targetSys: "natural-forest",
        disturbanceReportUuid: null
      },
      {
        uuid: "sp-2",
        polygonUuid: "poly-2",
        siteId: "site-1",
        status: "draft",
        name: "Poly Two",
        numTrees: null,
        calcArea: null,
        validationStatus: null,
        practice: null,
        targetSys: null,
        disturbanceReportUuid: "report-uuid-1"
      }
    ]);

    it("should throw UnauthorizedException when authorization fails", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.mapIndex({ siteId: ["site-1"] })).rejects.toThrow(UnauthorizedException);
      expect(sitePolygonMapIndexService.getMapIndex).not.toHaveBeenCalled();
    });

    it("should return a single sparse sitePolygonMapIndexes resource", async () => {
      const query: SitePolygonMapIndexQueryDto = { siteId: ["site-uuid-123"] };

      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonMapIndexService.getMapIndex.mockResolvedValue(mapIndexDto);
      sitePolygonMapIndexService.getResourceId.mockReturnValue(getStableRequestQuery(query));

      const result = serialize(await controller.mapIndex(query));

      expect(policyService.authorize).toHaveBeenCalledWith("read", SitePolygon);
      expect(sitePolygonMapIndexService.getMapIndex).toHaveBeenCalledWith(query);
      expect(sitePolygonMapIndexService.getResourceId).toHaveBeenCalledWith(query);
      expect(result.data).toBeDefined();
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data).toHaveProperty("type", "sitePolygonMapIndexes");
        expect(result.data).toHaveProperty("id", getStableRequestQuery(query));
        expect(result.data.attributes).toEqual({
          polygons: [
            {
              uuid: "sp-1",
              polygonUuid: "poly-1",
              siteId: "site-1",
              status: "approved",
              name: "Poly One",
              numTrees: 100,
              calcArea: 1.5,
              validationStatus: "passed",
              practice: ["tree-planting"],
              targetSys: "natural-forest",
              disturbanceReportUuid: null
            },
            {
              uuid: "sp-2",
              polygonUuid: "poly-2",
              siteId: "site-1",
              status: "draft",
              name: "Poly Two",
              numTrees: null,
              calcArea: null,
              validationStatus: null,
              practice: null,
              targetSys: null,
              disturbanceReportUuid: "report-uuid-1"
            }
          ],
          total: 2
        });
        const polygons = result.data.attributes.polygons as unknown as Array<Record<string, unknown>>;
        expect(Object.keys(polygons[0]).sort()).toEqual([
          "calcArea",
          "disturbanceReportUuid",
          "name",
          "numTrees",
          "polygonUuid",
          "practice",
          "siteId",
          "status",
          "targetSys",
          "uuid",
          "validationStatus"
        ]);
      }
    });

    it("should identify a project-scoped resource", async () => {
      const query: SitePolygonMapIndexQueryDto = { projectId: ["project-uuid-123"] };

      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonMapIndexService.getMapIndex.mockResolvedValue(new SitePolygonMapIndexDto([]));
      sitePolygonMapIndexService.getResourceId.mockReturnValue(getStableRequestQuery(query));

      const result = serialize(await controller.mapIndex(query));

      expect(sitePolygonMapIndexService.getMapIndex).toHaveBeenCalledWith(query);
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data).toHaveProperty("id", getStableRequestQuery(query));
        expect(result.data.attributes).toEqual({ polygons: [], total: 0 });
      }
    });
  });

  describe("summary", () => {
    const summaryDto = new SitePolygonSummaryDto({
      sumNumTrees: 15,
      sumCalcArea: 3.5,
      minCalcArea: 1.25,
      maxCalcArea: 2.25,
      totalPolygons: 2,
      countByStatus: {
        draft: 1,
        "pending-approval": 0,
        "information-required": 0,
        approved: 1
      }
    });

    it("should throw UnauthorizedException when authorization fails", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.summary({ siteId: ["site-1"] })).rejects.toThrow(UnauthorizedException);
      expect(sitePolygonSummaryService.getSummary).not.toHaveBeenCalled();
    });

    it("should return a single sitePolygonSummaries resource", async () => {
      const query: SitePolygonSummaryQueryDto = {
        siteId: ["site-uuid-123"],
        indicatorSlug: ["treeCoverLoss"]
      };

      policyService.authorize.mockResolvedValue(undefined);
      sitePolygonSummaryService.getSummary.mockResolvedValue(summaryDto);
      sitePolygonSummaryService.getResourceId.mockReturnValue(getStableRequestQuery(query));

      const result = serialize(await controller.summary(query));

      expect(policyService.authorize).toHaveBeenCalledWith("read", SitePolygon);
      expect(sitePolygonSummaryService.getSummary).toHaveBeenCalledWith(query);
      expect(sitePolygonSummaryService.getResourceId).toHaveBeenCalledWith(query);
      if (!Array.isArray(result.data) && result.data != null) {
        expect(result.data).toHaveProperty("type", "sitePolygonSummaries");
        expect(result.data).toHaveProperty("id", getStableRequestQuery(query));
        expect(result.data.attributes).toEqual({
          sumNumTrees: 15,
          sumCalcArea: 3.5,
          minCalcArea: 1.25,
          maxCalcArea: 2.25,
          totalPolygons: 2,
          countByStatus: {
            draft: 1,
            "pending-approval": 0,
            "information-required": 0,
            approved: 1
          }
        });
      }
    });
  });
});
