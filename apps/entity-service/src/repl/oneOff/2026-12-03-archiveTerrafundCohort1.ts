import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { Nursery, Project, Site } from "@terramatch-microservices/database/entities";
import { Op } from "sequelize";

const COHORT = "terrafund-cohort-1";

/**
 * TerraFund Cohort 1 has completed its final reporting cycle. Archives every project in the cohort,
 * along with all of their sites and nurseries, so that the scheduled report generation job no longer
 * creates project, site, nursery or financial reports for them.
 *
 * Run in entity-service REPL:
 *   await oneOff.archiveTerrafundCohort1()
 *   await oneOff.archiveTerrafundCohort1({ dryRun: false })
 *
 * Safe to re-run.
 */
export const archiveTerrafundCohort1 = withoutSqlLogs(async (options?: { dryRun?: boolean }) => {
  const dryRun = options?.dryRun !== false;
  const projectWhere = { cohort: COHORT, isArchived: false };
  const childWhere = { projectId: { [Op.in]: Project.forCohort([COHORT]) }, isArchived: false };

  const summary = dryRun
    ? {
        projects: await Project.count({ where: projectWhere }),
        sites: await Site.count({ where: childWhere }),
        nurseries: await Nursery.count({ where: childWhere })
      }
    : {
        sites: (await Site.update({ isArchived: true }, { where: childWhere }))[0],
        nurseries: (await Nursery.update({ isArchived: true }, { where: childWhere }))[0],
        projects: (await Project.update({ isArchived: true }, { where: projectWhere }))[0]
      };

  console.log(JSON.stringify({ dryRun, ...summary }, null, 2));
  return { dryRun, ...summary };
});
