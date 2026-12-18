import { SitePolygon } from "./site-polygon.entity";
import { ProjectFactory, SitePolygonFactory } from "../factories";
import { DatabaseModule } from "../database.module";

const DIRTY_NAME = " North\u00A0 Field\u200B\t2 ";
const CLEAN_NAME = "North Field 2";

const storedName = async (id: number) => (await SitePolygon.findByPk(id, { attributes: ["polyName"] }))?.polyName;

describe("SitePolygon", () => {
  describe("polyName", () => {
    it("is sanitized on create", async () => {
      const { id } = await SitePolygonFactory.create({ polyName: DIRTY_NAME });
      expect(await storedName(id)).toBe(CLEAN_NAME);
    });

    it("is sanitized on bulkCreate", async () => {
      const { siteUuid, polygonUuid } = await SitePolygonFactory.create();
      const uuid = crypto.randomUUID();
      const [{ id }] = await SitePolygon.bulkCreate([
        { uuid, primaryUuid: uuid, siteUuid, polygonUuid, polyName: DIRTY_NAME }
      ] as SitePolygon[]);
      expect(await storedName(id)).toBe(CLEAN_NAME);
    });

    it("is sanitized on a static update", async () => {
      const { id } = await SitePolygonFactory.create();
      await SitePolygon.update({ polyName: DIRTY_NAME }, { where: { id } });
      expect(await storedName(id)).toBe(CLEAN_NAME);
    });

    it("stores a blank name as null", async () => {
      const sitePolygon = await SitePolygonFactory.create();
      sitePolygon.polyName = " \u00A0 ";
      await sitePolygon.save();
      expect(await storedName(sitePolygon.id)).toBeNull();
    });
  });

  describe("status update event", () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("is emitted with the previous status", async () => {
      const emit = jest.spyOn(DatabaseModule, "emitStatusUpdated").mockResolvedValue();

      const sitePolygon = await SitePolygonFactory.create({ status: "draft" });
      expect(emit).toHaveBeenLastCalledWith(sitePolygon, null);
      await sitePolygon.update({ status: "pending-approval" });
      expect(emit).toHaveBeenLastCalledWith(sitePolygon, "draft");

      const project = await ProjectFactory.create({ status: "draft" });
      expect(emit).toHaveBeenLastCalledWith(project, null);
      await project.update({ status: "pending-approval" });
      expect(emit).toHaveBeenLastCalledWith(project, "draft");
    });
  });
});
