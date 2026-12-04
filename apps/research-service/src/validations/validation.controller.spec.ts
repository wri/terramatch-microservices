import { Test, TestingModule } from "@nestjs/testing";
import { ValidationController } from "./validation.controller";
import { ValidationService } from "./validation.service";
import { ValidationDto } from "./dto/validation.dto";
import { populateDto } from "@terramatch-microservices/common/dto/json-api-attributes";
import { mockUserContext, serialize } from "@terramatch-microservices/common/util/testing";
import { SiteValidationQueryDto } from "./dto/site-validation-query.dto";
import { ValidationRequestBody } from "./dto/validation-request.dto";
import { SiteValidationRequestBody } from "./dto/site-validation-request.dto";
import { GeometryValidationRequestBody } from "./dto/geometry-validation-request.dto";
import { getQueueToken } from "@nestjs/bullmq";
import { BadRequestException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { DelayedJob, Site, SitePolygon } from "@terramatch-microservices/database/entities";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { PolicyService } from "@terramatch-microservices/common";
import { SitePolygonFactory } from "@terramatch-microservices/database/factories";
import * as scopeFilters from "../site-polygons/site-polygon-scope-filters";
import {
  CRITERIA_ID_TO_VALIDATION_TYPE,
  NON_PERSISTENT_VALIDATION_TYPES,
  ValidationType,
  VALIDATION_TYPES
} from "@terramatch-microservices/database/constants";

describe("ValidationController", () => {
  let controller: ValidationController;
  let policyService: DeepMocked<PolicyService>;

  const sampleValidation = new ValidationDto();
  populateDto(sampleValidation, {
    polygonUuid: "7631be34-bbe0-4e1e-b4fe-592677dc4b50",
    criteriaList: [
      {
        criteriaId: 4,
        validationType: CRITERIA_ID_TO_VALIDATION_TYPE[4],
        valid: true,
        createdAt: new Date("2025-01-08T22:15:15.000Z"),
        extraInfo: null
      },
      {
        criteriaId: 8,
        validationType: CRITERIA_ID_TO_VALIDATION_TYPE[8],
        valid: true,
        createdAt: new Date("2025-01-08T22:15:15.000Z"),
        extraInfo: null
      }
    ]
  });

  const siteValidation1 = new ValidationDto();
  populateDto(siteValidation1, {
    polygonUuid: "polygon-uuid-123",
    criteriaList: [
      {
        criteriaId: 4,
        validationType: CRITERIA_ID_TO_VALIDATION_TYPE[4],
        valid: true,
        createdAt: new Date("2025-01-08T22:15:15.000Z"),
        extraInfo: null
      }
    ]
  });

  const siteValidation2 = new ValidationDto();
  populateDto(siteValidation2, {
    polygonUuid: "polygon-uuid-456",
    criteriaList: [
      {
        criteriaId: 8,
        validationType: CRITERIA_ID_TO_VALIDATION_TYPE[8],
        valid: false,
        createdAt: new Date("2025-01-08T22:15:15.000Z"),
        extraInfo: { reason: "Test" }
      }
    ]
  });

  const mockValidationService = {
    getPolygonValidation: jest.fn().mockResolvedValue(sampleValidation),
    getSiteValidations: jest.fn().mockResolvedValue({
      validations: [siteValidation1, siteValidation2],
      total: 2
    }),
    validatePolygonsBatch: jest.fn().mockResolvedValue(undefined),
    getSitePolygonUuids: jest.fn().mockResolvedValue(["polygon-1", "polygon-2"]),
    validateGeometries: jest.fn().mockResolvedValue([
      {
        type: "validation",
        id: "feature-1",
        attributes: {
          polygonUuid: "feature-1",
          criteriaList: [
            {
              criteriaId: 5,
              validationType: CRITERIA_ID_TO_VALIDATION_TYPE[5],
              valid: true,
              createdAt: new Date("2025-01-08T22:15:15.000Z"),
              extraInfo: null
            }
          ]
        }
      }
    ])
  };

  const mockQueue = {
    add: jest.fn()
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    jest.spyOn(DelayedJob, "create").mockResolvedValue({
      id: 1,
      uuid: "job-uuid-123",
      name: "",
      totalContent: 0,
      processedContent: 0,
      progressMessage: "",
      metadata: {},
      save: jest.fn().mockResolvedValue(undefined)
    } as unknown as DelayedJob);

    jest.spyOn(Site, "findOne").mockResolvedValue({
      id: 1,
      name: "Test Site"
    } as unknown as Site);

    jest.spyOn(SitePolygon, "findAll").mockResolvedValue([
      { id: 1, siteUuid: "site-uuid-123", createdBy: 1, polygonUuid: "polygon-1" },
      { id: 2, siteUuid: "site-uuid-123", createdBy: 1, polygonUuid: "polygon-2" }
    ] as SitePolygon[]);

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ValidationController],
      providers: [
        {
          provide: ValidationService,
          useValue: mockValidationService
        },
        {
          provide: getQueueToken("validation"),
          useValue: mockQueue
        },
        { provide: PolicyService, useValue: (policyService = createMock<PolicyService>()) }
      ]
    }).compile();

    controller = module.get<ValidationController>(ValidationController);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("should be defined", () => {
    expect(controller).toBeDefined();
  });

  describe("getPolygonValidation", () => {
    it("should return validation data for a valid polygon UUID", async () => {
      const polygonUuid = "7631be34-bbe0-4e1e-b4fe-592677dc4b50";

      const result = serialize(await controller.getPolygonValidation(polygonUuid));

      expect(mockValidationService.getPolygonValidation).toHaveBeenCalledWith(polygonUuid);

      expect(result.data).toBeDefined();
    });
  });

  describe("getSiteValidation", () => {
    const siteUuid = "site-uuid-123";

    it("should return validation data for a site with default pagination", async () => {
      const query: SiteValidationQueryDto = {};

      const result = serialize(await controller.getSiteValidation(siteUuid, query));

      expect(mockValidationService.getSiteValidations).toHaveBeenCalledWith(siteUuid, 100, 1, undefined);

      expect(result.data).toBeDefined();
      expect(result.data).toHaveLength(2);
    });

    it("should use pagination parameters when provided", async () => {
      const query: SiteValidationQueryDto = {
        page: {
          size: 10,
          number: 3
        }
      };

      await controller.getSiteValidation(siteUuid, query);

      expect(mockValidationService.getSiteValidations).toHaveBeenCalledWith(siteUuid, 10, 3, undefined);
    });

    it("should throw BadRequestException for invalid criteriaId", async () => {
      const query = { criteriaId: "0" };
      await expect(controller.getSiteValidation(siteUuid, query as unknown as SiteValidationQueryDto)).rejects.toThrow(
        BadRequestException
      );
    });

    it("should throw BadRequestException for non-integer criteriaId", async () => {
      const query = { criteriaId: "1.5" };
      await expect(controller.getSiteValidation(siteUuid, query as unknown as SiteValidationQueryDto)).rejects.toThrow(
        BadRequestException
      );
    });

    it("should use criteriaId when provided", async () => {
      const query = { criteriaId: 4 };
      await controller.getSiteValidation(siteUuid, query as unknown as SiteValidationQueryDto);
      expect(mockValidationService.getSiteValidations).toHaveBeenCalledWith(siteUuid, 100, 1, 4);
    });
  });

  describe("createPolygonValidations", () => {
    it("should create a polygon validation job", async () => {
      const request: ValidationRequestBody = {
        data: {
          type: "validations",
          attributes: {
            polygonUuids: ["polygon-1", "polygon-2"],
            validationTypes: ["SELF_INTERSECTION", "SPIKES"]
          }
        }
      };
      mockUserContext({ userId: 1 });
      const result = serialize(await controller.createPolygonValidations(request));

      expect(mockValidationService.validatePolygonsBatch).not.toHaveBeenCalled();
      expect(mockQueue.add).toHaveBeenCalledWith("polygonValidation", {
        polygonUuids: ["polygon-1", "polygon-2"],
        validationTypes: ["SELF_INTERSECTION", "SPIKES"],
        delayedJobId: 1
      });
      expect(result.data).toBeDefined();
    });

    it("uses all validation types when validationTypes is empty", async () => {
      const request: ValidationRequestBody = {
        data: {
          type: "validations",
          attributes: {
            polygonUuids: ["polygon-1"],
            validationTypes: []
          }
        }
      };
      mockUserContext({ userId: 1 });
      await controller.createPolygonValidations(request);

      expect(mockQueue.add).toHaveBeenCalledWith(
        "polygonValidation",
        expect.objectContaining({ validationTypes: VALIDATION_TYPES, polygonUuids: ["polygon-1"] })
      );
    });

    it("uses all validation types when validationTypes is null", async () => {
      const request: ValidationRequestBody = {
        data: {
          type: "validations",
          attributes: {
            polygonUuids: ["polygon-1"],
            validationTypes: null as unknown as ValidationType[]
          }
        }
      };
      mockUserContext({ userId: 1 });
      await controller.createPolygonValidations(request);

      expect(mockQueue.add).toHaveBeenCalledWith(
        "polygonValidation",
        expect.objectContaining({ validationTypes: VALIDATION_TYPES, polygonUuids: ["polygon-1"] })
      );
    });
  });

  describe("createPolygonValidations authorization and selection", () => {
    const buildRequest = (attributes: ValidationRequestBody["data"]["attributes"]): ValidationRequestBody => ({
      data: { type: "validations", attributes }
    });

    it("authorizes an update on the site polygons behind the requested polygon UUIDs", async () => {
      const sitePolygon = await SitePolygonFactory.build({ polygonUuid: "polygon-1" });
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      mockUserContext({ userId: 1 });

      await expect(controller.createPolygonValidations(buildRequest({ polygonUuids: ["polygon-1"] }))).rejects.toThrow(
        UnauthorizedException
      );
      expect(policyService.authorize).toHaveBeenCalledWith("update", [sitePolygon]);
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it("rejects polygon UUIDs that have no site polygon", async () => {
      mockUserContext({ userId: 1 });

      await expect(
        controller.createPolygonValidations(buildRequest({ polygonUuids: ["polygon-1", "unknown-polygon"] }))
      ).rejects.toThrow(NotFoundException);
      expect(policyService.authorize).not.toHaveBeenCalled();
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it("queues each verified polygon once", async () => {
      mockUserContext({ userId: 1 });

      await controller.createPolygonValidations(
        buildRequest({ polygonUuids: ["polygon-1", "polygon-1", "polygon-2"] })
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "polygonValidation",
        expect.objectContaining({ polygonUuids: ["polygon-1", "polygon-2"] })
      );
    });

    it("validates every polygon in the selection", async () => {
      const selected = [
        await SitePolygonFactory.build({ polygonUuid: "polygon-1" }),
        await SitePolygonFactory.build({ polygonUuid: "polygon-2" })
      ];
      const selection = { siteUuids: ["site-1"], hasOverlap: true };
      const findSelection = jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue(selected);
      mockUserContext({ userId: 1 });

      await controller.createPolygonValidations(buildRequest({ selection }));

      expect(findSelection).toHaveBeenCalledWith(selection, expect.arrayContaining(["polygonUuid"]));
      expect(policyService.authorize).toHaveBeenCalledWith("update", selected);
      expect(mockQueue.add).toHaveBeenCalledWith(
        "polygonValidation",
        expect.objectContaining({ polygonUuids: ["polygon-1", "polygon-2"], validationTypes: VALIDATION_TYPES })
      );
    });

    it("rejects an empty selection", async () => {
      jest.spyOn(scopeFilters, "findSitePolygonSelection").mockResolvedValue([]);
      mockUserContext({ userId: 1 });

      await expect(
        controller.createPolygonValidations(buildRequest({ selection: { siteUuids: ["site-1"] } }))
      ).rejects.toThrow(BadRequestException);
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it("requires exactly one of polygonUuids or selection", async () => {
      mockUserContext({ userId: 1 });

      await expect(controller.createPolygonValidations(buildRequest({}))).rejects.toThrow(BadRequestException);
      await expect(
        controller.createPolygonValidations(
          buildRequest({ polygonUuids: ["polygon-1"], selection: { siteUuids: ["site-1"] } })
        )
      ).rejects.toThrow(BadRequestException);
      expect(mockQueue.add).not.toHaveBeenCalled();
    });
  });

  describe("endpoint authorization", () => {
    beforeEach(() => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      mockUserContext({ userId: 1 });
    });

    it("authorizes reading a polygon validation", async () => {
      await expect(controller.getPolygonValidation("polygon-1")).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("read", SitePolygon);
    });

    it("authorizes reading a site validation", async () => {
      await expect(controller.getSiteValidation("site-1", {} as SiteValidationQueryDto)).rejects.toThrow(
        UnauthorizedException
      );
      expect(policyService.authorize).toHaveBeenCalledWith("read", SitePolygon);
    });

    it("authorizes an update on the site's polygons before validating the site", async () => {
      const sitePolygon = await SitePolygonFactory.build();
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);

      await expect(
        controller.createSiteValidation("site-1", { data: { type: "validations", attributes: {} } })
      ).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("update", [sitePolygon]);
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it("authorizes creating polygons before validating raw geometries", async () => {
      await expect(
        controller.validateGeometries({
          data: { type: "geometryValidations", attributes: { geometries: [] } }
        } as unknown as GeometryValidationRequestBody)
      ).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("create", SitePolygon);
    });
  });

  describe("createSiteValidation", () => {
    const siteUuid = "site-uuid-123";

    it("should create a site validation job", async () => {
      const request: SiteValidationRequestBody = {
        data: {
          type: "validations",
          attributes: {
            validationTypes: ["SELF_INTERSECTION", "SPIKES"] as ValidationType[]
          }
        }
      };
      mockUserContext({ userId: 1 });
      const result = serialize(await controller.createSiteValidation(siteUuid, request));

      expect(mockValidationService.getSitePolygonUuids).not.toHaveBeenCalled();
      expect(DelayedJob.create).toHaveBeenCalledWith(expect.objectContaining({ totalContent: 2 }));
      expect(mockQueue.add).toHaveBeenCalledWith("siteValidation", {
        siteUuid,
        validationTypes: ["SELF_INTERSECTION", "SPIKES"],
        delayedJobId: 1
      });
      expect(result.data).toBeDefined();
    });

    it("should throw NotFoundException when site has no polygons", async () => {
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([]);
      const request: SiteValidationRequestBody = {
        data: {
          type: "validations",
          attributes: {
            validationTypes: ["SELF_INTERSECTION"] as ValidationType[]
          }
        }
      };
      mockUserContext({ userId: 1 });
      await expect(controller.createSiteValidation(siteUuid, request)).rejects.toThrow(NotFoundException);
    });

    it("should use all validation types when none provided", async () => {
      const request: SiteValidationRequestBody = {
        data: {
          type: "validations",
          attributes: {}
        }
      };
      mockUserContext({ userId: 1 });
      await controller.createSiteValidation(siteUuid, request);
      expect(mockQueue.add).toHaveBeenCalledWith("siteValidation", expect.objectContaining({ siteUuid }));
    });

    it("should use all validation types when validationTypes is an empty array", async () => {
      const request: SiteValidationRequestBody = {
        data: {
          type: "validations",
          attributes: { validationTypes: [] }
        }
      };
      mockUserContext({ userId: 1 });
      await controller.createSiteValidation(siteUuid, request);
      expect(mockQueue.add).toHaveBeenCalledWith(
        "siteValidation",
        expect.objectContaining({ validationTypes: VALIDATION_TYPES, siteUuid })
      );
    });

    it("throws NotFoundException before loading polygons when the site does not exist", async () => {
      (Site.findOne as jest.Mock).mockResolvedValueOnce(null);
      const request: SiteValidationRequestBody = {
        data: {
          type: "validations",
          attributes: { validationTypes: ["SELF_INTERSECTION"] as ValidationType[] }
        }
      };
      mockUserContext({ userId: 1 });
      await expect(controller.createSiteValidation(siteUuid, request)).rejects.toThrow(NotFoundException);
      expect(SitePolygon.findAll).not.toHaveBeenCalled();
      expect(DelayedJob.create).not.toHaveBeenCalled();
    });
  });

  describe("validateGeometries", () => {
    it("should validate geometries and return JSON:API format", async () => {
      const request: GeometryValidationRequestBody = {
        data: {
          type: "geometryValidations",
          attributes: {
            geometries: [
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
                    properties: {
                      id: "feature-1",
                      site_id: "site-123",
                      poly_name: "Test Polygon"
                    }
                  }
                ]
              }
            ],
            validationTypes: ["FEATURE_BOUNDS", "GEOMETRY_TYPE"]
          }
        }
      };

      const result = serialize(await controller.validateGeometries(request));

      expect(mockValidationService.validateGeometries).toHaveBeenCalledWith(request.data.attributes.geometries, [
        "FEATURE_BOUNDS",
        "GEOMETRY_TYPE"
      ]);
      expect(result.data).toBeDefined();
      if (Array.isArray(result.data)) {
        expect(result.data).toHaveLength(1);
        expect(result.data[0].id).toBe("feature-1");
      }
    });

    it("should use all validations types when none provided", async () => {
      const request: GeometryValidationRequestBody = {
        data: {
          type: "geometryValidations",
          attributes: {
            geometries: [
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
                    properties: { id: "feature-1" }
                  }
                ]
              }
            ]
          }
        }
      };

      await controller.validateGeometries(request);

      expect(mockValidationService.validateGeometries).toHaveBeenCalled();
      const callArgs = mockValidationService.validateGeometries.mock.calls[0];
      expect(callArgs[1]).toEqual([...NON_PERSISTENT_VALIDATION_TYPES]);
    });
  });
});
