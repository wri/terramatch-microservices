import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { batchFindAll } from "@terramatch-microservices/common/util/batch-find-all";
import { Project } from "@terramatch-microservices/database/entities";
import { Op } from "sequelize";
import { isEmpty, isEqual } from "lodash";
import ProgressBar from "progress";

type Options = {
  /** Default true. When true, only report what would be migrated. */
  dryRun?: boolean;
};

/**
 * Copies v2_projects.states into v2_projects.level_1_project. The states data already follows
 * GADM conventions, and level_0_project has already been populated (see migrateProjectCountry).
 * Projects that already have a different level_1_project value are skipped and reported.
 *
 * Usage:
 *   await oneOff.migrateProjectStates({ dryRun: true })
 *   await oneOff.migrateProjectStates({ dryRun: false })
 */
export const migrateProjectStates = withoutSqlLogs(async (opts: Options = {}) => {
  const dryRun = opts.dryRun ?? true;
  const builder = new PaginatedQueryBuilder(Project, 100)
    .attributes(["id", "states", "level0Project", "level1Project"])
    .where({ states: { [Op.not]: null } });
  const total = await builder.paginationTotal();
  const bar = new ProgressBar(`Processing ${total} Projects [:bar] :percent :etas`, { width: 40, total });

  let migrated = 0;
  const warnings: string[] = [];
  for await (const page of batchFindAll(builder)) {
    for (const project of page) {
      const states = project.states as string[];
      const alreadyMigrated = isEmpty(states) || isEqual(project.level1Project, states);
      if (alreadyMigrated) {
        bar.tick();
        continue;
      }

      if (!isEmpty(project.level1Project)) {
        warnings.push(`Project ${project.id} has level1Project ${project.level1Project} but states ${states}`);
      } else {
        const countries = project.level0Project ?? [];
        const outsideCountries = states.filter(state => !countries.includes(state.split(".")[0]));
        if (outsideCountries.length > 0) {
          warnings.push(`Project ${project.id} has states ${outsideCountries} outside level0Project ${countries}`);
        }
        if (!dryRun) await project.update({ level1Project: states });
        migrated++;
      }
      bar.tick();
    }
  }

  if (warnings.length > 0) {
    console.log("Warnings:");
    console.log(warnings.join("\n"));
  }

  console.log(`migrateProjectStates ${dryRun ? "[DRY RUN]" : "[EXECUTE]"}: migrated=${migrated} of ${total}`);
});
