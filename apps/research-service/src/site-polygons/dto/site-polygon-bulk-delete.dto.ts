import { DeleteDataDto } from "@terramatch-microservices/common/util/json-api-update-dto";
import { SitePolygonListOrSelectionBodyDto } from "./site-polygon-filter-attributes.dto";

export class SitePolygonBulkDeleteBodyDto extends SitePolygonListOrSelectionBodyDto(
  class SitePolygonDeleteData extends DeleteDataDto({ type: "sitePolygons", id: "uuid" }) {},
  { description: "Site polygon resource identifiers to delete." }
) {}
