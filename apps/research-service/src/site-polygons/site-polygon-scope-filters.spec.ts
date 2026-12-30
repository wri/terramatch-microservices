import { BadRequestException } from "@nestjs/common";
import { ProjectFactory, SiteFactory, SitePolygonFactory } from "@terramatch-microservices/database/factories";
import { SitePolygon } from "@terramatch-microservices/database/entities";
import { findSitePolygonSelection } from "./site-polygon-scope-filters";

describe("findSitePolygonSelection", () => {
  afterEach(async () => {
    await SitePolygon.truncate();
  });

  const createProjectSites = async () => {
    const project = await ProjectFactory.create();
    const site = await SiteFactory.create({ projectId: project.id });
    const otherSite = await SiteFactory.create({ projectId: project.id });
    const otherProjectSite = await SiteFactory.create({ projectId: (await ProjectFactory.create()).id });
    return { project, site, otherSite, otherProjectSite };
  };

  it("returns every active polygon in the project that matches the filters", async () => {
    const { project, site, otherSite, otherProjectSite } = await createProjectSites();
    const approved = await SitePolygonFactory.create({ siteUuid: site.uuid, status: "approved" });
    const otherSiteApproved = await SitePolygonFactory.create({ siteUuid: otherSite.uuid, status: "approved" });
    await SitePolygonFactory.create({ siteUuid: site.uuid, status: "draft" });
    await SitePolygonFactory.create({ siteUuid: site.uuid, status: "approved", isActive: false });
    await SitePolygonFactory.create({ siteUuid: otherProjectSite.uuid, status: "approved" });

    const result = await findSitePolygonSelection({ projectUuids: [project.uuid], polygonStatus: ["approved"] }, [
      "uuid"
    ]);

    expect(result.map(({ uuid }) => uuid).sort()).toEqual([approved.uuid, otherSiteApproved.uuid].sort());
  });

  it("limits the selection to the given sites", async () => {
    const { site, otherSite } = await createProjectSites();
    const inSite = await SitePolygonFactory.create({ siteUuid: site.uuid });
    await SitePolygonFactory.create({ siteUuid: otherSite.uuid });

    const result = await findSitePolygonSelection({ siteUuids: [site.uuid] }, ["uuid"]);

    expect(result.map(({ uuid }) => uuid)).toEqual([inSite.uuid]);
  });

  it("leaves out the excluded polygons", async () => {
    const { site } = await createProjectSites();
    const kept = await SitePolygonFactory.create({ siteUuid: site.uuid });
    const excluded = await SitePolygonFactory.create({ siteUuid: site.uuid });

    const result = await findSitePolygonSelection({ siteUuids: [site.uuid], excludeUuids: [excluded.uuid] }, ["uuid"]);

    expect(result.map(({ uuid }) => uuid)).toEqual([kept.uuid]);
  });

  it("leaves out an excluded polygon that was edited after it was excluded", async () => {
    const { site } = await createProjectSites();
    const kept = await SitePolygonFactory.create({ siteUuid: site.uuid });
    const excluded = await SitePolygonFactory.create({ siteUuid: site.uuid, isActive: false });
    await SitePolygonFactory.create({ siteUuid: site.uuid, primaryUuid: excluded.primaryUuid });

    const result = await findSitePolygonSelection({ siteUuids: [site.uuid], excludeUuids: [excluded.uuid] }, ["uuid"]);

    expect(result.map(({ uuid }) => uuid)).toEqual([kept.uuid]);
  });

  it("loads only the requested attributes", async () => {
    const { site } = await createProjectSites();
    await SitePolygonFactory.create({ siteUuid: site.uuid });

    const [result] = await findSitePolygonSelection({ siteUuids: [site.uuid] }, ["uuid", "status"]);

    expect(Object.keys(result.get({ plain: true })).sort()).toEqual(["status", "uuid"]);
  });

  it("requires exactly one of projectUuids or siteUuids", async () => {
    const { project, site } = await createProjectSites();

    await expect(findSitePolygonSelection({}, ["uuid"])).rejects.toThrow(BadRequestException);
    await expect(
      findSitePolygonSelection({ projectUuids: [project.uuid], siteUuids: [site.uuid] }, ["uuid"])
    ).rejects.toThrow(BadRequestException);
  });
});
