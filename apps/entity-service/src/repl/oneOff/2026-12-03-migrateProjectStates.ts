import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { batchFindAll } from "@terramatch-microservices/common/util/batch-find-all";
import { Form, FormQuestion, Project, UpdateRequest } from "@terramatch-microservices/database/entities";
import { APPROVED } from "@terramatch-microservices/database/constants/status";
import { FrameworkKey } from "@terramatch-microservices/database/constants";
import { Op } from "sequelize";
import { Dictionary, isEmpty, isEqual } from "lodash";
import ProgressBar from "progress";

type Options = {
  /** Default true. When true, only report what would be migrated. */
  dryRun?: boolean;
};

type QuestionUuids = { states: string; level1Project: string };

/**
 * Copies v2_projects.states into v2_projects.level_1_project, and copies the States answer into the
 * level 1 question in non-approved project change requests. The states data already follows GADM
 * conventions, and level_0_project has already been populated (see migrateProjectCountry).
 * Records that already have a different level 1 value are skipped and reported.
 *
 * The change request step requires the framework's project form to contain both the "pro-states"
 * and "pro-level-1-project" questions, so it must run after product adds the level 1 question and
 * before the States question is removed. Change requests for frameworks missing either question
 * are skipped and reported.
 *
 * Usage:
 *   await oneOff.migrateProjectStates({ dryRun: true })
 *   await oneOff.migrateProjectStates({ dryRun: false })
 */
export const migrateProjectStates = withoutSqlLogs(async (opts: Options = {}) => {
  const dryRun = opts.dryRun ?? true;
  const warnings: string[] = [];

  const projects = await migrateProjects(dryRun, warnings);
  const updateRequests = await migrateUpdateRequests(dryRun, warnings);

  if (warnings.length > 0) {
    console.log("Warnings:");
    console.log(warnings.join("\n"));
  }

  console.log(`migrateProjectStates ${dryRun ? "[DRY RUN]" : "[EXECUTE]"}`);
  console.log(`  projects: migrated=${projects.migrated} of ${projects.total}`);
  console.log(`  updateRequests: migrated=${updateRequests.migrated} of ${updateRequests.total}`);
});

const migrateProjects = async (dryRun: boolean, warnings: string[]) => {
  const builder = new PaginatedQueryBuilder(Project, 100)
    .attributes(["id", "states", "level0Project", "level1Project"])
    .where({ states: { [Op.not]: null } });
  const total = await builder.paginationTotal();
  const bar = new ProgressBar(`Processing ${total} Projects [:bar] :percent :etas`, { width: 40, total });

  let migrated = 0;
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

  return { total, migrated };
};

const findQuestionUuids = async (frameworkKey: FrameworkKey): Promise<QuestionUuids | null> => {
  const form = await Form.findOne({
    where: { frameworkKey, model: Project.LARAVEL_TYPE },
    attributes: ["uuid"]
  });
  if (form == null) return null;

  const questions = await FormQuestion.forForm(form.uuid).findAll({
    where: { linkedFieldKey: ["pro-states", "pro-level-1-project"] },
    attributes: ["uuid", "linkedFieldKey"]
  });
  const states = questions.find(({ linkedFieldKey }) => linkedFieldKey === "pro-states");
  const level1Project = questions.find(({ linkedFieldKey }) => linkedFieldKey === "pro-level-1-project");
  if (states == null || level1Project == null) return null;

  return { states: states.uuid, level1Project: level1Project.uuid };
};

const migrateUpdateRequests = async (dryRun: boolean, warnings: string[]) => {
  const questionUuids: Dictionary<QuestionUuids | null> = {};
  const builder = new PaginatedQueryBuilder(UpdateRequest, 100)
    .attributes(["id", "frameworkKey", "content"])
    .where({ status: { [Op.ne]: APPROVED }, updateRequestableType: Project.LARAVEL_TYPE });
  const total = await builder.paginationTotal();
  const bar = new ProgressBar(`Processing ${total} project update requests [:bar] :percent :etas`, {
    width: 40,
    total
  });

  let migrated = 0;
  for await (const page of batchFindAll(builder)) {
    for (const updateRequest of page) {
      const { frameworkKey, content } = updateRequest;
      if (frameworkKey == null || content == null) {
        bar.tick();
        continue;
      }

      if (!(frameworkKey in questionUuids)) {
        questionUuids[frameworkKey] = await findQuestionUuids(frameworkKey);
      }
      const uuids = questionUuids[frameworkKey];
      if (uuids == null) {
        if (!isEmpty(content)) {
          warnings.push(
            `UpdateRequest ${updateRequest.id} skipped: ${frameworkKey} form lacks states or level 1 question`
          );
        }
        bar.tick();
        continue;
      }

      const states = content[uuids.states];
      const level1Project = content[uuids.level1Project];
      if (isEmpty(states) || isEqual(states, level1Project)) {
        bar.tick();
        continue;
      }

      if (!isEmpty(level1Project)) {
        warnings.push(`UpdateRequest ${updateRequest.id} has level1Project ${level1Project} but states ${states}`);
      } else {
        if (!dryRun) await updateRequest.update({ content: { ...content, [uuids.level1Project]: states } });
        migrated++;
      }
      bar.tick();
    }
  }

  return { total, migrated };
};
