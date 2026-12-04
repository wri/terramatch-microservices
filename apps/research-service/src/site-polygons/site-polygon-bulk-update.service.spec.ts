import { Test } from "@nestjs/testing";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { SitePolygon, User } from "@terramatch-microservices/database/entities";
import { SitePolygonBulkUpdateService } from "./site-polygon-bulk-update.service";
import { SitePolygonsService } from "./site-polygons.service";
import { SitePolygonCreationService } from "./site-polygon-creation.service";

describe("SitePolygonBulkUpdateService", () => {
  let service: SitePolygonBulkUpdateService;
  let creationService: DeepMocked<SitePolygonCreationService>;
  let sitePolygonsService: DeepMocked<SitePolygonsService>;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        SitePolygonBulkUpdateService,
        { provide: SitePolygonsService, useValue: (sitePolygonsService = createMock<SitePolygonsService>()) },
        { provide: SitePolygonCreationService, useValue: (creationService = createMock<SitePolygonCreationService>()) }
      ]
    }).compile();

    service = module.get(SitePolygonBulkUpdateService);
    jest.spyOn(User, "findByPk").mockResolvedValue(null);
    creationService.bulkUpdateSitePolygonAttributes.mockImplementation(async uuids =>
      uuids.map(uuid => ({ uuid }) as SitePolygon)
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("updateAttributes", () => {
    it("creates the versions in chunks of 100, one transaction each, and reports progress after each chunk", async () => {
      const uuids = Array.from({ length: 250 }, (_, index) => `polygon-${index}`);
      const onProgress = jest.fn().mockResolvedValue(undefined);

      const newVersions = await service.updateAttributes(uuids, { numTrees: 5 }, 1, onProgress);

      const batches = creationService.bulkUpdateSitePolygonAttributes.mock.calls.map(([batch]) => batch);
      expect(batches.map(batch => batch.length)).toEqual([100, 100, 50]);
      expect(batches.flat()).toEqual(uuids);
      const transactions = creationService.bulkUpdateSitePolygonAttributes.mock.calls.map(call => call[5]);
      expect(new Set(transactions).size).toBe(3);
      expect(onProgress.mock.calls).toEqual([[100], [200], [250]]);
      expect(newVersions.map(({ uuid }) => uuid)).toEqual(uuids);
    });

    it("still queues Greenhouse validation for the chunks that committed when a later chunk fails", async () => {
      jest.spyOn(User, "findByPk").mockResolvedValue({ getSourceFromRoles: () => "greenhouse" } as unknown as User);
      sitePolygonsService.enqueuePolygonValidation.mockResolvedValue(undefined);
      creationService.bulkUpdateSitePolygonAttributes
        .mockImplementationOnce(async uuids =>
          uuids.map(uuid => ({ uuid, polygonUuid: `geometry-${uuid}`, siteUuid: "site-1" }) as SitePolygon)
        )
        .mockRejectedValueOnce(new Error("chunk failed"));
      const uuids = Array.from({ length: 150 }, (_, index) => `polygon-${index}`);

      await expect(service.updateAttributes(uuids, { numTrees: 5 }, 1)).rejects.toThrow("chunk failed");

      expect(sitePolygonsService.enqueuePolygonValidation).toHaveBeenCalledWith(
        uuids.slice(0, 100).map(uuid => `geometry-${uuid}`),
        1,
        { siteUuid: "site-1", triggerType: "gh_push" }
      );
    });

    it("works without a progress callback", async () => {
      const newVersions = await service.updateAttributes(["polygon-1", "polygon-2"], { numTrees: 5 }, 1);

      expect(creationService.bulkUpdateSitePolygonAttributes).toHaveBeenCalledTimes(1);
      expect(newVersions).toHaveLength(2);
    });
  });
});
