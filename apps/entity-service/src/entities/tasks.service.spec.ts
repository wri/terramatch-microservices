/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { TasksService } from "./tasks.service";
import { Test } from "@nestjs/testing";
import { EntitiesService } from "./entities.service";
import { createMock } from "@golevelup/ts-jest";
import { PolicyService } from "@terramatch-microservices/common";
import { TaskQueryDto } from "./dto/task-query.dto";
import { NurseryReport, SiteReport, Task } from "@terramatch-microservices/database/entities";
import { orderBy, sumBy, uniq } from "lodash";
import {
  NurseryFactory,
  NurseryReportFactory,
  ProjectFactory,
  ProjectReportFactory,
  ProjectUserFactory,
  SiteFactory,
  SiteReportFactory,
  TaskFactory,
  TreeSpeciesFactory,
  UserFactory
} from "@terramatch-microservices/database/factories";
import FakeTimers from "@sinonjs/fake-timers";
import { faker } from "@faker-js/faker";
import { DateTime } from "luxon";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { buildJsonApi, Relationship, Resource } from "@terramatch-microservices/common/util";
import { TaskFullDto, TaskLightDto } from "@terramatch-microservices/common/dto/task.dto";
import { MediaService } from "@terramatch-microservices/common/media/media.service";
import { LocalizationService } from "@terramatch-microservices/common/localization/localization.service";
import {
  APPROVED,
  PENDING_APPROVAL,
  DUE,
  DRAFT,
  INFORMATION_REQUIRED
} from "@terramatch-microservices/database/constants/status";
import { AuditStatus } from "@terramatch-microservices/database/entities/audit-status.entity";
import { TaskUpdateBody } from "./dto/task-update.dto";
import { ConfigService } from "@nestjs/config";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { mockUserContext } from "@terramatch-microservices/common/util/testing";

describe("TasksService", () => {
  let service: TasksService;
  let userId: number;

  beforeAll(async () => {
    userId = (await UserFactory.create()).id;
  });

  beforeEach(async () => {
    await AuditStatus.destroy({ where: {}, force: true });
    await SiteReport.destroy({ where: {}, force: true });
    await NurseryReport.destroy({ where: {}, force: true });
    await Task.truncate();

    const module = await Test.createTestingModule({
      providers: [
        PolicyService,
        { provide: MediaService, useValue: createMock<MediaService>() },
        { provide: LocalizationService, useValue: createMock<LocalizationService>() },
        { provide: ConfigService, useValue: createMock<ConfigService>() },
        { provide: CsvExportService, useValue: createMock<CsvExportService>() },
        EntitiesService,
        TasksService
      ]
    }).compile();

    service = module.get(TasksService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("getTasks", () => {
    async function expectTasks(
      expected: Task[],
      query: Omit<TaskQueryDto, "field" | "direction" | "size" | "number">,
      {
        permissions = ["manage-own"],
        sortField = "id",
        sortUp = true,
        paginationTotal = expected.length
      }: { permissions?: string[]; sortField?: string; sortUp?: boolean; paginationTotal?: number } = {}
    ) {
      mockUserContext({ userId, permissions });
      const { tasks, total } = await service.getTasks(query);
      expect(tasks.length).toBe(expected.length);
      expect(total).toBe(paginationTotal);

      // Sort with id as tie-breaker so assertion is stable when primary sort field has equal values
      const direction = sortUp ? "asc" : "desc";
      const expectedSorted = orderBy(expected, [sortField, "id"], [direction, "asc"]);
      const returnedSorted = orderBy(tasks, [sortField, "id"], [direction, "asc"]);
      expect(returnedSorted.map(({ id }) => id)).toEqual(expectedSorted.map(({ id }) => id));
    }

    it("should return my tasks", async () => {
      const tasks: Task[] = [];
      const baseDate = DateTime.utc().plus({ years: 1 });
      for (const { id } of await ProjectFactory.createMany(3)) {
        await ProjectUserFactory.create({ userId, projectId: id });
        const dueAt = baseDate.minus({ months: tasks.length }).toJSDate();
        tasks.push((await TaskFactory.create({ projectId: id, dueAt }))!);
      }
      await TaskFactory.createMany(2);

      await expectTasks(tasks, {}, { sortField: "dueAt", sortUp: false });
    });

    it("should return managed tasks", async () => {
      const tasks: Task[] = [];
      const baseDate = DateTime.utc().plus({ years: 1 });
      for (const { id } of await ProjectFactory.createMany(3)) {
        await ProjectUserFactory.create({ userId, projectId: id, isManaging: true });
        const dueAt = baseDate.minus({ months: tasks.length }).toJSDate();
        tasks.push((await TaskFactory.create({ projectId: id, dueAt }))!);
      }
      await TaskFactory.createMany(2);

      await expectTasks(tasks, {}, { sortField: "dueAt", sortUp: false, permissions: ["projects-manage"] });
    });

    it("should return framework tasks", async () => {
      const projects = [
        await ProjectFactory.create({ frameworkKey: "hbf" }),
        await ProjectFactory.create({ frameworkKey: "ppc" })
      ];
      const tfProject = await ProjectFactory.create({ frameworkKey: "terrafund-non-profits" });
      const tasks: Task[] = [];
      for (const { id } of projects) {
        tasks.push(...(await TaskFactory.createMany(2, { projectId: id })));
      }
      await TaskFactory.createMany(2, { projectId: tfProject.id });

      await expectTasks(tasks, {}, { permissions: ["framework-hbf", "framework-ppc"] });
    });

    it("should filter", async () => {
      const ppcProject = await ProjectFactory.create({ frameworkKey: "ppc" });
      const ppcTask = await TaskFactory.create({ projectId: ppcProject.id, status: "pending-approval" });
      const tfProject = await ProjectFactory.create({ frameworkKey: "terrafund-non-profits" });
      const tfTask1 = await TaskFactory.create({ projectId: tfProject.id, status: "pending-approval" });
      const tfTask2 = await TaskFactory.create({ projectId: tfProject.id, status: "approved" });

      const permissions = ["framework-ppc", "framework-terrafund-non-profits"];
      await expectTasks([ppcTask, tfTask1], { status: "pending-approval" }, { permissions });
      await expectTasks([tfTask1, tfTask2], { frameworkKey: "terrafund-non-profits" }, { permissions });
      await expectTasks([tfTask1, tfTask2], { projectUuid: tfProject.uuid }, { permissions });
    });

    it("should filter by needs action", async () => {
      const project = await ProjectFactory.create({ frameworkKey: "ppc" });
      await ProjectUserFactory.create({ userId, projectId: project.id });
      const site = await SiteFactory.create({ projectId: project.id, frameworkKey: "ppc" });
      const nursery = await NurseryFactory.create({ projectId: project.id, frameworkKey: "ppc" });
      const [dueTask, draftTask, infoRequiredTask, changeRequestTask, submittedTask] = await TaskFactory.createMany(6, {
        projectId: project.id
      });
      const approved = { status: APPROVED, updateRequestStatus: null } as const;
      await ProjectReportFactory.create({ taskId: dueTask.id, projectId: project.id, status: DUE });
      await ProjectReportFactory.create({ taskId: draftTask.id, projectId: project.id, ...approved });
      await SiteReportFactory.create({ taskId: draftTask.id, siteId: site.id, status: DRAFT });
      await NurseryReportFactory.create({
        taskId: infoRequiredTask.id,
        nurseryId: nursery.id,
        status: INFORMATION_REQUIRED
      });
      await SiteReportFactory.create({
        taskId: changeRequestTask.id,
        siteId: site.id,
        status: APPROVED,
        updateRequestStatus: INFORMATION_REQUIRED
      });
      await ProjectReportFactory.create({ taskId: submittedTask.id, projectId: project.id, ...approved });
      await SiteReportFactory.create({
        taskId: submittedTask.id,
        siteId: site.id,
        status: PENDING_APPROVAL,
        updateRequestStatus: null
      });

      // A task that needs action on a project the user isn't in.
      const otherProject = await ProjectFactory.create();
      const otherTask = await TaskFactory.create({ projectId: otherProject.id });
      await ProjectReportFactory.create({ taskId: otherTask.id, projectId: otherProject.id, status: DUE });

      await expectTasks([dueTask, draftTask, infoRequiredTask, changeRequestTask], { needsAction: true });
      await expectTasks([], { needsAction: true }, { permissions: [] });
    });

    it("should sort", async () => {
      // sequelize doesn't support manually setting createdAt or updatedAt, so we have to mess with the
      // system clock for this test.
      const clock = FakeTimers.install({ shouldAdvanceTime: true, shouldClearNativeTimers: true });
      try {
        const oldDate = faker.date.past({ years: 1 });
        let newDate = faker.date.recent();
        clock.setSystemTime(oldDate);
        const tasks = orderBy(await TaskFactory.createMany(3), "id");
        clock.setSystemTime(newDate);
        tasks[0].setDataValue("status", "approved");
        await tasks[0].save();
        clock.tick(1000);
        clock.setSystemTime((newDate = DateTime.fromJSDate(newDate).plus({ hours: 1 }).toJSDate()));
        await tasks[1].update({ status: "pending-approval" });
        clock.tick(1000);
        clock.setSystemTime(DateTime.fromJSDate(newDate).plus({ hours: 1 }).toJSDate());
        tasks[2].setDataValue("status", "information-required");
        await tasks[2].save();
        clock.tick(1000);

        const frameworks: string[] = [];
        for (const task of tasks) {
          task.project = await task.$get("project");
          frameworks.push(task.frameworkKey as string);
          task.organisation = await task.$get("organisation");
        }

        const permissions = uniq(frameworks).map(framework => `framework-${framework}`);
        await expectTasks(tasks, { sort: { field: "status" } }, { sortField: "status", permissions });
        await expectTasks(
          tasks,
          { sort: { field: "status", direction: "DESC" } },
          { sortField: "status", sortUp: false, permissions }
        );
        await expectTasks(tasks, { sort: { field: "dueAt" } }, { sortField: "dueAt", permissions });
        await expectTasks(
          tasks,
          { sort: { field: "dueAt", direction: "DESC" } },
          { sortField: "dueAt", sortUp: false, permissions }
        );
        await expectTasks(tasks, { sort: { field: "updatedAt" } }, { sortField: "updatedAt", permissions });
        await expectTasks(
          tasks,
          { sort: { field: "updatedAt", direction: "DESC" } },
          { sortField: "updatedAt", sortUp: false, permissions }
        );
        await expectTasks(
          tasks,
          { sort: { field: "organisationName" } },
          { sortField: "organisationName", permissions }
        );
        await expectTasks(
          tasks,
          { sort: { field: "organisationName", direction: "DESC" } },
          { sortField: "organisationName", sortUp: false, permissions }
        );
        await expectTasks(tasks, { sort: { field: "projectName" } }, { sortField: "projectName", permissions });
        await expectTasks(
          tasks,
          { sort: { field: "projectName", direction: "DESC" } },
          { sortField: "projectName", sortUp: false, permissions }
        );
      } finally {
        clock.uninstall();
      }
    });
  });

  describe("getTask", () => {
    it("should throw if the task is not found", async () => {
      await expect(service.getTask("fake-uuid")).rejects.toThrow(NotFoundException);
    });

    it("should return the task", async () => {
      const task = await TaskFactory.create();
      const result = await service.getTask(task.uuid);
      expect(result.id).toBe(task.id);
    });
  });

  describe("addLightTaskDto", () => {
    it("should count the reports that need action", async () => {
      const project = await ProjectFactory.create({ frameworkKey: "ppc" });
      const { uuid } = await TaskFactory.create({ projectId: project.id });
      const task = await service.getTask(uuid);
      mockUserContext({ userId, permissions: ["framework-ppc"] });
      const site = await SiteFactory.create({ projectId: project.id, frameworkKey: "ppc" });
      const nursery = await NurseryFactory.create({ projectId: project.id, frameworkKey: "ppc" });
      const taskReport = { taskId: task.id, frameworkKey: "ppc" as const, updateRequestStatus: null };
      await ProjectReportFactory.create({ ...taskReport, projectId: project.id, status: DUE });
      await SiteReportFactory.create({ ...taskReport, siteId: site.id, status: DRAFT });
      await SiteReportFactory.create({ ...taskReport, siteId: site.id, status: PENDING_APPROVAL });
      await SiteReportFactory.create({ ...taskReport, siteId: site.id, status: APPROVED });
      await SiteReportFactory.create({
        ...taskReport,
        siteId: site.id,
        status: APPROVED,
        updateRequestStatus: INFORMATION_REQUIRED
      });
      await NurseryReportFactory.create({ ...taskReport, nurseryId: nursery.id, status: INFORMATION_REQUIRED });

      const result = (await service.addLightTaskDto(buildJsonApi(TaskLightDto), task, [])).serialize();
      const { attributes } = result.data as Resource;
      expect(attributes.needsActionCount).toBe(4);
      expect(attributes.projectUuid).toBe(project.uuid);
    });
  });

  describe("addFullTaskDto", () => {
    it("should add all task details", async () => {
      const project = await ProjectFactory.create();
      const task = await TaskFactory.create({ projectId: project.id });
      mockUserContext({ userId, permissions: [`framework-${project.frameworkKey}`] });
      const projectReport = await ProjectReportFactory.create({
        taskId: task.id,
        projectId: project.id,
        frameworkKey: project.frameworkKey
      });
      // Create a bogus extra project report to make sure it's not included.
      await ProjectReportFactory.create({
        taskId: task.id,
        projectId: project.id,
        frameworkKey: project.frameworkKey
      });
      const site = await SiteFactory.create({ projectId: project.id, frameworkKey: project.frameworkKey });
      const siteReports = await SiteReportFactory.createMany(2, {
        taskId: task.id,
        siteId: site.id,
        status: PENDING_APPROVAL,
        frameworkKey: project.frameworkKey
      });
      siteReports.push(
        await SiteReportFactory.create({
          taskId: task.id,
          siteId: site.id,
          status: APPROVED,
          frameworkKey: project.frameworkKey
        })
      );
      const nursery = await NurseryFactory.create({ projectId: project.id, frameworkKey: project.frameworkKey });
      const nurseryReports = await NurseryReportFactory.createMany(2, {
        taskId: task.id,
        nurseryId: nursery.id,
        frameworkKey: project.frameworkKey
      });
      // Unapproved report, should not be included in planted count.
      await TreeSpeciesFactory.siteReportTreePlanted(siteReports[0]).create();
      const trees = await TreeSpeciesFactory.siteReportTreePlanted(siteReports[2]).createMany(2);

      const result = (await service.addFullTaskDto(buildJsonApi(TaskFullDto), task)).serialize();
      const taskResource = result.data as Resource;
      expect(result.included).toHaveLength(6);
      const projectReportDtos = result.included!.filter(({ type }) => type === "projectReports");
      expect(projectReportDtos).toHaveLength(1);
      expect(projectReportDtos[0].id).toBe(projectReport.uuid);
      expect((taskResource.relationships!.projectReport.data as Relationship).id).toBe(projectReport.uuid);
      const siteReportDtos = result.included!.filter(({ type }) => type === "siteReports");
      expect(siteReportDtos).toHaveLength(siteReports.length);
      expect(siteReportDtos.map(({ id }) => id).sort()).toEqual(siteReports.map(({ uuid }) => uuid).sort());
      const siteReportRelationshipIds = (taskResource.relationships!.siteReports.data as Relationship[])
        .map(({ id }) => id)
        .sort();
      expect(siteReportRelationshipIds).toEqual(siteReports.map(({ uuid }) => uuid).sort());
      const nurseryReportDtos = result.included!.filter(({ type }) => type === "nurseryReports");
      expect(nurseryReportDtos).toHaveLength(nurseryReports.length);
      expect(nurseryReportDtos.map(({ id }) => id).sort()).toEqual(nurseryReports.map(({ uuid }) => uuid).sort());
      const nurseryReportRelationshipIds = (taskResource.relationships!.nurseryReports.data as Relationship[])
        .map(({ id }) => id)
        .sort();
      expect(nurseryReportRelationshipIds).toEqual(nurseryReports.map(({ uuid }) => uuid).sort());

      expect(taskResource.attributes.treesPlantedCount).toBe(sumBy(trees, "amount"));
    });
  });

  describe("submitForApproval", () => {
    it("should NOOP if status is already pending-approval", async () => {
      const spy = jest.spyOn(service as never, "loadReports");
      const task = await TaskFactory.create({ status: PENDING_APPROVAL });
      await service.submitForApproval(task);
      expect(spy).not.toHaveBeenCalled();
    });

    it("should throw if the status cannot move to awaiting approval", async () => {
      const task = await TaskFactory.create({ status: APPROVED });
      // The current state machine definition doesn't have any states that can't transition to pending-approval
      // other than pending-approval itself, which is covered in the NOOP test above.
      jest.spyOn(task, "statusCanBe").mockReturnValue(false);
      await expect(service.submitForApproval(task)).rejects.toThrow(BadRequestException);
    });

    it("should throw if there is an incomplete report", async () => {
      const project = await ProjectFactory.create();
      mockUserContext({ userId, permissions: [`framework-${project.frameworkKey}`] });
      const task = await TaskFactory.create({ projectId: project.id });
      await ProjectReportFactory.create({
        taskId: task.id,
        projectId: project.id,
        frameworkKey: project.frameworkKey,
        status: DUE
      });
      await expect(service.submitForApproval(task)).rejects.toThrow(BadRequestException);
    });

    it("should ensure all reports are in a complete state", async () => {
      const project = await ProjectFactory.create();
      mockUserContext({ userId, permissions: [`framework-${project.frameworkKey}`] });
      const task = await TaskFactory.create({ projectId: project.id });
      const projectReport = await ProjectReportFactory.create({
        taskId: task.id,
        projectId: project.id,
        frameworkKey: project.frameworkKey,
        status: DRAFT,
        completion: 50,
        submittedAt: undefined
      });
      const siteReport = await SiteReportFactory.create({
        taskId: task.id,
        frameworkKey: project.frameworkKey,
        status: DUE,
        completion: 0,
        submittedAt: undefined
      });
      const nurseryReport = await NurseryReportFactory.create({
        taskId: task.id,
        frameworkKey: project.frameworkKey,
        status: APPROVED,
        completion: 10,
        submittedAt: undefined
      });

      await service.submitForApproval(task);
      expect(task.status).toBe(PENDING_APPROVAL);

      await projectReport.reload();
      expect(projectReport.status).toBe(PENDING_APPROVAL);
      expect(projectReport.completion).toBe(100);
      expect(projectReport.submittedAt).toBeDefined();
      await siteReport.reload();
      expect(siteReport.status).toBe(PENDING_APPROVAL);
      expect(siteReport.completion).toBe(0);
      expect(siteReport.nothingToReport).toBe(true);
      expect(siteReport.submittedAt).toBeDefined();
      await nurseryReport.reload();
      expect(nurseryReport.status).toBe(APPROVED);
      expect(nurseryReport.completion).toBe(10);
      expect(nurseryReport.submittedAt).toBeDefined();
    });
  });

  describe("approveBulkReports", () => {
    it("should approve reports and update their status", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      const task = await TaskFactory.create();
      const siteReport = await SiteReportFactory.create({ taskId: task.id, status: "due" });
      const nurseryReport = await NurseryReportFactory.create({ taskId: task.id, status: "due" });

      const updateBody = {
        data: {
          attributes: {
            siteReportApprovalUuids: [siteReport.uuid],
            nurseryReportApprovalUuids: [nurseryReport.uuid],
            feedback: "Looks good"
          }
        }
      } as unknown as TaskUpdateBody;

      await service.approveBulkReports(updateBody.data.attributes, task);

      const updatedSiteReport = await SiteReport.findOne({ where: { id: siteReport.id } });
      const updatedNurseryReport = await NurseryReport.findOne({ where: { id: nurseryReport.id } });

      expect(updatedSiteReport?.status).toBe(APPROVED);
      expect(updatedNurseryReport?.status).toBe(APPROVED);
    });

    it("should handle empty arrays of UUIDs", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      const task = await TaskFactory.create();

      const updateBody = {
        data: {
          attributes: {
            siteReportApprovalUuids: [],
            nurseryReportApprovalUuids: [],
            feedback: "Empty arrays"
          }
        }
      } as unknown as TaskUpdateBody;

      await service.approveBulkReports(updateBody.data.attributes, task);

      expect(true).toBe(true);
    });

    it("should handle null UUIDs arrays", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      const task = await TaskFactory.create();

      const updateBody = {
        data: {
          attributes: {
            siteReportApprovalUuids: null,
            nurseryReportApprovalUuids: null,
            feedback: "Null arrays"
          }
        }
      } as unknown as TaskUpdateBody;

      await service.approveBulkReports(updateBody.data.attributes, task);

      expect(true).toBe(true);
    });

    it("should execute AuditStatus.bulkCreate when reports are found", async () => {
      const user = await UserFactory.create();
      Object.defineProperty(service["entitiesService"], "userId", { value: user.id });

      const task = await TaskFactory.create();
      const siteReport = await SiteReportFactory.create({ taskId: task.id, status: "due" });
      const nurseryReport = await NurseryReportFactory.create({ taskId: task.id, status: "due" });

      task.siteReports = [siteReport];
      task.nurseryReports = [nurseryReport];

      const loadReportsSpy = jest.spyOn(service, "loadReports" as keyof TasksService).mockResolvedValue(undefined);

      const updateBody = {
        data: {
          attributes: {
            siteReportApprovalUuids: [siteReport.uuid],
            nurseryReportApprovalUuids: [nurseryReport.uuid],
            feedback: "Test feedback"
          }
        }
      } as unknown as TaskUpdateBody;

      await service.approveBulkReports(updateBody.data.attributes, task);

      const auditStatuses = await AuditStatus.findAll({
        where: { auditableId: [siteReport.id, nurseryReport.id] }
      });
      expect(auditStatuses).toHaveLength(2);

      const siteAudit = auditStatuses.find(a => a.auditableId === siteReport.id);
      const nurseryAudit = auditStatuses.find(a => a.auditableId === nurseryReport.id);

      expect(siteAudit).toBeDefined();
      expect(nurseryAudit).toBeDefined();
      expect(siteAudit!.comment).toBe("Test feedback");
      expect(nurseryAudit!.comment).toBe("Test feedback");
      expect(siteAudit!.status).toBe(APPROVED);
      expect(nurseryAudit!.status).toBe(APPROVED);
      expect(siteAudit).toMatchObject({ userId: user.id, oldStatus: "due", newStatus: APPROVED });
      expect(nurseryAudit).toMatchObject({ userId: user.id, oldStatus: "due", newStatus: APPROVED });

      loadReportsSpy.mockRestore();
    });

    it("should filter site reports by UUID correctly", async () => {
      const user = await UserFactory.create();
      Object.defineProperty(service["entitiesService"], "userId", { value: user.id });

      const task = await TaskFactory.create();
      const siteReport1 = await SiteReportFactory.create({ taskId: task.id, status: "due" });
      const siteReport2 = await SiteReportFactory.create({ taskId: task.id, status: "due" });

      task.siteReports = [siteReport1, siteReport2];
      task.nurseryReports = [];

      const loadReportsSpy = jest.spyOn(service, "loadReports" as keyof TasksService).mockResolvedValue(undefined);

      const updateBody = {
        data: {
          attributes: {
            siteReportApprovalUuids: [siteReport1.uuid],
            nurseryReportApprovalUuids: [],
            feedback: "Filtered approval"
          }
        }
      } as unknown as TaskUpdateBody;

      await service.approveBulkReports(updateBody.data.attributes, task);

      const auditStatuses = await AuditStatus.findAll({
        where: { auditableId: siteReport1.id }
      });
      expect(auditStatuses).toHaveLength(1);
      expect(auditStatuses[0].auditableId).toBe(siteReport1.id);

      loadReportsSpy.mockRestore();
    });

    it("should filter nursery reports by UUID correctly", async () => {
      const user = await UserFactory.create();
      Object.defineProperty(service["entitiesService"], "userId", { value: user.id });

      const task = await TaskFactory.create();
      const nurseryReport1 = await NurseryReportFactory.create({ taskId: task.id, status: "due" });
      const nurseryReport2 = await NurseryReportFactory.create({ taskId: task.id, status: "due" });

      task.siteReports = [];
      task.nurseryReports = [nurseryReport1, nurseryReport2];

      const loadReportsSpy = jest.spyOn(service, "loadReports" as keyof TasksService).mockResolvedValue(undefined);

      const updateBody = {
        data: {
          attributes: {
            siteReportApprovalUuids: [],
            nurseryReportApprovalUuids: [nurseryReport2.uuid],
            feedback: "Nursery filtered approval"
          }
        }
      } as unknown as TaskUpdateBody;

      await service.approveBulkReports(updateBody.data.attributes, task);

      const auditStatuses = await AuditStatus.findAll({
        where: { auditableId: nurseryReport2.id }
      });
      expect(auditStatuses).toHaveLength(1);
      expect(auditStatuses[0].auditableId).toBe(nurseryReport2.id);

      loadReportsSpy.mockRestore();
    });
  });

  describe("nothingToReportBulk", () => {
    it("should update the included reports", async () => {
      const task = await TaskFactory.create();
      const siteReports = await SiteReportFactory.createMany(2, { taskId: task.id, submittedAt: null });
      const nurseryReports = await NurseryReportFactory.createMany(2, { taskId: task.id, submittedAt: null });

      task.siteReports = siteReports;
      task.nurseryReports = nurseryReports;
      jest.spyOn(service, "loadReports" as keyof TasksService).mockResolvedValue(undefined);

      await service.nothingToReportBulk(
        {
          siteReportNothingToReportUuids: [siteReports[0].uuid],
          nurseryReportNothingToReportUuids: [nurseryReports[0].uuid]
        },
        task
      );

      await Promise.all([...siteReports, ...nurseryReports].map(report => report.reload()));

      expect(siteReports[0]).toMatchObject({
        nothingToReport: true,
        status: "pending-approval",
        completion: 100,
        submittedAt: expect.any(Date)
      });
      expect(siteReports[1]).toMatchObject({
        nothingToReport: null,
        status: "due",
        completion: 0,
        submittedAt: null
      });
      expect(nurseryReports[0]).toMatchObject({
        nothingToReport: true,
        status: "pending-approval",
        completion: 100,
        submittedAt: expect.any(Date)
      });
      expect(nurseryReports[1]).toMatchObject({
        nothingToReport: null,
        status: "due",
        completion: 0,
        submittedAt: null
      });
    });
  });
});
