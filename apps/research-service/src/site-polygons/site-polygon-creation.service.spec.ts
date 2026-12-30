import { Test, TestingModule } from "@nestjs/testing";
import { SitePolygonCreationService } from "./site-polygon-creation.service";
import { PolygonGeometryCreationService } from "./polygon-geometry-creation.service";
import { PointGeometryCreationService } from "./point-geometry-creation.service";
import { DuplicateGeometryValidator } from "../validations/validators/duplicate-geometry.validator";
import { VoronoiService } from "../voronoi/voronoi.service";
import { SitePolygonVersioningService } from "./site-polygon-versioning.service";
import { GeometryFileProcessingService } from "./geometry-file-processing.service";
import {
  Site,
  SitePolygon,
  PolygonGeometry,
  SitePolygonData,
  CriteriaSite
} from "@terramatch-microservices/database/entities";
import {
  CreateSitePolygonBatchRequestDto,
  Feature,
  AttributeChangesDto,
  CreateSitePolygonRequestDto
} from "./dto/create-site-polygon-request.dto";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { CRITERIA_ID_TO_VALIDATION_TYPE } from "@terramatch-microservices/database/constants";
import { FeatureCollection } from "geojson";
import { EventService } from "@terramatch-microservices/common/events/event.service";
import { Op, Transaction } from "sequelize";
import { BoundingBoxService } from "../bounding-boxes/bounding-box.service";
import { GwcTileInvalidationService } from "@terramatch-microservices/common/gwc/gwc-tile-invalidation.service";
import { PolygonAttributeValuesService } from "./polygon-attribute-values.service";

const mockTransaction = {
  commit: jest.fn(),
  rollback: jest.fn()
};

const mockSequelize = {
  transaction: jest.fn().mockResolvedValue(mockTransaction)
};

describe("SitePolygonCreationService", () => {
  let service: SitePolygonCreationService;
  let polygonGeometryService: PolygonGeometryCreationService;
  let duplicateGeometryValidator: DuplicateGeometryValidator;
  let pointGeometryService: PointGeometryCreationService;
  let voronoiService: VoronoiService;
  let geometryFileProcessingService: GeometryFileProcessingService;
  let eventService: EventService;
  let versioningService: SitePolygonVersioningService;
  let boundingBoxService: BoundingBoxService;
  let gwcTileInvalidationService: GwcTileInvalidationService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SitePolygonCreationService,
        {
          provide: PolygonGeometryCreationService,
          useValue: {
            createGeometriesFromFeatures: jest.fn(),
            bulkUpdateSitePolygonCentroids: jest.fn().mockResolvedValue(undefined),
            bulkUpdateSitePolygonAreas: jest.fn().mockResolvedValue(undefined),
            bulkUpdateProjectCentroids: jest.fn().mockResolvedValue(undefined)
          }
        },
        {
          provide: PointGeometryCreationService,
          useValue: {
            createPointGeometriesFromFeatures: jest.fn().mockResolvedValue([])
          }
        },
        {
          provide: DuplicateGeometryValidator,
          useValue: {
            checkNewFeaturesDuplicates: jest.fn().mockResolvedValue({
              valid: true,
              duplicates: []
            }),
            checkNewPointsDuplicates: jest.fn().mockResolvedValue({
              duplicateIndexToUuid: new Map()
            })
          }
        },
        {
          provide: VoronoiService,
          useValue: {
            transformPointsToPolygons: jest.fn().mockResolvedValue([])
          }
        },
        {
          provide: SitePolygonVersioningService,
          useValue: {
            validateVersioningEligibility: jest.fn(),
            validateBulkVersioningEligibility: jest.fn(),
            createVersions: jest.fn(),
            createVersion: jest.fn(),
            generateVersionName: jest.fn()
          }
        },
        {
          provide: PolygonAttributeValuesService,
          useValue: {
            pickMatchingFromProperties: jest.fn().mockResolvedValue({}),
            pickMatchingFromPropertiesBatch: jest.fn().mockResolvedValue([]),
            upsert: jest.fn().mockResolvedValue(undefined),
            bulkUpsert: jest.fn().mockResolvedValue(undefined),
            filterNonNullAttributes: jest.fn((attrs: Record<string, unknown>) =>
              Object.fromEntries(Object.entries(attrs).filter(([, value]) => value != null))
            ),
            getActiveKeysByFrameworkKeys: jest.fn().mockResolvedValue(new Map()),
            ingestFromProperties: jest.fn().mockResolvedValue({})
          }
        },
        {
          provide: GeometryFileProcessingService,
          useValue: {
            parseGeometryFile: jest.fn()
          }
        },
        {
          provide: EventService,
          useValue: {
            sendPolygonPushedViaApiAnalytics: jest.fn()
          }
        },
        {
          provide: BoundingBoxService,
          useValue: {
            getPolygonsBoundingBox: jest.fn().mockResolvedValue({ bbox: [0, 0, 1, 1] })
          }
        },
        {
          provide: GwcTileInvalidationService,
          useValue: {
            truncate: jest.fn().mockResolvedValue(undefined)
          }
        }
      ]
    }).compile();

    service = module.get<SitePolygonCreationService>(SitePolygonCreationService);
    polygonGeometryService = module.get<PolygonGeometryCreationService>(PolygonGeometryCreationService);
    duplicateGeometryValidator = module.get<DuplicateGeometryValidator>(DuplicateGeometryValidator);
    pointGeometryService = module.get<PointGeometryCreationService>(PointGeometryCreationService);
    voronoiService = module.get<VoronoiService>(VoronoiService);
    geometryFileProcessingService = module.get<GeometryFileProcessingService>(GeometryFileProcessingService);
    eventService = module.get<EventService>(EventService);
    versioningService = module.get<SitePolygonVersioningService>(SitePolygonVersioningService);
    boundingBoxService = module.get<BoundingBoxService>(BoundingBoxService);
    gwcTileInvalidationService = module.get<GwcTileInvalidationService>(GwcTileInvalidationService);

    Object.defineProperty(PolygonGeometry, "sequelize", {
      get: jest.fn(() => mockSequelize),
      configurable: true
    });

    jest.spyOn(CriteriaSite, "destroy").mockResolvedValue(0);
    jest
      .spyOn(Site, "findOne")
      .mockResolvedValue({ uuid: "site-uuid-1", frameworkKey: "terrafund-non-profits" } as Site);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const createMockRequest = (features: Feature[]): CreateSitePolygonBatchRequestDto => ({
    geometries: [
      {
        type: "FeatureCollection",
        features
      }
    ]
  });

  describe("createSitePolygons", () => {
    const mockUserId = 1;

    it("should create site polygons successfully", async () => {
      const mockFeature: Feature = {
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
        },
        properties: {
          site_id: "site-uuid-1",
          poly_name: "Test Polygon"
        }
      };

      const request = createMockRequest([mockFeature]);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);

      jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
        uuids: ["polygon-uuid-1"],
        areas: [10.5]
      });

      const mockSitePolygon = {
        uuid: "site-polygon-uuid-1",
        siteUuid: "site-uuid-1",
        polygonUuid: "polygon-uuid-1",
        polyName: "Test Polygon"
      } as SitePolygon;

      jest.spyOn(SitePolygon, "bulkCreate").mockResolvedValue([mockSitePolygon]);

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);

      const result = await service.createSitePolygons(request, mockUserId, "test", null);

      expect(result.data).toHaveLength(1);
      expect(result.data[0].uuid).toBe("site-polygon-uuid-1");
      expect(result.data[0].siteUuid).toBe("site-uuid-1");
      expect(result.data[0].polygonUuid).toBe("polygon-uuid-1");
      expect(eventService.sendPolygonPushedViaApiAnalytics).not.toHaveBeenCalled();
      expect(boundingBoxService.getPolygonsBoundingBox).toHaveBeenCalledWith(["polygon-uuid-1"]);
      expect(gwcTileInvalidationService.truncate).toHaveBeenCalledWith([0, 0, 1, 1], ["active"]);
    });

    it("should not invalidate GWC when no new polygons were created (all duplicates)", async () => {
      const mockFeature: Feature = {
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
        },
        properties: {
          site_id: "site-uuid-1",
          poly_name: "Test Polygon"
        }
      };

      const request = createMockRequest([mockFeature]);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);
      jest.spyOn(duplicateGeometryValidator, "checkNewFeaturesDuplicates").mockResolvedValue({
        valid: false,
        duplicates: [{ index: 0, existing_uuid: "existing-polygon-uuid" }]
      });
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([
        {
          uuid: "existing-site-polygon-uuid",
          polygonUuid: "existing-polygon-uuid",
          isActive: true
        } as SitePolygon
      ]);

      await service.createSitePolygons(request, mockUserId, "test", null);

      expect(boundingBoxService.getPolygonsBoundingBox).not.toHaveBeenCalled();
      expect(gwcTileInvalidationService.truncate).not.toHaveBeenCalled();
    });

    it("should send GA4 polygon_pushed_via_api analytics for API partner sources", async () => {
      const mockFeature: Feature = {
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
        },
        properties: {
          site_id: "site-uuid-1",
          poly_name: "Test Polygon"
        }
      };

      const request = createMockRequest([mockFeature]);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);

      jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
        uuids: ["polygon-uuid-1"],
        areas: [10.5]
      });

      const mockSitePolygon = {
        uuid: "site-polygon-uuid-1",
        siteUuid: "site-uuid-1",
        polygonUuid: "polygon-uuid-1",
        polyName: "Test Polygon",
        source: "greenhouse"
      } as SitePolygon;

      jest.spyOn(SitePolygon, "bulkCreate").mockResolvedValue([mockSitePolygon]);
      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);

      await service.createSitePolygons(request, mockUserId, "greenhouse", null);

      expect(eventService.sendPolygonPushedViaApiAnalytics).toHaveBeenCalledWith("greenhouse", {
        entity_type: "site",
        entity_id: "site-uuid-1",
        polygon_id: "polygon-uuid-1",
        polygon_source: "api",
        partner_id: "greenhouse"
      });
    });

    it("should handle MultiPolygon geometries", async () => {
      const mockFeature: Feature = {
        type: "Feature",
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [
              [
                [0, 0],
                [0, 1],
                [1, 1],
                [1, 0],
                [0, 0]
              ]
            ],
            [
              [
                [2, 2],
                [2, 3],
                [3, 3],
                [3, 2],
                [2, 2]
              ]
            ]
          ]
        },
        properties: {
          site_id: "site-uuid-1"
        }
      };

      const request = createMockRequest([mockFeature]);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);

      jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
        uuids: ["polygon-uuid-1", "polygon-uuid-2"],
        areas: [10.5, 8.3]
      });

      jest
        .spyOn(SitePolygon, "bulkCreate")
        .mockResolvedValue([
          { uuid: "site-polygon-uuid-1", polyName: null } as SitePolygon,
          { uuid: "site-polygon-uuid-2", polyName: null } as SitePolygon
        ]);

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);

      const result = await service.createSitePolygons(request, mockUserId, "test", null);

      expect(result.data).toHaveLength(2);
      expect(polygonGeometryService.createGeometriesFromFeatures).toHaveBeenCalled();
      expect(SitePolygon.update).toHaveBeenCalledTimes(1);
      const [{ polyName }] = (SitePolygon.update as jest.Mock).mock.calls[0];
      expect(result.data.map(sitePolygon => sitePolygon.polyName)).toEqual([polyName, polyName]);
    });

    it("should group polygons by site and geometry type", async () => {
      const features: Feature[] = [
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
          },
          properties: { site_id: "site-1" }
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
          },
          properties: { site_id: "site-2" }
        },
        {
          type: "Feature",
          geometry: {
            type: "MultiPolygon",
            coordinates: [
              [
                [
                  [0, 0],
                  [0, 1],
                  [1, 1],
                  [1, 0],
                  [0, 0]
                ]
              ]
            ]
          },
          properties: { site_id: "site-1" }
        }
      ];

      const request = createMockRequest(features);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-1" } as Site, { uuid: "site-2" } as Site]);

      jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
        uuids: ["uuid-1", "uuid-2"],
        areas: [10, 20]
      });

      jest
        .spyOn(SitePolygon, "bulkCreate")
        .mockResolvedValue([
          { uuid: "sp-1", polyName: null } as SitePolygon,
          { uuid: "sp-2", polyName: null } as SitePolygon
        ]);

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);

      const result = await service.createSitePolygons(request, mockUserId, "test", null);

      expect(result.data.length).toBeGreaterThan(0);
    });
  });

  describe("grouping logic", () => {
    describe("duplicate validation", () => {
      const mockUserId = 1;

      it("should return validation data when duplicates are found", async () => {
        const mockFeature: Feature = {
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
          },
          properties: {
            site_id: "site-uuid-1",
            poly_name: "Test Polygon"
          }
        };

        const request = createMockRequest([mockFeature]);

        jest.spyOn(duplicateGeometryValidator, "checkNewFeaturesDuplicates").mockResolvedValue({
          valid: true,
          duplicates: []
        });

        jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);

        jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
          uuids: ["polygon-uuid-1"],
          areas: [10.5]
        });

        jest.spyOn(SitePolygon, "bulkCreate").mockResolvedValue([
          {
            uuid: "site-polygon-uuid-1",
            siteUuid: "site-uuid-1",
            polygonUuid: "polygon-uuid-1",
            polyName: null
          } as SitePolygon
        ]);

        jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);

        const result = await service.createSitePolygons(request, mockUserId, "test", null);

        expect(result.data).toHaveLength(1);
        expect(result.included).toHaveLength(0);
      });

      it("should include validation data when duplicates are found", async () => {
        const mockFeature: Feature = {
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
          },
          properties: {
            site_id: "site-uuid-1",
            poly_name: "Test Polygon"
          }
        };

        const request = createMockRequest([mockFeature]);

        jest.spyOn(duplicateGeometryValidator, "checkNewFeaturesDuplicates").mockResolvedValue({
          valid: false,
          duplicates: [{ index: 0, existing_uuid: "existing-polygon-uuid" }]
        });

        jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1", name: "Site Name" } as Site]);

        jest.spyOn(SitePolygon, "findAll").mockResolvedValue([
          {
            uuid: "existing-site-polygon-uuid",
            polygonUuid: "existing-polygon-uuid",
            polyName: "Existing Polygon",
            siteUuid: "site-uuid-1"
          } as SitePolygon
        ]);

        jest.spyOn(SitePolygon, "bulkCreate").mockResolvedValue([]);

        const result = await service.createSitePolygons(request, mockUserId, "test", null);

        expect(result.data).toHaveLength(1);
        expect(result.included).toHaveLength(1);
        expect(result.included[0].attributes.polygonUuid).toBe("existing-polygon-uuid");
        expect(result.included[0].attributes.criteriaList[0].criteriaId).toBe(16);
        expect(result.included[0].attributes.criteriaList[0].validationType).toBe(CRITERIA_ID_TO_VALIDATION_TYPE[16]);
        expect(result.included[0].attributes.criteriaList[0].valid).toBe(false);
        expect(result.included[0].attributes.criteriaList[0].extraInfo).toMatchObject({
          polygonUuid: "existing-polygon-uuid",
          message: "This geometry already exists in the project",
          sitePolygonUuid: "existing-site-polygon-uuid",
          sitePolygonName: "Existing Polygon",
          siteUuid: "site-uuid-1",
          siteName: "Site Name"
        });
      });

      it("should include validation data when duplicate points are found", async () => {
        const pointFeature: Feature = {
          type: "Feature",
          geometry: {
            type: "Point",
            coordinates: [-0.6307588331401348, 6.16730310022831]
          },
          properties: {
            site_id: "site-uuid-1",
            est_area: 10.5
          }
        };

        const request = createMockRequest([pointFeature]);

        jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1", name: "Site Name" } as Site]);

        // Mock duplicate point detection
        jest.spyOn(duplicateGeometryValidator, "checkNewPointsDuplicates").mockResolvedValue({
          duplicateIndexToUuid: new Map([[0, "existing-point-uuid"]])
        });

        // Mock finding existing site polygon with the duplicate point
        jest.spyOn(SitePolygon, "findAll").mockResolvedValueOnce([
          {
            uuid: "existing-site-polygon-uuid",
            polygonUuid: "existing-polygon-uuid",
            pointUuid: "existing-point-uuid",
            polyName: "Existing Point Polygon",
            siteUuid: "site-uuid-1",
            isActive: true
          } as SitePolygon
        ]);

        // Mock no new points to create (all are duplicates)
        jest.spyOn(pointGeometryService, "createPointGeometriesFromFeatures").mockResolvedValue([]);
        jest.spyOn(voronoiService, "transformPointsToPolygons").mockResolvedValue([]);
        jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
          uuids: [],
          areas: []
        });
        jest.spyOn(SitePolygon, "bulkCreate").mockResolvedValue([]);

        const result = await service.createSitePolygons(request, mockUserId, "test", null);

        expect(result.data).toHaveLength(1);
        expect(result.included).toHaveLength(1);
        expect(result.included[0].attributes.polygonUuid).toBe("existing-polygon-uuid");
        expect(result.included[0].attributes.criteriaList[0].criteriaId).toBe(16);
        expect(result.included[0].attributes.criteriaList[0].validationType).toBe(CRITERIA_ID_TO_VALIDATION_TYPE[16]);
        expect(result.included[0].attributes.criteriaList[0].valid).toBe(false);
        expect(result.included[0].attributes.criteriaList[0].extraInfo).toMatchObject({
          polygonUuid: "existing-polygon-uuid",
          message: "This geometry already exists in the project",
          sitePolygonUuid: "existing-site-polygon-uuid",
          sitePolygonName: "Existing Point Polygon",
          siteUuid: "site-uuid-1",
          siteName: "Site Name"
        });
      });
    });
  });

  describe("Point feature transformation", () => {
    const mockUserId = 1;

    it("should transform Point features to polygons via Voronoi", async () => {
      const pointFeature: Feature = {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [0, 0]
        },
        properties: {
          site_id: "site-uuid-1",
          est_area: 10.5
        }
      };

      const request = createMockRequest([pointFeature]);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([]);

      jest.spyOn(pointGeometryService, "createPointGeometriesFromFeatures").mockResolvedValue(["point-uuid-1"]);

      const voronoiPolygon: Feature = {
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
        },
        properties: {
          site_id: "site-uuid-1"
        }
      };

      jest.spyOn(voronoiService, "transformPointsToPolygons").mockResolvedValue([voronoiPolygon]);

      jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
        uuids: ["polygon-uuid-1"],
        areas: [10.5]
      });

      jest.spyOn(SitePolygon, "bulkCreate").mockResolvedValue([
        {
          uuid: "site-polygon-uuid-1",
          polygonUuid: "polygon-uuid-1",
          polyName: null
        } as SitePolygon
      ]);

      jest.spyOn(SitePolygonData, "bulkCreate").mockResolvedValue([]);

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);

      await service.createSitePolygons(request, mockUserId, "test", null);

      expect(pointGeometryService.createPointGeometriesFromFeatures).toHaveBeenCalled();
      expect(pointFeature.properties._pointUuid).toBe("point-uuid-1");
      expect(voronoiService.transformPointsToPolygons).toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalled();
    });

    it("should throw error when Point feature missing est_area", async () => {
      const pointFeature: Feature = {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [0, 0]
        },
        properties: {
          site_id: "site-uuid-1"
        }
      };

      const request = createMockRequest([pointFeature]);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);

      await expect(service.createSitePolygons(request, mockUserId, "test", null)).rejects.toThrow(
        new BadRequestException("Point features must include properties.estArea")
      );
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("should throw error when Point feature missing site_id", async () => {
      const pointFeature = {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [0, 0]
        },
        properties: {
          est_area: 10.5
        }
      } as unknown as Feature;

      const request = createMockRequest([pointFeature]);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);

      await expect(service.createSitePolygons(request, mockUserId, "test", null)).rejects.toThrow(
        new BadRequestException("All features must have siteId in properties")
      );
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("should handle case where point count exceeds UUID count", async () => {
      const pointFeature1: Feature = {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [0, 0]
        },
        properties: {
          site_id: "site-uuid-1",
          est_area: 10.5
        }
      };

      const pointFeature2: Feature = {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [1, 1]
        },
        properties: {
          site_id: "site-uuid-1",
          est_area: 5.0
        }
      };

      const request = createMockRequest([pointFeature1, pointFeature2]);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([]);

      // Return fewer UUIDs than points to test the loop condition
      jest.spyOn(pointGeometryService, "createPointGeometriesFromFeatures").mockResolvedValue(["point-uuid-1"]);

      const voronoiPolygon: Feature = {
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
        },
        properties: {
          site_id: "site-uuid-1"
        }
      };

      jest.spyOn(voronoiService, "transformPointsToPolygons").mockResolvedValue([voronoiPolygon]);

      jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
        uuids: ["polygon-uuid-1"],
        areas: [10.5]
      });

      jest.spyOn(SitePolygon, "bulkCreate").mockResolvedValue([
        {
          uuid: "site-polygon-uuid-1",
          polygonUuid: "polygon-uuid-1",
          polyName: null
        } as SitePolygon
      ]);

      jest.spyOn(SitePolygonData, "bulkCreate").mockResolvedValue([]);

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);

      await service.createSitePolygons(request, mockUserId, "test", null);

      // Only first point should have _pointUuid set
      expect(pointFeature1.properties._pointUuid).toBe("point-uuid-1");
      expect(pointFeature2.properties._pointUuid).toBeUndefined();
      expect(mockTransaction.commit).toHaveBeenCalled();
    });

    it("should mix Point and Polygon features", async () => {
      const pointFeature: Feature = {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [0, 0]
        },
        properties: {
          site_id: "site-uuid-1",
          est_area: 10.5
        }
      };

      const polygonFeature: Feature = {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [1, 1],
              [1, 2],
              [2, 2],
              [2, 1],
              [1, 1]
            ]
          ]
        },
        properties: {
          site_id: "site-uuid-1"
        }
      };

      const request = createMockRequest([pointFeature, polygonFeature]);

      jest.spyOn(Site, "findAll").mockResolvedValue([{ uuid: "site-uuid-1" } as Site]);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([]);

      jest.spyOn(pointGeometryService, "createPointGeometriesFromFeatures").mockResolvedValue(["point-uuid-1"]);

      const voronoiPolygon: Feature = {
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
        },
        properties: {
          site_id: "site-uuid-1"
        }
      };

      jest.spyOn(voronoiService, "transformPointsToPolygons").mockResolvedValue([voronoiPolygon]);

      jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
        uuids: ["polygon-uuid-1", "polygon-uuid-2"],
        areas: [10.5, 5.0]
      });

      jest.spyOn(SitePolygon, "bulkCreate").mockResolvedValue([
        {
          uuid: "site-polygon-uuid-1",
          polygonUuid: "polygon-uuid-1",
          polyName: null
        } as SitePolygon,
        {
          uuid: "site-polygon-uuid-2",
          polygonUuid: "polygon-uuid-2",
          polyName: null
        } as SitePolygon
      ]);

      jest.spyOn(SitePolygonData, "bulkCreate").mockResolvedValue([]);

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);

      await service.createSitePolygons(request, mockUserId, "test", null);

      expect(pointGeometryService.createPointGeometriesFromFeatures).toHaveBeenCalled();
      expect(voronoiService.transformPointsToPolygons).toHaveBeenCalled();
      expect(polygonGeometryService.createGeometriesFromFeatures).toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalled();
    });
  });

  describe("uploadVersionFromFile", () => {
    const mockFile = { originalname: "test.geojson", buffer: Buffer.from("{}") } as Express.Multer.File;
    const siteId = "site-uuid";
    const sitePolygonUuid = "polygon-uuid";
    const userId = 123;
    const userFullName = "Test User";
    const source = "terramatch";

    beforeEach(() => {
      const transactionMock = {
        ...mockSequelize,
        transaction: jest.fn().mockImplementation(async callback => {
          return await callback(mockTransaction);
        })
      };
      Object.defineProperty(SitePolygon, "sequelize", {
        get: jest.fn(() => transactionMock),
        configurable: true
      });
    });

    it("should throw NotFoundException when site does not exist", async () => {
      jest.spyOn(Site, "findOne").mockResolvedValue(null);

      await expect(
        service.uploadVersionFromFile(mockFile, sitePolygonUuid, siteId, userId, userFullName, source)
      ).rejects.toThrow(NotFoundException);
    });

    it("should throw NotFoundException when base polygon does not exist", async () => {
      const site = { id: 1, uuid: siteId, name: "Test Site" } as Site;
      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(null);

      await expect(
        service.uploadVersionFromFile(mockFile, sitePolygonUuid, siteId, userId, userFullName, source)
      ).rejects.toThrow(NotFoundException);
    });

    it("should throw BadRequestException when no features found", async () => {
      const site = { id: 1, uuid: siteId, name: "Test Site" } as Site;
      const basePolygon = { id: 1, uuid: sitePolygonUuid, siteUuid: siteId, polyName: "Base" } as SitePolygon;
      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(basePolygon);
      jest.spyOn(geometryFileProcessingService, "parseGeometryFile").mockResolvedValue({
        type: "FeatureCollection",
        features: []
      } as FeatureCollection);

      await expect(
        service.uploadVersionFromFile(mockFile, sitePolygonUuid, siteId, userId, userFullName, source)
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw BadRequestException when multiple features provided", async () => {
      const site = { id: 1, uuid: siteId, name: "Test Site" } as Site;
      const basePolygon = { id: 1, uuid: sitePolygonUuid, siteUuid: siteId, polyName: "Base" } as SitePolygon;
      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(basePolygon);
      jest.spyOn(geometryFileProcessingService, "parseGeometryFile").mockResolvedValue({
        type: "FeatureCollection",
        features: [
          { type: "Feature", geometry: { type: "Polygon", coordinates: [] }, properties: {} },
          { type: "Feature", geometry: { type: "Polygon", coordinates: [] }, properties: {} }
        ]
      } as FeatureCollection);

      await expect(
        service.uploadVersionFromFile(mockFile, sitePolygonUuid, siteId, userId, userFullName, source)
      ).rejects.toThrow(BadRequestException);
    });

    it("should create version with uploaded polyName when different from base", async () => {
      const site = { id: 1, uuid: siteId, name: "Test Site" } as Site;
      const basePolygon = { id: 1, uuid: sitePolygonUuid, siteUuid: siteId, polyName: "Base" } as SitePolygon;
      const newVersion = { uuid: "new-version-uuid", polyName: "New Name" } as SitePolygon;

      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(basePolygon);
      jest.spyOn(geometryFileProcessingService, "parseGeometryFile").mockResolvedValue({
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
            properties: { polyName: "New Name" }
          }
        ]
      } as FeatureCollection);
      jest.spyOn(service, "createSitePolygonVersion").mockResolvedValue(newVersion);

      const result = await service.uploadVersionFromFile(
        mockFile,
        sitePolygonUuid,
        siteId,
        userId,
        userFullName,
        source
      );

      expect(result).toBe(newVersion);
      expect(service.createSitePolygonVersion).toHaveBeenCalledWith(
        sitePolygonUuid,
        expect.arrayContaining([
          expect.objectContaining({
            type: "FeatureCollection",
            features: expect.arrayContaining([
              expect.objectContaining({
                properties: expect.objectContaining({ site_id: siteId, polyName: "New Name" })
              })
            ])
          })
        ]),
        expect.objectContaining({ polyName: "New Name" }),
        "Version created from geometry file upload",
        userId,
        userFullName,
        source,
        mockTransaction,
        false,
        true,
        false
      );
    });

    it("should create version with generated polyName when uploaded name matches base", async () => {
      const site = { id: 1, uuid: siteId, name: "Test Site" } as Site;
      const basePolygon = { id: 1, uuid: sitePolygonUuid, siteUuid: siteId, polyName: "Base" } as SitePolygon;
      const newVersion = { uuid: "new-version-uuid", polyName: "Base (new)" } as SitePolygon;

      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(basePolygon);
      jest.spyOn(geometryFileProcessingService, "parseGeometryFile").mockResolvedValue({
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
            properties: { polyName: "Base" }
          }
        ]
      } as FeatureCollection);
      jest.spyOn(service, "createSitePolygonVersion").mockResolvedValue(newVersion);

      const result = await service.uploadVersionFromFile(
        mockFile,
        sitePolygonUuid,
        siteId,
        userId,
        userFullName,
        source
      );

      expect(result).toBe(newVersion);
      expect(service.createSitePolygonVersion).toHaveBeenCalledWith(
        sitePolygonUuid,
        expect.any(Array),
        expect.objectContaining({ polyName: "Base (new)" }),
        "Version created from geometry file upload",
        userId,
        userFullName,
        source,
        mockTransaction,
        false,
        true,
        false
      );
    });

    it("should throw BadRequestException when database connection is not available", async () => {
      const site = { id: 1, uuid: siteId, name: "Test Site" } as Site;
      const basePolygon = { id: 1, uuid: sitePolygonUuid, siteUuid: siteId, polyName: "Base" } as SitePolygon;

      jest.spyOn(Site, "findOne").mockResolvedValue(site);
      jest.spyOn(SitePolygon, "findOne").mockResolvedValue(basePolygon);
      jest.spyOn(geometryFileProcessingService, "parseGeometryFile").mockResolvedValue({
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
      } as FeatureCollection);
      Object.defineProperty(SitePolygon, "sequelize", {
        get: jest.fn(() => null),
        configurable: true
      });

      await expect(
        service.uploadVersionFromFile(mockFile, sitePolygonUuid, siteId, userId, userFullName, source)
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("bulkUpdateSitePolygonAttributes", () => {
    const userId = 1;
    const userFullName = "Test User";
    const source = "terramatch";
    const transaction = mockTransaction as unknown as Transaction;

    it("should create new versions with parsed attribute changes", async () => {
      const basePolygon = {
        uuid: "site-polygon-uuid-1",
        primaryUuid: "primary-uuid-1",
        polygonUuid: "polygon-uuid-1",
        polyName: "Original",
        plantStart: null,
        practice: null,
        targetSys: null
      } as SitePolygon;
      const newVersion = { uuid: "new-version-uuid", polyName: "Original" } as SitePolygon;

      jest
        .spyOn(versioningService, "validateBulkVersioningEligibility")
        .mockResolvedValue(new Map([[basePolygon.uuid, basePolygon]]));
      jest.spyOn(versioningService, "createVersions").mockResolvedValue([newVersion]);

      const result = await service.bulkUpdateSitePolygonAttributes(
        [basePolygon.uuid],
        {
          plantStart: "2023-06-15",
          practice: ["tree-planting"],
          targetSys: "natural-forest",
          distr: ["full"],
          submissionCycle: "1"
        },
        userId,
        userFullName,
        source,
        transaction
      );

      expect(result).toEqual([newVersion]);
      expect(versioningService.createVersions).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            basePolygon,
            userId,
            userFullName,
            newPolygonGeometryUuid: null,
            attributeChanges: expect.objectContaining({
              plantStart: new Date("2023-06-15"),
              practice: ["tree-planting"],
              targetSys: "natural-forest",
              distr: ["full"],
              submissionCycle: "1",
              status: "draft",
              validationStatus: null
            })
          })
        ],
        transaction
      );
      expect(CriteriaSite.destroy).toHaveBeenCalled();
    });

    it("should throw NotFoundException when a site polygon is missing from eligibility results", async () => {
      jest.spyOn(versioningService, "validateBulkVersioningEligibility").mockResolvedValue(new Map());

      await expect(
        service.bulkUpdateSitePolygonAttributes(
          ["missing-uuid"],
          { numTrees: 10 },
          userId,
          userFullName,
          source,
          transaction
        )
      ).rejects.toThrow(NotFoundException);
    });

    it("should reject invalid numTrees values", async () => {
      const basePolygon = {
        uuid: "site-polygon-uuid-1",
        primaryUuid: "primary-uuid-1",
        polygonUuid: "polygon-uuid-1"
      } as SitePolygon;

      jest
        .spyOn(versioningService, "validateBulkVersioningEligibility")
        .mockResolvedValue(new Map([[basePolygon.uuid, basePolygon]]));

      await expect(
        service.bulkUpdateSitePolygonAttributes(
          [basePolygon.uuid],
          { numTrees: null as unknown as number },
          userId,
          userFullName,
          source,
          transaction
        )
      ).rejects.toThrow(new BadRequestException("numTrees cannot be null"));
    });
  });

  describe("createSitePolygonVersion", () => {
    const userId = 1;
    const userFullName = "Test User";
    const source = "terramatch";
    const transaction = mockTransaction as unknown as Transaction;

    const basePolygon = {
      uuid: "site-polygon-uuid-1",
      primaryUuid: "primary-uuid-1",
      polygonUuid: "polygon-uuid-1",
      polyName: "Original",
      plantStart: null,
      targetSys: "agroforest"
    } as SitePolygon;

    it("should create a version from attribute changes only", async () => {
      const newVersion = { uuid: "new-version-uuid", polyName: "Renamed" } as SitePolygon;
      const attributeChanges: AttributeChangesDto = {
        polyName: "Renamed",
        targetSys: "natural-forest",
        plantStart: "2024-01-01"
      };

      jest.spyOn(versioningService, "validateVersioningEligibility").mockResolvedValue(basePolygon);
      jest.spyOn(versioningService, "createVersions").mockResolvedValue([newVersion]);

      const result = await service.createSitePolygonVersion(
        basePolygon.uuid,
        undefined,
        attributeChanges,
        "Manual update",
        userId,
        userFullName,
        source,
        transaction
      );

      expect(result).toBe(newVersion);
      expect(versioningService.createVersions).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            basePolygon,
            newPolygonGeometryUuid: null,
            attributeChanges: expect.objectContaining({
              polyName: "Renamed",
              targetSys: "natural-forest",
              plantStart: new Date("2024-01-01")
            })
          })
        ],
        transaction
      );
      expect(CriteriaSite.destroy).toHaveBeenCalledWith({
        where: { polygonId: { [Op.in]: [basePolygon.polygonUuid] } },
        transaction
      });
    });

    it("should pass source and admin session context to versioning for GA4 analytics", async () => {
      const newVersion = { uuid: "new-version-uuid", polyName: "Renamed" } as SitePolygon;
      const attributeChanges: AttributeChangesDto = {
        polyName: "Renamed"
      };

      jest.spyOn(versioningService, "validateVersioningEligibility").mockResolvedValue(basePolygon);
      jest.spyOn(versioningService, "createVersions").mockResolvedValue([newVersion]);

      await service.createSitePolygonVersion(
        basePolygon.uuid,
        undefined,
        attributeChanges,
        "Updated polygon attributes from admin panel",
        userId,
        userFullName,
        source,
        transaction,
        true
      );

      expect(versioningService.createVersions).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            source: "terramatch",
            isAdminSession: true
          })
        ],
        transaction
      );
    });

    it("should create a version with a replacement geometry", async () => {
      const newVersion = { uuid: "new-version-uuid" } as SitePolygon;
      const newGeometry: CreateSitePolygonRequestDto[] = [
        {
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
              },
              properties: { site_id: "site-uuid-1" }
            }
          ]
        }
      ];

      jest.spyOn(versioningService, "validateVersioningEligibility").mockResolvedValue(basePolygon);
      jest.spyOn(polygonGeometryService, "createGeometriesFromFeatures").mockResolvedValue({
        uuids: ["new-polygon-uuid"],
        areas: [42.5]
      });
      jest.spyOn(versioningService, "createVersions").mockResolvedValue([newVersion]);

      const result = await service.createSitePolygonVersion(
        basePolygon.uuid,
        newGeometry,
        undefined,
        "Geometry update",
        userId,
        userFullName,
        source,
        transaction
      );

      expect(result).toBe(newVersion);
      expect(polygonGeometryService.createGeometriesFromFeatures).toHaveBeenCalled();
      expect(polygonGeometryService.bulkUpdateSitePolygonCentroids).toHaveBeenCalledWith(
        ["new-polygon-uuid"],
        transaction
      );
      expect(versioningService.createVersions).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            newPolygonGeometryUuid: "new-polygon-uuid",
            attributeChanges: expect.objectContaining({ calcArea: 42.5 })
          })
        ],
        transaction
      );
    });

    it("should throw when geometry collection has no features", async () => {
      jest.spyOn(versioningService, "validateVersioningEligibility").mockResolvedValue(basePolygon);

      await expect(
        service.createSitePolygonVersion(
          basePolygon.uuid,
          [{ type: "FeatureCollection", features: [] }],
          undefined,
          "Geometry update",
          userId,
          userFullName,
          source,
          transaction
        )
      ).rejects.toThrow(new BadRequestException("No features provided in geometry collection"));
    });

    it("should throw when geometry collection has multiple features", async () => {
      jest.spyOn(versioningService, "validateVersioningEligibility").mockResolvedValue(basePolygon);

      const newGeometry: CreateSitePolygonRequestDto[] = [
        {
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
                    [0, 0]
                  ]
                ]
              },
              properties: {}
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
                    [2, 2]
                  ]
                ]
              },
              properties: {}
            }
          ]
        }
      ];

      await expect(
        service.createSitePolygonVersion(
          basePolygon.uuid,
          newGeometry,
          undefined,
          "Geometry update",
          userId,
          userFullName,
          source,
          transaction
        )
      ).rejects.toThrow(new BadRequestException("Version creation only supports single polygon. Received 2 features"));
    });

    it("should reject invalid plantStart values", async () => {
      jest.spyOn(versioningService, "validateVersioningEligibility").mockResolvedValue(basePolygon);

      await expect(
        service.createSitePolygonVersion(
          basePolygon.uuid,
          undefined,
          { plantStart: "not-a-date" },
          "Manual update",
          userId,
          userFullName,
          source,
          transaction
        )
      ).rejects.toThrow(new BadRequestException("plantStart contains invalid date: not-a-date"));
    });
  });
});
