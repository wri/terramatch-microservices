import { SitePolygon } from "@terramatch-microservices/database/entities";
import { AttributeChangesDto } from "../dto/create-site-polygon-request.dto";
import { sanitizePolygonName } from "@terramatch-microservices/database/util/polygon-name";

export function convertPropertiesToAttributeChanges(properties: Partial<SitePolygon>): AttributeChangesDto {
  const attributeChanges: AttributeChangesDto = {};

  if (properties.polyName != null) {
    attributeChanges.polyName = properties.polyName;
  }

  if (properties.plantStart != null) {
    attributeChanges.plantStart =
      properties.plantStart instanceof Date ? properties.plantStart.toISOString() : String(properties.plantStart);
  }

  if (properties.practice != null && properties.practice.length > 0) {
    attributeChanges.practice = properties.practice;
  }

  if (properties.targetSys != null) {
    attributeChanges.targetSys = properties.targetSys;
  }

  if (properties.distr != null && properties.distr.length > 0) {
    attributeChanges.distr = properties.distr;
  }

  if (properties.submissionCycle != null) {
    attributeChanges.submissionCycle = properties.submissionCycle;
  }

  if (properties.numTrees != null) {
    attributeChanges.numTrees = properties.numTrees;
  }

  return attributeChanges;
}

export function versionPolyName(uploadedName: string | undefined, baseName: string | null): string {
  const name = sanitizePolygonName(uploadedName ?? null);
  const base = sanitizePolygonName(baseName);
  if (name != null && name !== base) return name;

  return base == null ? "(new)" : `${base} (new)`;
}
