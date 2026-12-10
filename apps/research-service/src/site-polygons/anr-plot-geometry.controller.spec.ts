import { Test, TestingModule } from "@nestjs/testing";
import { BadRequestException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { AnrPlotGeometryController } from "./anr-plot-geometry.controller";
import { AnrPlotGeometryService } from "./anr-plot-geometry.service";
import { GeometryFileProcessingService } from "./geometry-file-processing.service";
import { PolicyService } from "@terramatch-microservices/common";
import { AnrPlotGeometry, SitePolygon } from "@terramatch-microservices/database/entities";
import { serialize } from "@terramatch-microservices/common/util/testing";
import { FeatureCollection } from "geojson";
import { PassThrough, Readable } from "stream";
import { Response } from "express";
import AdmZip from "adm-zip";

describe("AnrPlotGeometryController", () => {
  let controller: AnrPlotGeometryController;
  let anrPlotGeometryService: DeepMocked<AnrPlotGeometryService>;
  let geometryFileProcessingService: DeepMocked<GeometryFileProcessingService>;
  let policyService: DeepMocked<PolicyService>;

  const sitePolygonUuid = "site-polygon-uuid-123";

  const mockPlot = {
    id: 1,
    uuid: "plot-uuid-123",
    sitePolygonId: 1,
    geojson: { type: "FeatureCollection" as const, features: [] },
    plotCount: 5,
    createdBy: 10
  };

  const mockSitePolygon = {
    id: 1,
    uuid: sitePolygonUuid,
    siteUuid: "site-uuid",
    status: "approved" as const,
    practice: ["assisted-natural-regeneration"]
  };

  const featureCollection: FeatureCollection = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [0.001, 0],
              [0.001, 0.001],
              [0, 0.001],
              [0, 0]
            ]
          ]
        },
        properties: { plotId: 1, areaM2: 2 }
      }
    ]
  };

  const createMockFile = (): Express.Multer.File => ({
    fieldname: "file",
    originalname: "plots.geojson",
    encoding: "7bit",
    mimetype: "application/geo+json",
    size: 100,
    buffer: Buffer.from(JSON.stringify(featureCollection)),
    stream: new Readable({
      read(this: Readable): void {
        this.push(null);
      }
    }),
    destination: "",
    filename: "",
    path: ""
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AnrPlotGeometryController],
      providers: [
        {
          provide: AnrPlotGeometryService,
          useValue: (anrPlotGeometryService = createMock<AnrPlotGeometryService>())
        },
        {
          provide: GeometryFileProcessingService,
          useValue: (geometryFileProcessingService = createMock<GeometryFileProcessingService>())
        },
        {
          provide: PolicyService,
          useValue: (policyService = createMock<PolicyService>())
        }
      ]
    }).compile();

    controller = module.get<AnrPlotGeometryController>(AnrPlotGeometryController);

    Object.defineProperty(policyService, "userId", {
      value: 1,
      writable: true,
      configurable: true
    });

    anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots.mockResolvedValue(mockSitePolygon as SitePolygon);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("should be defined", () => {
    expect(controller).toBeDefined();
  });

  describe("getPlotGeometry", () => {
    it("should throw UnauthorizedException when policy does not authorize", async () => {
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.getPlotGeometry(sitePolygonUuid)).rejects.toThrow(UnauthorizedException);

      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(anrPlotGeometryService.requirePlot).toHaveBeenCalledWith(mockSitePolygon.id);
      expect(policyService.authorize).toHaveBeenCalledWith("read", mockPlot);
    });

    it("should throw NotFoundException when no plot exists for site polygon", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      anrPlotGeometryService.requirePlot.mockRejectedValue(
        new NotFoundException(`No ANR plot geometry found for site polygon id ${mockSitePolygon.id}`)
      );

      await expect(controller.getPlotGeometry(sitePolygonUuid)).rejects.toThrow(NotFoundException);
      await expect(controller.getPlotGeometry(sitePolygonUuid)).rejects.toThrow(
        `No ANR plot geometry found for site polygon id ${mockSitePolygon.id}`
      );

      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(anrPlotGeometryService.requirePlot).toHaveBeenCalledWith(mockSitePolygon.id);
      expect(policyService.authorize).not.toHaveBeenCalled();
    });

    it("should return JSON:API document with plot geometry when found", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);

      const result = await controller.getPlotGeometry(sitePolygonUuid);

      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(anrPlotGeometryService.requirePlot).toHaveBeenCalledWith(mockSitePolygon.id);
      expect(policyService.authorize).toHaveBeenCalledWith("read", mockPlot);

      const serialized = serialize(result);
      expect(serialized.data).toBeDefined();
      if (serialized.data != null && !Array.isArray(serialized.data)) {
        expect(serialized.data.type).toBe("anrPlotGeometries");
        expect(serialized.data.id).toBe(sitePolygonUuid);
        expect(serialized.data.attributes).toMatchObject({
          sitePolygonUuid,
          plotCount: 5,
          createdBy: 10
        });
      }
    });
  });

  describe("getPlotGeometryGeoJson", () => {
    it("should throw UnauthorizedException when policy does not authorize", async () => {
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.getPlotGeometryGeoJson(sitePolygonUuid)).rejects.toThrow(UnauthorizedException);
      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(anrPlotGeometryService.requirePlot).toHaveBeenCalledWith(mockSitePolygon.id);
      expect(policyService.authorize).toHaveBeenCalledWith("read", mockPlot);
    });

    it("should throw NotFoundException when no plot exists", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      anrPlotGeometryService.requirePlot.mockRejectedValue(
        new NotFoundException(`No ANR plot geometry found for site polygon id ${mockSitePolygon.id}`)
      );

      await expect(controller.getPlotGeometryGeoJson(sitePolygonUuid)).rejects.toThrow(NotFoundException);
      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(anrPlotGeometryService.requirePlot).toHaveBeenCalledWith(mockSitePolygon.id);
    });

    it("should return GeoJsonExportDto when plot exists", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);

      const result = await controller.getPlotGeometryGeoJson(sitePolygonUuid);

      expect(policyService.authorize).toHaveBeenCalledWith("read", mockPlot);
      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(anrPlotGeometryService.requirePlot).toHaveBeenCalledWith(mockSitePolygon.id);

      const serialized = serialize(result);
      expect(serialized.data).toBeDefined();
      if (serialized.data != null && !Array.isArray(serialized.data)) {
        expect(serialized.data.type).toBe("geojsonExports");
        expect(serialized.data.id).toBe(sitePolygonUuid);
        expect(serialized.data.attributes).toMatchObject({
          type: "FeatureCollection",
          features: []
        });
      }
    });
  });

  describe("getPlotGeometryKml", () => {
    const createResponse = () => ({ set: jest.fn(), send: jest.fn() }) as unknown as Response;

    it("should throw UnauthorizedException when policy does not authorize", async () => {
      const response = createResponse();
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.getPlotGeometryKml(sitePolygonUuid, response)).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("read", mockPlot);
      expect(anrPlotGeometryService.buildPlotKml).not.toHaveBeenCalled();
      expect(response.set).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when no plot exists", async () => {
      const response = createResponse();
      anrPlotGeometryService.requirePlot.mockRejectedValue(new NotFoundException());

      await expect(controller.getPlotGeometryKml(sitePolygonUuid, response)).rejects.toThrow(NotFoundException);
      expect(policyService.authorize).not.toHaveBeenCalled();
      expect(response.set).not.toHaveBeenCalled();
    });

    it("should throw BadRequestException when the site polygon is not eligible", async () => {
      const response = createResponse();
      anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots.mockRejectedValue(new BadRequestException());

      await expect(controller.getPlotGeometryKml(sitePolygonUuid, response)).rejects.toThrow(BadRequestException);
      expect(anrPlotGeometryService.requirePlot).not.toHaveBeenCalled();
      expect(response.set).not.toHaveBeenCalled();
    });

    it("should send the plot grid as KML named after the site polygon", async () => {
      const response = createResponse();
      anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots.mockResolvedValue({
        ...mockSitePolygon,
        polyName: " North / Ridge "
      } as SitePolygon);
      policyService.authorize.mockResolvedValue(undefined);
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);
      anrPlotGeometryService.buildPlotKml.mockReturnValue("<kml></kml>");

      await controller.getPlotGeometryKml(sitePolygonUuid, response);

      expect(anrPlotGeometryService.buildPlotKml).toHaveBeenCalledWith(mockPlot);
      expect(response.set).toHaveBeenCalledWith(
        expect.objectContaining({
          "Content-Type": "application/vnd.google-earth.kml+xml",
          "Content-Disposition": `attachment; filename="${encodeURIComponent("_north_-_ridge__anr_monitoring_plots.kml")}"`
        })
      );
      expect(response.send).toHaveBeenCalledWith("<kml></kml>");
    });
  });

  describe("getPlotGeometryKmz", () => {
    const createResponse = () => {
      const stream = new PassThrough();
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      const response = Object.assign(stream, { set: jest.fn() }) as unknown as Response;
      return { response, getBody: () => Buffer.concat(chunks) };
    };

    it("should throw UnauthorizedException when policy does not authorize", async () => {
      const { response } = createResponse();
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.getPlotGeometryKmz(sitePolygonUuid, response)).rejects.toThrow(UnauthorizedException);
      expect(response.set).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when no plot exists", async () => {
      const { response } = createResponse();
      anrPlotGeometryService.requirePlot.mockRejectedValue(new NotFoundException());

      await expect(controller.getPlotGeometryKmz(sitePolygonUuid, response)).rejects.toThrow(NotFoundException);
      expect(response.set).not.toHaveBeenCalled();
    });

    it("should throw BadRequestException when the site polygon is not eligible", async () => {
      const { response } = createResponse();
      anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots.mockRejectedValue(new BadRequestException());

      await expect(controller.getPlotGeometryKmz(sitePolygonUuid, response)).rejects.toThrow(BadRequestException);
      expect(response.set).not.toHaveBeenCalled();
    });

    it("should stream a zip with the plot KML as its only doc.kml entry, named 'polygon' when the polygon has no name", async () => {
      const { response, getBody } = createResponse();
      policyService.authorize.mockResolvedValue(undefined);
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);
      anrPlotGeometryService.buildPlotKml.mockReturnValue("<kml></kml>");

      await controller.getPlotGeometryKmz(sitePolygonUuid, response);

      expect(anrPlotGeometryService.buildPlotKml).toHaveBeenCalledWith(mockPlot);
      expect(response.set).toHaveBeenCalledWith(
        expect.objectContaining({
          "Content-Type": "application/vnd.google-earth.kmz",
          "Content-Disposition": `attachment; filename="${encodeURIComponent("polygon_anr_monitoring_plots.kmz")}"`
        })
      );
      const entries = new AdmZip(getBody()).getEntries();
      expect(entries.map(({ entryName }) => entryName)).toEqual(["doc.kml"]);
      expect(entries[0].getData().toString()).toBe("<kml></kml>");
    });
  });

  describe("upsertPlotGeometry", () => {
    beforeEach(() => {
      anrPlotGeometryService.getPlot.mockResolvedValue(null);
    });

    it("should authorize update against the existing plot when replacing", async () => {
      anrPlotGeometryService.getPlot.mockResolvedValue(mockPlot as AnrPlotGeometry);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      const file = createMockFile();

      await expect(controller.upsertPlotGeometry(sitePolygonUuid, file)).rejects.toThrow(UnauthorizedException);
      expect(anrPlotGeometryService.getPlot).toHaveBeenCalledWith(mockSitePolygon.id, ["id", "sitePolygonId"]);
      expect(policyService.authorize).toHaveBeenCalledWith("update", mockPlot);
      expect(geometryFileProcessingService.parseGeometryFile).not.toHaveBeenCalled();
    });

    it("should throw UnauthorizedException when policy does not authorize", async () => {
      policyService.authorize.mockRejectedValue(new UnauthorizedException());
      const file = createMockFile();

      await expect(controller.upsertPlotGeometry(sitePolygonUuid, file)).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith(
        "create",
        expect.objectContaining({ sitePolygonId: mockSitePolygon.id })
      );
      expect(geometryFileProcessingService.parseGeometryFile).not.toHaveBeenCalled();
      expect(anrPlotGeometryService.upsertPlot).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when site polygon does not exist", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots.mockRejectedValue(
        new NotFoundException(`Site polygon not found: ${sitePolygonUuid}`)
      );
      const file = createMockFile();

      await expect(controller.upsertPlotGeometry(sitePolygonUuid, file)).rejects.toThrow(NotFoundException);
      await expect(controller.upsertPlotGeometry(sitePolygonUuid, file)).rejects.toThrow(
        `Site polygon not found: ${sitePolygonUuid}`
      );

      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(policyService.authorize).not.toHaveBeenCalled();
      expect(geometryFileProcessingService.parseGeometryFile).not.toHaveBeenCalled();
    });

    it("should throw BadRequestException when file parsing fails", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      geometryFileProcessingService.parseGeometryFile.mockRejectedValue(
        new BadRequestException("Invalid file format or no features found")
      );
      const file = createMockFile();

      await expect(controller.upsertPlotGeometry(sitePolygonUuid, file)).rejects.toThrow(BadRequestException);

      expect(geometryFileProcessingService.parseGeometryFile).toHaveBeenCalledWith(file);
      expect(anrPlotGeometryService.upsertPlot).not.toHaveBeenCalled();
    });

    it("should parse file, upsert plot and return JSON:API document", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      geometryFileProcessingService.parseGeometryFile.mockResolvedValue(featureCollection);
      anrPlotGeometryService.upsertPlot.mockResolvedValue(mockPlot as AnrPlotGeometry);

      const file = createMockFile();
      const result = await controller.upsertPlotGeometry(sitePolygonUuid, file);

      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(geometryFileProcessingService.parseGeometryFile).toHaveBeenCalledWith(file);
      expect(anrPlotGeometryService.upsertPlot).toHaveBeenCalledWith(mockSitePolygon.id, featureCollection, 1);

      const serialized = serialize(result);
      expect(serialized.data).toBeDefined();
      if (serialized.data != null && !Array.isArray(serialized.data)) {
        expect(serialized.data.type).toBe("anrPlotGeometries");
        expect(serialized.data.id).toBe(sitePolygonUuid);
      }
    });
  });

  describe("deletePlotGeometry", () => {
    it("should throw UnauthorizedException when policy does not authorize", async () => {
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);
      policyService.authorize.mockRejectedValue(new UnauthorizedException());

      await expect(controller.deletePlotGeometry(sitePolygonUuid)).rejects.toThrow(UnauthorizedException);
      expect(policyService.authorize).toHaveBeenCalledWith("delete", mockPlot);
      expect(anrPlotGeometryService.deletePlot).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when no plot exists for site polygon", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      anrPlotGeometryService.requirePlot.mockRejectedValue(
        new NotFoundException(`No ANR plot geometry found for site polygon id ${mockSitePolygon.id}`)
      );

      await expect(controller.deletePlotGeometry(sitePolygonUuid)).rejects.toThrow(NotFoundException);
      await expect(controller.deletePlotGeometry(sitePolygonUuid)).rejects.toThrow(
        `No ANR plot geometry found for site polygon id ${mockSitePolygon.id}`
      );
      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(anrPlotGeometryService.requirePlot).toHaveBeenCalledWith(mockSitePolygon.id);
      expect(policyService.authorize).not.toHaveBeenCalled();
      expect(anrPlotGeometryService.deletePlot).not.toHaveBeenCalled();
    });

    it("should delete plot and return deleted response when plot exists", async () => {
      policyService.authorize.mockResolvedValue(undefined);
      anrPlotGeometryService.requirePlot.mockResolvedValue(mockPlot as AnrPlotGeometry);
      anrPlotGeometryService.deletePlot.mockResolvedValue(undefined);

      const result = await controller.deletePlotGeometry(sitePolygonUuid);

      expect(policyService.authorize).toHaveBeenCalledWith("delete", mockPlot);
      expect(anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots).toHaveBeenCalledWith(sitePolygonUuid);
      expect(anrPlotGeometryService.requirePlot).toHaveBeenCalledWith(mockSitePolygon.id);
      expect(anrPlotGeometryService.deletePlot).toHaveBeenCalledWith(mockSitePolygon.id);

      expect(result).toHaveProperty("meta");
      expect(result.meta).toHaveProperty("resourceType", "anrPlotGeometries");
      expect(result.meta).toHaveProperty("resourceIds", [sitePolygonUuid]);
    });
  });
});
