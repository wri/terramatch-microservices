import { AnrPlotGeometry, ProjectUser, Site, SitePolygon } from "@terramatch-microservices/database/entities";
import { UserPermissionsPolicy } from "./user-permissions.policy";
import { Op } from "sequelize";

export class AnrPlotGeometryPolicy extends UserPermissionsPolicy {
  async addRules() {
    if (this.permissions.includes("polygons-manage")) {
      this.builder.can(["read", "create", "update", "delete"], AnrPlotGeometry);
    }

    if (this.permissions.includes("view-dashboard") || this.permissions.includes("projects-read")) {
      this.builder.can("read", AnrPlotGeometry);
    }

    if (this.frameworks.length > 0) {
      const sites = await Site.findAll({
        where: { frameworkKey: { [Op.in]: this.frameworks } },
        attributes: ["uuid"]
      });
      const siteUuids = sites.map(site => site.uuid);

      if (siteUuids.length > 0) {
        const sitePolygons = await SitePolygon.findAll({
          where: { siteUuid: { [Op.in]: siteUuids } },
          attributes: ["id"]
        });
        const sitePolygonIds = sitePolygons.map(sitePolygon => sitePolygon.id);
        if (sitePolygonIds.length > 0) {
          this.builder.can("manage", AnrPlotGeometry, {
            sitePolygonId: { $in: sitePolygonIds }
          });
        }
      }
    }

    const projectIds = this.permissions.includes("manage-own")
      ? ProjectUser.userProjectsSubquery(this.userId)
      : this.permissions.includes("projects-manage")
        ? ProjectUser.projectsManageSubquery(this.userId)
        : null;
    if (projectIds != null) {
      const sites = await Site.findAll({
        where: { projectId: { [Op.in]: projectIds } },
        attributes: ["uuid"]
      });
      const siteUuids = sites.map(site => site.uuid);
      if (siteUuids.length > 0) {
        const sitePolygons = await SitePolygon.findAll({
          where: { siteUuid: { [Op.in]: siteUuids } },
          attributes: ["id"]
        });
        const sitePolygonIds = sitePolygons.map(sitePolygon => sitePolygon.id);
        if (sitePolygonIds.length > 0) {
          this.builder.can("read", AnrPlotGeometry, { sitePolygonId: { $in: sitePolygonIds } });
        }
      }
    }
  }
}
