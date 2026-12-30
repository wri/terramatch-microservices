import { Test } from "@nestjs/testing";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { getQueueToken } from "@nestjs/bullmq";
import { Job, Queue } from "bullmq";
import { Polygon } from "geojson";
import { PolicyService } from "@terramatch-microservices/common";
import { EventService } from "@terramatch-microservices/common/events/event.service";
import { GwcTileInvalidationService } from "@terramatch-microservices/common/gwc/gwc-tile-invalidation.service";
import { mockUserContext } from "@terramatch-microservices/common/util/testing";
import { PolygonStatus, VALIDATION_CRITERIA_IDS } from "@terramatch-microservices/database/constants";
import { CriteriaSite, SitePolygon } from "@terramatch-microservices/database/entities";
import {
  PolygonGeometryFactory,
  SiteFactory,
  SitePolygonFactory,
  UserFactory
} from "@terramatch-microservices/database/factories";
import { BoundingBoxService } from "../bounding-boxes/bounding-box.service";
import { GeometryFileProcessingService } from "../site-polygons/geometry-file-processing.service";
import { PointGeometryCreationService } from "../site-polygons/point-geometry-creation.service";
import { PolygonAttributeValuesService } from "../site-polygons/polygon-attribute-values.service";
import { PolygonGeometryCreationService } from "../site-polygons/polygon-geometry-creation.service";
import { SitePolygonCreationService } from "../site-polygons/site-polygon-creation.service";
import { SitePolygonVersioningService } from "../site-polygons/site-polygon-versioning.service";
import { DuplicateGeometryValidator } from "../validations/validators/duplicate-geometry.validator";
import { ValidationService } from "../validations/validation.service";
import { VoronoiService } from "../voronoi/voronoi.service";
import { PolygonListClippingRequestBody } from "./dto/clip-polygon-request.dto";
import { PolygonClippingController } from "./polygon-clipping.controller";
import { ClippingJobData, ClippingProcessor } from "./polygon-clipping.processor";
import { PolygonClippingService } from "./polygon-clipping.service";

const rectangle = (west: number, east: number): Polygon => ({
  type: "Polygon",
  coordinates: [
    [
      [west, 10],
      [east, 10],
      [east, 10.005],
      [west, 10.005],
      [west, 10]
    ]
  ]
});

// The two rectangles share a strip 0.00001 degrees wide. Only the larger one is clipped.
const LARGER_GEOMETRY = rectangle(20, 20.005);
const SMALLER_GEOMETRY = rectangle(20.00499, 20.008);

describe("Fix Overlap review state (DB)", () => {
  let controller: PolygonClippingController;
  let processor: ClippingProcessor;
  let clippingQueue: DeepMocked<Queue>;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      controllers: [PolygonClippingController],
      providers: [
        ClippingProcessor,
        PolygonClippingService,
        SitePolygonCreationService,
        SitePolygonVersioningService,
        PolygonGeometryCreationService,
        { provide: getQueueToken("clipping"), useValue: (clippingQueue = createMock<Queue>()) },
        { provide: getQueueToken("email"), useValue: createMock<Queue>() },
        { provide: PolicyService, useValue: createMock<PolicyService>() },
        { provide: ValidationService, useValue: createMock<ValidationService>() },
        { provide: PointGeometryCreationService, useValue: createMock<PointGeometryCreationService>() },
        { provide: PolygonAttributeValuesService, useValue: createMock<PolygonAttributeValuesService>() },
        { provide: DuplicateGeometryValidator, useValue: createMock<DuplicateGeometryValidator>() },
        { provide: VoronoiService, useValue: createMock<VoronoiService>() },
        { provide: GeometryFileProcessingService, useValue: createMock<GeometryFileProcessingService>() },
        { provide: EventService, useValue: createMock<EventService>() },
        { provide: BoundingBoxService, useValue: createMock<BoundingBoxService>() },
        { provide: GwcTileInvalidationService, useValue: createMock<GwcTileInvalidationService>() }
      ]
    }).compile();

    controller = module.get(PolygonClippingController);
    processor = module.get(ClippingProcessor);
  });

  const createOverlappingPolygons = async (status: PolygonStatus) => {
    const { uuid: siteUuid } = await SiteFactory.create();
    const largerGeometry = await PolygonGeometryFactory.create({ polygon: LARGER_GEOMETRY });
    const smallerGeometry = await PolygonGeometryFactory.create({ polygon: SMALLER_GEOMETRY });
    const larger = await SitePolygonFactory.create({ siteUuid, polygonUuid: largerGeometry.uuid, status });
    const smaller = await SitePolygonFactory.create({ siteUuid, polygonUuid: smallerGeometry.uuid, status });
    await CriteriaSite.create({
      criteriaId: VALIDATION_CRITERIA_IDS.OVERLAPPING,
      polygonId: larger.polygonUuid,
      valid: false,
      extraInfo: [{ polyUuid: smaller.polygonUuid, percentage: 0.2, intersectionArea: 0.06 }]
    } as CriteriaSite);
    return { larger, smaller };
  };

  // Runs the request and then the job it queued, with the data the controller put on the queue.
  const fixOverlap = async (polygon: SitePolygon, role: string) => {
    const user = await UserFactory.create({ roles: [role] });
    mockUserContext({ userId: user.id });
    await controller.createPolygonListClippedVersions({
      data: { type: "polygon-clipping", attributes: { polygonUuids: [polygon.polygonUuid] } }
    } as PolygonListClippingRequestBody);

    const data = clippingQueue.add.mock.calls[0][1] as ClippingJobData;
    await processor.processDelayedJob({ data } as Job<ClippingJobData>);

    return await SitePolygon.findOne({ where: { primaryUuid: polygon.primaryUuid, isActive: true } });
  };

  it.each<[string, PolygonStatus, PolygonStatus]>([
    ["admin-super", "pending-approval", "pending-approval"],
    ["admin-super", "approved", "pending-approval"],
    ["admin-super", "information-required", "information-required"],
    ["admin-super", "draft", "draft"],
    ["admin-terrafund", "pending-approval", "pending-approval"],
    ["project-manager", "pending-approval", "pending-approval"],
    ["project-developer", "pending-approval", "draft"]
  ])("when %s fixes a polygon in %s, the new version is %s", async (role, before, after) => {
    const { larger, smaller } = await createOverlappingPolygons(before);

    const activeVersion = await fixOverlap(larger, role);

    expect(activeVersion?.uuid).not.toBe(larger.uuid);
    expect(activeVersion?.polygonUuid).not.toBe(larger.polygonUuid);
    expect(activeVersion?.status).toBe(after);

    await smaller.reload();
    expect(smaller.isActive).toBe(true);
    expect(smaller.status).toBe(before);
  });
});
