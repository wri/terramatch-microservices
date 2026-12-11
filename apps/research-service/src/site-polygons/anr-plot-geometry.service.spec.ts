import { Test, TestingModule } from "@nestjs/testing";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { AnrPlotGeometryService } from "./anr-plot-geometry.service";
import { AnrPlotGeometry, SitePolygon } from "@terramatch-microservices/database/entities";
import { FeatureCollection } from "geojson";

jest.mock("@terramatch-microservices/database/entities", () => {
  const mockTransaction = {};
  const mockTransactionFn = jest
    .fn()
    .mockImplementation((callback: (t: typeof mockTransaction) => Promise<unknown>) => callback(mockTransaction));

  const AnrPlotGeometry = {
    findOne: jest.fn(),
    destroy: jest.fn(),
    create: jest.fn()
  };

  Object.defineProperty(AnrPlotGeometry, "sql", {
    get() {
      return { transaction: mockTransactionFn };
    },
    configurable: true
  });

  return {
    AnrPlotGeometry,
    SitePolygon: {
      findOne: jest.fn()
    }
  };
});

describe("AnrPlotGeometryService", () => {
  let service: AnrPlotGeometryService;

  const sitePolygonId = 42;

  const mockPlot: Pick<AnrPlotGeometry, "id" | "uuid" | "sitePolygonId" | "geojson" | "plotCount" | "createdBy"> = {
    id: 1,
    uuid: "plot-uuid-123",
    sitePolygonId,
    geojson: { type: "FeatureCollection", features: [] },
    plotCount: 5,
    createdBy: 10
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

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [AnrPlotGeometryService]
    }).compile();

    service = module.get<AnrPlotGeometryService>(AnrPlotGeometryService);
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  describe("assertSitePolygonEligibleForAnrPlotGeometry", () => {
    it("should throw when status is not approved or pending approval", () => {
      const sitePolygon = {
        status: "draft",
        practice: ["assisted-natural-regeneration"]
      } as SitePolygon;

      expect(() => service.assertSitePolygonEligibleForAnrPlotGeometry(sitePolygon)).toThrow(BadRequestException);
      expect(() => service.assertSitePolygonEligibleForAnrPlotGeometry(sitePolygon)).toThrow(
        "ANR monitoring plots are only available for site polygons with approved or pending-approval status."
      );
    });

    it("should throw when practice does not include assisted-natural-regeneration", () => {
      const sitePolygon = {
        status: "approved",
        practice: ["tree-planting"]
      } as SitePolygon;

      expect(() => service.assertSitePolygonEligibleForAnrPlotGeometry(sitePolygon)).toThrow(BadRequestException);
      expect(() => service.assertSitePolygonEligibleForAnrPlotGeometry(sitePolygon)).toThrow(
        "ANR monitoring plots require the assisted-natural-regeneration restoration practice on the site polygon."
      );
    });

    it("should throw when practice is null", () => {
      const sitePolygon = { status: "approved", practice: null } as SitePolygon;

      expect(() => service.assertSitePolygonEligibleForAnrPlotGeometry(sitePolygon)).toThrow(BadRequestException);
    });

    it("should throw when status is null", () => {
      const sitePolygon = { status: null, practice: ["assisted-natural-regeneration"] } as SitePolygon;

      expect(() => service.assertSitePolygonEligibleForAnrPlotGeometry(sitePolygon)).toThrow(BadRequestException);
    });

    it.each(["information-required", "draft"])("should throw when status is %s", status => {
      const sitePolygon = { status, practice: ["assisted-natural-regeneration"] } as SitePolygon;

      expect(() => service.assertSitePolygonEligibleForAnrPlotGeometry(sitePolygon)).toThrow(BadRequestException);
    });

    it("should not throw when pending approval and practice includes assisted-natural-regeneration", () => {
      const sitePolygon = {
        status: "pending-approval",
        practice: ["assisted-natural-regeneration"]
      } as SitePolygon;

      expect(() => service.assertSitePolygonEligibleForAnrPlotGeometry(sitePolygon)).not.toThrow();
    });

    it("should not throw when approved and practice includes assisted-natural-regeneration", () => {
      const sitePolygon = {
        status: "approved",
        practice: ["tree-planting", "assisted-natural-regeneration"]
      } as SitePolygon;

      expect(() => service.assertSitePolygonEligibleForAnrPlotGeometry(sitePolygon)).not.toThrow();
    });
  });

  describe("requireSitePolygonEligibleForAnrPlots", () => {
    it("should throw NotFoundException when site polygon is missing", async () => {
      (SitePolygon.findOne as jest.Mock).mockResolvedValue(null);

      await expect(service.requireSitePolygonEligibleForAnrPlots("missing-uuid")).rejects.toThrow(NotFoundException);
      await expect(service.requireSitePolygonEligibleForAnrPlots("missing-uuid")).rejects.toThrow(
        "Site polygon not found: missing-uuid"
      );
    });

    it("should throw BadRequestException when site polygon is not eligible", async () => {
      (SitePolygon.findOne as jest.Mock).mockResolvedValue({
        uuid: "sp-1",
        status: "information-required",
        practice: ["assisted-natural-regeneration"]
      } as SitePolygon);

      await expect(service.requireSitePolygonEligibleForAnrPlots("sp-1")).rejects.toThrow(BadRequestException);
    });

    it("should return site polygon when eligible", async () => {
      const eligible = {
        uuid: "sp-1",
        status: "approved",
        practice: ["assisted-natural-regeneration"]
      } as SitePolygon;
      (SitePolygon.findOne as jest.Mock).mockResolvedValue(eligible);

      const result = await service.requireSitePolygonEligibleForAnrPlots("sp-1");

      expect(SitePolygon.findOne).toHaveBeenCalledWith({
        where: { uuid: "sp-1" },
        attributes: ["id", "status", "practice", "polyName"]
      });
      expect(result).toBe(eligible);
    });
  });

  describe("getPlot", () => {
    it("should return plot when found for site polygon", async () => {
      (AnrPlotGeometry.findOne as jest.Mock).mockResolvedValue(mockPlot as AnrPlotGeometry);

      const result = await service.getPlot(sitePolygonId);

      expect(AnrPlotGeometry.findOne).toHaveBeenCalledWith({
        where: { sitePolygonId }
      });
      expect(result).toEqual(mockPlot);
    });

    it("should only load the requested attributes", async () => {
      (AnrPlotGeometry.findOne as jest.Mock).mockResolvedValue(mockPlot as AnrPlotGeometry);

      await service.getPlot(sitePolygonId, ["id", "sitePolygonId"]);

      expect(AnrPlotGeometry.findOne).toHaveBeenCalledWith({
        where: { sitePolygonId },
        attributes: ["id", "sitePolygonId"]
      });
    });

    it("should return null when no plot exists for site polygon", async () => {
      (AnrPlotGeometry.findOne as jest.Mock).mockResolvedValue(null);

      const result = await service.getPlot(999);

      expect(AnrPlotGeometry.findOne).toHaveBeenCalledWith({
        where: { sitePolygonId: 999 }
      });
      expect(result).toBeNull();
    });
  });

  describe("requirePlot", () => {
    it("should return plot when found", async () => {
      (AnrPlotGeometry.findOne as jest.Mock).mockResolvedValue(mockPlot as AnrPlotGeometry);

      const result = await service.requirePlot(sitePolygonId);

      expect(AnrPlotGeometry.findOne).toHaveBeenCalledWith({
        where: { sitePolygonId }
      });
      expect(result).toEqual(mockPlot);
    });

    it("should throw NotFoundException when plot not found", async () => {
      (AnrPlotGeometry.findOne as jest.Mock).mockResolvedValue(null);

      await expect(service.requirePlot(999)).rejects.toThrow(NotFoundException);
      await expect(service.requirePlot(999)).rejects.toThrow("No ANR plot geometry found for site polygon id 999");
    });
  });

  describe("upsertPlot", () => {
    const collectionWithFeature = (feature: Partial<FeatureCollection["features"][number]>): FeatureCollection => ({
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
          properties: { plotId: 1 },
          ...feature
        }
      ]
    });

    it("should throw BadRequestException when geometry type is unsupported", async () => {
      const badCollection = collectionWithFeature({
        geometry: {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 1]
          ]
        }
      });

      await expect(service.upsertPlot(sitePolygonId, badCollection, 1)).rejects.toThrow(
        'unsupported geometry type "LineString"'
      );
      expect(AnrPlotGeometry.sql.transaction).not.toHaveBeenCalled();
    });

    it("should throw BadRequestException when properties are null or not an object", async () => {
      await expect(service.upsertPlot(sitePolygonId, collectionWithFeature({ properties: null }), 1)).rejects.toThrow(
        "invalid properties"
      );
      await expect(
        service.upsertPlot(sitePolygonId, collectionWithFeature({ properties: ["plotId"] as never }), 1)
      ).rejects.toThrow("invalid properties");
      expect(AnrPlotGeometry.sql.transaction).not.toHaveBeenCalled();
    });

    it("should throw BadRequestException when plotId is missing or invalid", async () => {
      await expect(
        service.upsertPlot(sitePolygonId, collectionWithFeature({ properties: { areaM2: 10 } }), 1)
      ).rejects.toThrow("plotId is required");
      await expect(
        service.upsertPlot(sitePolygonId, collectionWithFeature({ properties: { plotId: 0 } }), 1)
      ).rejects.toThrow("plotId must be a positive finite number");
      await expect(
        service.upsertPlot(
          sitePolygonId,
          collectionWithFeature({ properties: { plotId: Number.POSITIVE_INFINITY } }),
          1
        )
      ).rejects.toThrow("plotId must be a positive finite number");
      expect(AnrPlotGeometry.sql.transaction).not.toHaveBeenCalled();
    });

    it("should throw BadRequestException when optional properties have invalid types", async () => {
      await expect(
        service.upsertPlot(sitePolygonId, collectionWithFeature({ properties: { plotId: 1, areaM2: "10" } }), 1)
      ).rejects.toThrow("areaM2 must be a finite number");
      await expect(
        service.upsertPlot(sitePolygonId, collectionWithFeature({ properties: { plotId: 1, select: 123 } }), 1)
      ).rejects.toThrow("select must be a string or null");
      expect(AnrPlotGeometry.sql.transaction).not.toHaveBeenCalled();
    });

    it("should accept MultiPolygon geometry and optional null select", async () => {
      (AnrPlotGeometry.destroy as jest.Mock).mockResolvedValue(1);
      (AnrPlotGeometry.create as jest.Mock).mockResolvedValue(mockPlot);
      const multiPolygonCollection = collectionWithFeature({
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [
              [
                [0, 0],
                [0.001, 0],
                [0.001, 0.001],
                [0, 0.001],
                [0, 0]
              ]
            ]
          ]
        },
        properties: { plotId: 2, areaM2: undefined, select: null }
      });

      await service.upsertPlot(sitePolygonId, multiPolygonCollection, 10);

      expect(AnrPlotGeometry.create).toHaveBeenCalledWith(
        expect.objectContaining({
          geojson: multiPolygonCollection,
          plotCount: 1
        }),
        expect.objectContaining({ transaction: expect.anything() })
      );
    });

    it("should throw BadRequestException when feature properties use snake_case", async () => {
      const badCollection: FeatureCollection = {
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
            properties: { plot_id: 1 }
          }
        ]
      };

      await expect(service.upsertPlot(sitePolygonId, badCollection, 1)).rejects.toThrow(BadRequestException);
      await expect(service.upsertPlot(sitePolygonId, badCollection, 1)).rejects.toThrow("camelCase");
      expect(AnrPlotGeometry.sql.transaction).not.toHaveBeenCalled();
    });

    it("should throw BadRequestException when feature properties include unknown keys", async () => {
      const badCollection: FeatureCollection = {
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
            properties: { plotId: 1, extraField: "nope" }
          }
        ]
      };

      await expect(service.upsertPlot(sitePolygonId, badCollection, 1)).rejects.toThrow(BadRequestException);
      await expect(service.upsertPlot(sitePolygonId, badCollection, 1)).rejects.toThrow(
        "Invalid ANR plot property key"
      );
      expect(AnrPlotGeometry.sql.transaction).not.toHaveBeenCalled();
    });

    it("should destroy existing plot and create new one within transaction", async () => {
      (AnrPlotGeometry.destroy as jest.Mock).mockResolvedValue(1);
      (AnrPlotGeometry.create as jest.Mock).mockResolvedValue(mockPlot);

      const result = await service.upsertPlot(sitePolygonId, featureCollection, 10);

      expect(AnrPlotGeometry.sql.transaction).toHaveBeenCalled();
      expect(AnrPlotGeometry.destroy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { sitePolygonId }
        })
      );
      expect(AnrPlotGeometry.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sitePolygonId,
          plotCount: 1,
          createdBy: 10
        }),
        expect.objectContaining({ transaction: expect.anything() })
      );
      expect(result).toEqual(mockPlot);
    });
  });

  describe("deletePlot", () => {
    it("should call destroy with site polygon id", async () => {
      (AnrPlotGeometry.destroy as jest.Mock).mockResolvedValue(1);

      await service.deletePlot(sitePolygonId);

      expect(AnrPlotGeometry.destroy).toHaveBeenCalledWith({
        where: { sitePolygonId }
      });
    });
  });

  describe("buildPlotKml", () => {
    it("should name each placemark after its plot and keep plot attributes", () => {
      const kml = service.buildPlotKml({ ...mockPlot, geojson: featureCollection } as AnrPlotGeometry);

      expect(kml).toContain("<Placemark>");
      expect(kml).toContain("<name>Plot 1</name>");
      expect(kml).toContain('<Data name="plotId"><value>1</value></Data>');
      expect(kml).toContain('<Data name="areaM2"><value>2</value></Data>');
      expect(kml).toContain("<Polygon>");
      expect(kml).toContain("<coordinates>0,0\n0.001,0\n0.001,0.001\n0,0.001\n0,0</coordinates>");
    });
  });
});
