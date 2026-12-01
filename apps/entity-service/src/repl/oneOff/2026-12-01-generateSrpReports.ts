import { withoutSqlLogs } from "@terramatch-microservices/common/util/repl/without-sql-logs";
import { TMLogger } from "@terramatch-microservices/common/util/tm-logger";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { batchFindAll } from "@terramatch-microservices/common/util/batch-find-all";
import { Action, Project, SrpReport, Task } from "@terramatch-microservices/database/entities";
import { PPC } from "@terramatch-microservices/database/constants/framework";
import { DUE, PENDING } from "@terramatch-microservices/database/constants/status";
import { DateTime } from "luxon";
import { Op } from "sequelize";

const logger = new TMLogger("generateSrpReports");

const REPORT_YEAR = 2026;
const DUE_AT = DateTime.utc(2027, 1, 7).toJSDate();
const PAGE_SIZE = 100;

type GenerateSrpReportsOptions = {
  /** Default true. When true, only report what would be created. */
  dryRun?: boolean;
};

type GenerateSrpReportsSummary = {
  dryRun: boolean;
  projects: number;
  alreadyExisting: number;
  created: number;
  withoutTask: number[];
};

/**
 * Generates the annual SRP report covering calendar year 2026 (due 2027-01-07) for every
 * non-draft, non-archived PPC project that does not already have one.
 *
 * The SRP report is attached to the project's existing task due on 2027-01-07. Projects without
 * that task are skipped and listed in the summary. The SRP report and its notification action
 * mirror what ReportGenerationService.createTask creates for January PPC tasks.
 *
 * Usage:
 *   await oneOff.generateSrpReports({ dryRun: true })
 *   await oneOff.generateSrpReports({ dryRun: false })
 */
export const generateSrpReports = withoutSqlLogs(async ({ dryRun = true }: GenerateSrpReportsOptions = {}) => {
  const summary: GenerateSrpReportsSummary = { dryRun, projects: 0, alreadyExisting: 0, created: 0, withoutTask: [] };

  const builder = new PaginatedQueryBuilder(Project, PAGE_SIZE)
    .attributes(["id", "organisationId"])
    .where({ frameworkKey: PPC, status: { [Op.ne]: "draft" }, isArchived: false });
  for await (const projects of batchFindAll(builder)) {
    summary.projects += projects.length;
    const projectIds = projects.map(({ id }) => id);

    const existingProjectIds = new Set(
      (
        await SrpReport.findAll({
          where: { projectId: projectIds, [Op.or]: [{ year: REPORT_YEAR }, { dueAt: DUE_AT }] },
          attributes: ["projectId"]
        })
      ).map(({ projectId }) => projectId)
    );
    summary.alreadyExisting += existingProjectIds.size;

    const toCreate = projects.filter(({ id }) => !existingProjectIds.has(id));
    if (toCreate.length === 0) continue;

    const taskIds = new Map(
      (
        await Task.findAll({
          where: { projectId: toCreate.map(({ id }) => id), dueAt: DUE_AT },
          attributes: ["id", "projectId"]
        })
      ).map(({ id, projectId }) => [projectId, id])
    );

    for (const project of toCreate) {
      const taskId = taskIds.get(project.id);
      if (taskId == null) {
        summary.withoutTask.push(project.id);
        continue;
      }

      summary.created++;
      if (dryRun) continue;

      const srpReport = await SrpReport.create({
        taskId,
        frameworkKey: PPC,
        projectId: project.id,
        title: "",
        status: DUE,
        dueAt: DUE_AT,
        year: REPORT_YEAR
      });

      await Action.create({
        status: PENDING,
        targetableType: SrpReport.LARAVEL_TYPE,
        targetableId: srpReport.id,
        type: "notification",
        title: "Srp report",
        subTitle: "",
        text: "Annual Socioeconomic Restoration Partners Report available",
        projectId: project.id,
        organisationId: project.organisationId
      });
    }
  }

  logger.log(
    `generateSrpReports ${dryRun ? "[DRY RUN]" : "[EXECUTE]"}: projects=${summary.projects} ` +
      `alreadyExisting=${summary.alreadyExisting} ${dryRun ? "toCreate" : "created"}=${summary.created} ` +
      `withoutTask=${summary.withoutTask.length}`
  );
  if (summary.withoutTask.length > 0) {
    logger.warn(`Skipped projects with no task due ${DUE_AT.toISOString()}: ${summary.withoutTask.join(", ")}`);
  }

  return summary;
});
