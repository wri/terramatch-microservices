import { EntitiesService } from "../entities.service";
import {
  MediaFactory,
  NurseryFactory,
  NurseryReportFactory,
  ProjectFactory,
  ProjectReportFactory,
  SiteFactory,
  SiteReportFactory
} from "@terramatch-microservices/database/factories";
import { buildJsonApi, getStableRequestQuery, Resource } from "@terramatch-microservices/common/util";
import { MediaDto } from "@terramatch-microservices/common/dto/media.dto";
import { MediaProcessor } from "./media.processor";
import { Media } from "@terramatch-microservices/database/entities";
import { EntityType } from "@terramatch-microservices/database/constants/entities";
import { MediaQueryDto } from "../dto/media-query.dto";
import { mockEntityService } from "./entity.processor.spec";

describe("MediaProcessor", () => {
  let processor: MediaProcessor;
  let service: EntitiesService;

  async function expectMediasEntries(
    response: Media[],
    entityType: EntityType,
    entityUuid: string,
    query: object = {}
  ) {
    await processor.getAssociations();
    const document = buildJsonApi(MediaDto, { forceDataArray: true });
    await processor.addDtos(document);
    const result = document.serialize();

    const data = result.data as Resource[];
    expect(data.length).toEqual(response.length);

    response.forEach(({ uuid }) => {
      const dto = data.find(({ id }) => id === uuid)?.attributes as unknown as MediaDto;
      expect(dto).not.toBeNull();
    });

    expect(result.meta.indices?.[0]).toMatchObject({
      resource: "media",
      requestPath: `/entities/v3/${entityType}/${entityUuid}/media${getStableRequestQuery(query)}`,
      ids: undefined
    });
  }

  beforeEach(async () => {
    service = (await mockEntityService()).get(EntitiesService);
  });

  afterEach(async () => {
    jest.resetAllMocks();
    await Media.truncate();
  });

  describe("addDtos", () => {
    it("returns entityType/entityUuid per media owner (not base entity) when index has mixed owners", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const projectMedia = await MediaFactory.project(project).create();
      const siteMedia = await MediaFactory.site(site).create();

      processor = service.createAssociationProcessor("projects", project.uuid, "media", {}) as MediaProcessor;

      const document = buildJsonApi(MediaDto, { forceDataArray: true });
      await processor.addDtos(document);
      const result = document.serialize();
      const data = result.data as Resource[];

      const projectDto = data.find(d => d.id === projectMedia.uuid)?.attributes as unknown as MediaDto;
      const siteDto = data.find(d => d.id === siteMedia.uuid)?.attributes as unknown as MediaDto;
      expect(projectDto.entityType).toBe("projects");
      expect(projectDto.entityUuid).toBe(project.uuid);
      expect(siteDto.entityType).toBe("sites");
      expect(siteDto.entityUuid).toBe(site.uuid);
    });

    it("should include media entries for the project associated to the processor at creation", async () => {
      const project = await ProjectFactory.create();
      const media = await MediaFactory.project(project).create();

      processor = service.createAssociationProcessor("projects", project.uuid, "media", {}) as MediaProcessor;

      await expectMediasEntries([media], "projects", project.uuid);
    });

    it("should include media entries for the site associated to the processor at creation", async () => {
      const site = await SiteFactory.create();
      const media = await MediaFactory.site(site).create();

      processor = service.createAssociationProcessor("sites", site.uuid, "media", {}) as MediaProcessor;

      await expectMediasEntries([media], "sites", site.uuid);
    });

    it("should include media entries for the nursery associated to the processor at creation", async () => {
      const nursery = await NurseryFactory.create();
      const media = await MediaFactory.nursery(nursery).create();

      processor = service.createAssociationProcessor("nurseries", nursery.uuid, "media", {}) as MediaProcessor;

      await expectMediasEntries([media], "nurseries", nursery.uuid);
    });

    it("should include media entries for the project report associated to the processor at creation", async () => {
      const project = await ProjectFactory.create();
      const projectReport = await ProjectReportFactory.create({ projectId: project.id });
      const site = await SiteFactory.create({ projectId: project.id });
      await SiteReportFactory.create({ siteId: site.id, dueAt: projectReport.dueAt });
      const nursery = await NurseryFactory.create({ projectId: project.id });
      await NurseryReportFactory.create({ nurseryId: nursery.id, dueAt: projectReport.dueAt });
      const media = await MediaFactory.projectReport(projectReport).create();

      processor = service.createAssociationProcessor(
        "projectReports",
        projectReport.uuid,
        "media",
        {}
      ) as MediaProcessor;

      await expectMediasEntries([media], "projectReports", projectReport.uuid);
    });

    it("should coerce string dueAt to Date when loading project report media", async () => {
      const project = await ProjectFactory.create();
      const dueAt = new Date("2024-12-31T00:00:00.000Z");
      const projectReport = await ProjectReportFactory.create({ projectId: project.id, dueAt });
      const site = await SiteFactory.create({ projectId: project.id });
      await SiteReportFactory.create({ siteId: site.id, dueAt });
      const nursery = await NurseryFactory.create({ projectId: project.id });
      await NurseryReportFactory.create({ nurseryId: nursery.id, dueAt });
      const media = await MediaFactory.projectReport(projectReport).create();

      processor = service.createAssociationProcessor(
        "projectReports",
        projectReport.uuid,
        "media",
        {}
      ) as MediaProcessor;

      const entity = await processor.getBaseEntity();
      Object.defineProperty(entity, "dueAt", {
        configurable: true,
        enumerable: true,
        value: dueAt.toISOString()
      });

      await expectMediasEntries([media], "projectReports", projectReport.uuid);
    });

    it("should include media entries for the site report associated to the processor at creation", async () => {
      const siteReport = await SiteReportFactory.create();
      const media = await MediaFactory.siteReport(siteReport).create();

      processor = service.createAssociationProcessor("siteReports", siteReport.uuid, "media", {}) as MediaProcessor;

      await expectMediasEntries([media], "siteReports", siteReport.uuid);
    });
  });

  describe("getMapIndex", () => {
    it("returns only geotagged media across the project scope", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const siteReport = await SiteReportFactory.create({ siteId: site.id });
      const projectMedia = await MediaFactory.project(project).create({ lat: 1, lng: 2 });
      const siteMedia = await MediaFactory.site(site).create({ lat: 3, lng: 4 });
      const siteReportMedia = await MediaFactory.siteReport(siteReport).create({ lat: 5, lng: 6 });
      await MediaFactory.project(project).create();
      await MediaFactory.site(site).create({ lat: 7, lng: null });
      await MediaFactory.project(await ProjectFactory.create()).create({ lat: 8, lng: 9 });

      processor = service.createAssociationProcessor("projects", project.uuid, "media") as MediaProcessor;
      const entries = await processor.getMapIndex();

      expect(entries.map(({ uuid }) => uuid).sort()).toEqual(
        [projectMedia.uuid, siteMedia.uuid, siteReportMedia.uuid].sort()
      );
      expect(entries.find(({ uuid }) => uuid === siteMedia.uuid)).toMatchObject({
        name: siteMedia.name,
        lat: 3,
        lng: 4
      });
    });

    it("sets siteUuid for site and site report media, and null for other owners", async () => {
      const project = await ProjectFactory.create();
      const [site, otherSite] = await SiteFactory.createMany(2, { projectId: project.id });
      const siteReport = await SiteReportFactory.create({ siteId: otherSite.id });
      const nursery = await NurseryFactory.create({ projectId: project.id });
      const siteMedia = await MediaFactory.site(site).create({ lat: 1, lng: 1 });
      const siteReportMedia = await MediaFactory.siteReport(siteReport).create({ lat: 1, lng: 1 });
      const projectMedia = await MediaFactory.project(project).create({ lat: 1, lng: 1 });
      const projectReportMedia = await MediaFactory.projectReport(
        await ProjectReportFactory.create({ projectId: project.id })
      ).create({ lat: 1, lng: 1 });
      const nurseryMedia = await MediaFactory.nursery(nursery).create({ lat: 1, lng: 1 });

      processor = service.createAssociationProcessor("projects", project.uuid, "media") as MediaProcessor;
      const siteUuidByMedia = new Map((await processor.getMapIndex()).map(({ uuid, siteUuid }) => [uuid, siteUuid]));

      expect(siteUuidByMedia.get(siteMedia.uuid)).toBe(site.uuid);
      expect(siteUuidByMedia.get(siteReportMedia.uuid)).toBe(otherSite.uuid);
      expect(siteUuidByMedia.get(projectMedia.uuid)).toBeNull();
      expect(siteUuidByMedia.get(projectReportMedia.uuid)).toBeNull();
      expect(siteUuidByMedia.get(nurseryMedia.uuid)).toBeNull();
    });

    it("keeps siteUuid null for other owners that share an id with a site report", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const { id: lastSiteReportId } = await SiteReportFactory.create({ siteId: site.id });
      const { id: lastNurseryId } = await NurseryFactory.create({ projectId: project.id });
      const sharedId = Math.max(lastSiteReportId, lastNurseryId) + 1;
      const siteReport = await SiteReportFactory.create({ id: sharedId, siteId: site.id });
      const nursery = await NurseryFactory.create({ id: sharedId, projectId: project.id });
      const siteReportMedia = await MediaFactory.siteReport(siteReport).create({ lat: 1, lng: 1 });
      const nurseryMedia = await MediaFactory.nursery(nursery).create({ lat: 1, lng: 1 });

      processor = service.createAssociationProcessor("projects", project.uuid, "media") as MediaProcessor;
      const siteUuidByMedia = new Map((await processor.getMapIndex()).map(({ uuid, siteUuid }) => [uuid, siteUuid]));

      expect(siteUuidByMedia.get(siteReportMedia.uuid)).toBe(site.uuid);
      expect(siteUuidByMedia.get(nurseryMedia.uuid)).toBeNull();
    });

    it("sets the site's uuid on every media of a site scope", async () => {
      const site = await SiteFactory.create();
      const siteReport = await SiteReportFactory.create({ siteId: site.id });
      await MediaFactory.site(site).create({ lat: 1, lng: 1 });
      await MediaFactory.siteReport(siteReport).create({ lat: 1, lng: 1 });

      processor = service.createAssociationProcessor("sites", site.uuid, "media") as MediaProcessor;
      const entries = await processor.getMapIndex();

      expect(entries).toHaveLength(2);
      expect(entries.every(({ siteUuid }) => siteUuid === site.uuid)).toBe(true);
    });

    it("sets thumbUrl from the entities service thumbnail url", async () => {
      const site = await SiteFactory.create();
      const media = await MediaFactory.site(site).create({ lat: 1, lng: 1 });
      jest.spyOn(service, "thumbnailUrl").mockImplementation(({ id }) => `thumb-${id}`);

      processor = service.createAssociationProcessor("sites", site.uuid, "media") as MediaProcessor;
      const [entry] = await processor.getMapIndex();

      expect(entry.thumbUrl).toBe(`thumb-${media.id}`);
    });
  });

  describe("it filters", () => {
    it("should filter by isGeotagged", async () => {
      const project = await ProjectFactory.create();
      const media = await MediaFactory.project(project).create({ lat: 1, lng: 1 });
      await MediaFactory.project(project).create();

      const query: MediaQueryDto = { isGeotagged: true };

      processor = service.createAssociationProcessor("projects", project.uuid, "media", query) as MediaProcessor;

      await expectMediasEntries([media], "projects", project.uuid, query);
    });

    it("should filter by isGeotagged false", async () => {
      const project = await ProjectFactory.create();
      await MediaFactory.project(project).create({ lat: 1, lng: 1 });
      const media = await MediaFactory.project(project).create();

      const query: MediaQueryDto = { isGeotagged: false };

      processor = service.createAssociationProcessor("projects", project.uuid, "media", query) as MediaProcessor;

      await expectMediasEntries([media], "projects", project.uuid, query);
    });

    it("should filter by isPublic", async () => {
      const project = await ProjectFactory.create();
      const media = await MediaFactory.project(project).create({ isPublic: true });
      await MediaFactory.project(project).create({ isPublic: false });

      const query: MediaQueryDto = { isPublic: true };

      processor = service.createAssociationProcessor("projects", project.uuid, "media", query) as MediaProcessor;

      await expectMediasEntries([media], "projects", project.uuid, query);
    });

    it("should filter by fileType", async () => {
      const project = await ProjectFactory.create();
      const media = await MediaFactory.project(project).create({ fileType: "documents" });
      await MediaFactory.project(project).create();

      const query: MediaQueryDto = { fileType: media.fileType ?? undefined };

      processor = service.createAssociationProcessor("projects", project.uuid, "media", query) as MediaProcessor;

      await expectMediasEntries([media], "projects", project.uuid, query);
    });

    it("should list only project-report-attached documents when fileType is documents (no site/nursery rollup)", async () => {
      const project = await ProjectFactory.create();
      const projectReport = await ProjectReportFactory.create({ projectId: project.id });
      const site = await SiteFactory.create({ projectId: project.id });
      const siteReport = await SiteReportFactory.create({ siteId: site.id, dueAt: projectReport.dueAt });
      const nursery = await NurseryFactory.create({ projectId: project.id });
      await NurseryReportFactory.create({ nurseryId: nursery.id, dueAt: projectReport.dueAt });

      const projectReportDoc = await MediaFactory.projectReport(projectReport).create({
        fileType: "documents"
      });
      await MediaFactory.siteReport(siteReport).create({
        fileName: "duplicate-name.pdf",
        fileType: "documents"
      });

      const query: MediaQueryDto = { fileType: "documents" };

      processor = service.createAssociationProcessor(
        "projectReports",
        projectReport.uuid,
        "media",
        query
      ) as MediaProcessor;

      await expectMediasEntries([projectReportDoc], "projectReports", projectReport.uuid, query);
    });

    it("should filter by modelType (e.g. Project Gallery: modelType=sites returns only site media)", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      await MediaFactory.project(project).create();
      const siteMedia = await MediaFactory.site(site).create();

      const query: MediaQueryDto = { modelType: "sites" };

      processor = service.createAssociationProcessor("projects", project.uuid, "media", query) as MediaProcessor;

      const document = buildJsonApi(MediaDto, { forceDataArray: true });
      await processor.addDtos(document);
      const result = document.serialize();
      const data = result.data as Resource[];

      expect(data).toHaveLength(1);
      expect(data[0].id).toBe(siteMedia.uuid);
      expect((data[0].attributes as unknown as MediaDto).entityType).toBe("sites");
      expect((data[0].attributes as unknown as MediaDto).entityUuid).toBe(site.uuid);
    });

    it('should include projectReports and siteReports when modelType="projectReports" in project gallery', async () => {
      const project = await ProjectFactory.create();
      const projectReport = await ProjectReportFactory.create({ projectId: project.id });
      const site = await SiteFactory.create({ projectId: project.id });
      const siteReport = await SiteReportFactory.create({ siteId: site.id, dueAt: projectReport.dueAt });

      const projectReportMedia = await MediaFactory.projectReport(projectReport).create();
      const siteReportMedia = await MediaFactory.siteReport(siteReport).create();

      const query: MediaQueryDto = { modelType: "projectReports" };

      processor = service.createAssociationProcessor("projects", project.uuid, "media", query) as MediaProcessor;

      const document = buildJsonApi(MediaDto, { forceDataArray: true });
      await processor.addDtos(document);
      const result = document.serialize();
      const data = result.data as Resource[];

      const ids = data.map(d => d.id);
      expect(ids).toContain(projectReportMedia.uuid);
      expect(ids).toContain(siteReportMedia.uuid);
    });
  });

  describe("it sorts", () => {
    it("should sort by ascending", async () => {
      const project = await ProjectFactory.create();
      const media = await MediaFactory.project(project).create({ createdAt: new Date("2025-01-01") });
      const media2 = await MediaFactory.project(project).create({ createdAt: new Date("2025-01-02") });

      const query: MediaQueryDto = { direction: "ASC" };

      processor = service.createAssociationProcessor("projects", project.uuid, "media", query) as MediaProcessor;

      await expectMediasEntries([media, media2], "projects", project.uuid, query);
    });

    it("should sort by descending", async () => {
      const project = await ProjectFactory.create();
      const media = await MediaFactory.project(project).create({ createdAt: new Date("2025-01-01") });
      const media2 = await MediaFactory.project(project).create({ createdAt: new Date("2025-01-02") });

      const query: MediaQueryDto = { direction: "DESC" };

      processor = service.createAssociationProcessor("projects", project.uuid, "media", query) as MediaProcessor;

      await expectMediasEntries([media2, media], "projects", project.uuid, query);
    });
  });

  describe("it searches", () => {
    it("should search by fileName", async () => {
      const project = await ProjectFactory.create();

      const search = "test";
      const media = await MediaFactory.project(project).create({ fileName: search });
      await MediaFactory.project(project).create();

      const query: MediaQueryDto = { search };

      processor = service.createAssociationProcessor("projects", project.uuid, "media", query) as MediaProcessor;

      await expectMediasEntries([media], "projects", project.uuid, query);
    });
  });
});
