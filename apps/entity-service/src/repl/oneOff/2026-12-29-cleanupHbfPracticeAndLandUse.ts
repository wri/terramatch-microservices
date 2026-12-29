import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { batchFindAll } from "@terramatch-microservices/common/util/batch-find-all";
import { FormQuestion, Project, Site, UpdateRequest } from "@terramatch-microservices/database/entities";
import { HBF } from "@terramatch-microservices/database/constants/framework";
import { APPROVED } from "@terramatch-microservices/database/constants/status";
import { difference, Dictionary, intersection, isEmpty, isEqual, union, uniq } from "lodash";
import { Op } from "sequelize";

type Options = {
  /** Default true. When true, only report what would be changed. */
  dryRun?: boolean;
};

type Profile = {
  restorationStrategy: string[] | null;
  landUseTypes: string[] | null;
};

type Target = {
  name: string;
  laravelType: string;
  strategyLinkedField: string;
  landUseLinkedField: string;
  clean: (profile: Profile) => Profile;
};

const LAND_USES_SAVED_AS_PRACTICE = ["agroforest", "mangrove", "natural-forest", "woodlot-or-plantation"];
const INVALID_PROJECT_PRACTICES = [
  "non-tree-based-intervention",
  "Regenerative agri practice",
  "seasonal cultivation of Medicinal plants and Trees"
];
const INVALID_PROJECT_LAND_USES = [
  "Cultivation of medicinal plants in forests and degraded land",
  "farmsagricultural-land"
];
const INVALID_SITE_PRACTICES = ["no-trees"];
const INVALID_SITE_LAND_USES = ["farmsagricultural-land"];

const cleanProject = ({ restorationStrategy, landUseTypes }: Profile): Profile => {
  const misplacedLandUses = intersection(restorationStrategy, LAND_USES_SAVED_AS_PRACTICE);
  const allLandUses = isEmpty(misplacedLandUses) ? landUseTypes : union(landUseTypes, misplacedLandUses);
  return {
    restorationStrategy:
      restorationStrategy == null
        ? null
        : difference(restorationStrategy, [...LAND_USES_SAVED_AS_PRACTICE, ...INVALID_PROJECT_PRACTICES]),
    landUseTypes: allLandUses == null ? null : difference(allLandUses, INVALID_PROJECT_LAND_USES)
  };
};

const cleanSite = ({ restorationStrategy, landUseTypes }: Profile): Profile => ({
  restorationStrategy:
    restorationStrategy == null
      ? null
      : uniq(
          difference(restorationStrategy, INVALID_SITE_PRACTICES).map(practice =>
            practice === "sapling-planting" ? "tree-planting" : practice
          )
        ),
  landUseTypes: landUseTypes == null ? null : difference(landUseTypes, INVALID_SITE_LAND_USES)
});

const PROJECTS: Target = {
  name: "Project",
  laravelType: Project.LARAVEL_TYPE,
  strategyLinkedField: "pro-restoration_strategy",
  landUseLinkedField: "pro-land-use-types",
  clean: cleanProject
};

const SITES: Target = {
  name: "Site",
  laravelType: Site.LARAVEL_TYPE,
  strategyLinkedField: "site-restoration-strategy",
  landUseLinkedField: "site-land-use-types",
  clean: cleanSite
};

/**
 * Removes the invalid practice (restorationStrategy) and land use (landUseTypes) values from HBF
 * projects and sites, and from their update requests that are not approved yet, so that approving one
 * doesn't bring the old values back. Land uses that were saved as a project practice are moved to the
 * project's land uses. Safe to run more than once.
 *
 * Usage:
 *   await oneOff.cleanupHbfPracticeAndLandUse()
 *   await oneOff.cleanupHbfPracticeAndLandUse({ dryRun: false })
 */
export const cleanupHbfPracticeAndLandUse = withoutSqlLogs(async ({ dryRun = true }: Options = {}) => {
  console.log(`\ncleanupHbfPracticeAndLandUse ${dryRun ? "[DRY RUN]" : "[EXECUTE]"}`);

  const findOptions = {
    where: { frameworkKey: HBF },
    attributes: ["id", "uuid", "name", "restorationStrategy", "landUseTypes"]
  };
  const projects = await cleanEntities(PROJECTS, await Project.findAll(findOptions), dryRun);
  const sites = await cleanEntities(SITES, await Site.findAll(findOptions), dryRun);

  const counts = {
    projects: projects.updated,
    projectUpdateRequests: await cleanUpdateRequests(PROJECTS, projects.ids, dryRun),
    sites: sites.updated,
    siteUpdateRequests: await cleanUpdateRequests(SITES, sites.ids, dryRun)
  };

  const leftEmpty = [...projects.leftEmpty, ...sites.leftEmpty];
  if (leftEmpty.length > 0) console.log(`\nLeft with an empty field:\n  ${leftEmpty.join("\n  ")}`);
  console.log(`\n${dryRun ? "Would update" : "Updated"}: ${JSON.stringify(counts)}`);
});

const describeChange = (before: Profile, after: Profile) =>
  (["restorationStrategy", "landUseTypes"] as const)
    .filter(key => !isEqual(before[key], after[key]))
    .map(key => `\n    ${key}: ${JSON.stringify(before[key])} -> ${JSON.stringify(after[key])}`)
    .join("");

const cleanEntities = async ({ name, clean }: Target, entities: (Project | Site)[], dryRun: boolean) => {
  const leftEmpty: string[] = [];
  let updated = 0;

  for (const entity of entities) {
    const before: Profile = {
      restorationStrategy: entity.restorationStrategy,
      landUseTypes: entity.landUseTypes
    };
    const after = clean(before);
    if (isEqual(before, after)) continue;

    const label = `${name} ${entity.id} ${entity.uuid} (${entity.name})`;
    console.log(`  ${label}${describeChange(before, after)}`);
    for (const key of ["restorationStrategy", "landUseTypes"] as const) {
      if (!isEmpty(before[key]) && isEmpty(after[key])) leftEmpty.push(`${label}: ${key}`);
    }

    if (!dryRun) {
      entity.restorationStrategy = after.restorationStrategy;
      entity.landUseTypes = after.landUseTypes;
      await entity.save();
    }
    updated++;
  }

  return { ids: entities.map(({ id }) => id), leftEmpty, updated };
};

const cleanUpdateRequests = async (
  { name, laravelType, strategyLinkedField, landUseLinkedField, clean }: Target,
  entityIds: number[],
  dryRun: boolean
) => {
  // Update request content is keyed by form question name.
  const questions = await FormQuestion.findAll({
    where: { linkedFieldKey: [strategyLinkedField, landUseLinkedField] },
    attributes: ["uuid", "name", "linkedFieldKey"]
  });
  const findQuestionName = (content: Dictionary<unknown>, linkedField: string) =>
    questions.find(({ linkedFieldKey, formName }) => linkedFieldKey === linkedField && formName in content)?.formName;

  const builder = new PaginatedQueryBuilder(UpdateRequest, 100)
    .attributes(["id", "uuid", "updateRequestableId", "content"])
    .where({
      status: { [Op.ne]: APPROVED },
      updateRequestableType: laravelType,
      updateRequestableId: entityIds
    });

  let updated = 0;
  for await (const page of batchFindAll(builder)) {
    for (const updateRequest of page) {
      const content = updateRequest.content ?? {};
      const strategyName = findQuestionName(content, strategyLinkedField);
      const landUseName = findQuestionName(content, landUseLinkedField);
      const before: Profile = {
        restorationStrategy: strategyName == null ? null : (content[strategyName] as string[] | null),
        landUseTypes: landUseName == null ? null : (content[landUseName] as string[] | null)
      };
      const after = clean(before);
      if (isEqual(before, after)) continue;

      const label = `${name} ${updateRequest.updateRequestableId} update request ${updateRequest.uuid}`;
      console.log(`  ${label}${describeChange(before, after)}`);

      if (!dryRun) {
        const answers: Dictionary<unknown> = {};
        if (strategyName != null) answers[strategyName] = after.restorationStrategy;
        if (landUseName != null) answers[landUseName] = after.landUseTypes;
        await updateRequest.update({ content: { ...content, ...answers } });
      }
      updated++;
    }
  }

  return updated;
};
