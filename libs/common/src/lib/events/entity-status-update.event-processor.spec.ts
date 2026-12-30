/* eslint-disable @typescript-eslint/no-explicit-any */
import * as FakeTimers from "@sinonjs/fake-timers";
import { EventService } from "./event.service";
import { EntityStatusUpdate } from "./entity-status-update.event-processor";
import {
  ApplicationFactory,
  DisturbanceReportEntryFactory,
  DisturbanceReportFactory,
  EntityFormFactory,
  FinancialReportFactory,
  FormQuestionFactory,
  FormSectionFactory,
  FormSubmissionFactory,
  FundingProgrammeFactory,
  NurseryReportFactory,
  ProjectFactory,
  ProjectPitchFactory,
  ProjectReportFactory,
  SitePolygonFactory,
  SiteReportFactory,
  StageFactory,
  TaskFactory,
  UpdateRequestFactory,
  UserFactory
} from "@terramatch-microservices/database/factories";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { ActionFactory } from "@terramatch-microservices/database/factories/action.factory";
import {
  Action,
  AuditStatus,
  Disturbance,
  FinancialReport,
  Organisation,
  Task
} from "@terramatch-microservices/database/entities";
import { faker } from "@faker-js/faker";
import { DateTime } from "luxon";
import { ReportModel } from "@terramatch-microservices/database/constants/entities";
import { Attributes } from "sequelize";
import {
  APPROVED,
  PENDING_APPROVAL,
  DUE,
  INFORMATION_REQUIRED,
  REJECTED,
  ReportStatus,
  DRAFT
} from "@terramatch-microservices/database/constants/status";
import { StatusUpdateModel } from "@terramatch-microservices/database/types/util";
import { mockUserContext } from "../util/testing";
import { getLinkedFieldConfig } from "../linkedFields";
import { FormSubmissionFeedbackEmail } from "../email/form-submission-feedback.email";
import { APPLICATION_SUBMITTED } from "../product-events/product-event.service";
import { EntityStatusUpdateEmail } from "../email/entity-status-update.email";

describe("EntityStatusUpdate EventProcessor", () => {
  let eventService: DeepMocked<EventService>;

  beforeEach(async () => {
    eventService = createMock<EventService>();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("should avoid status email and actions for non-entities", async () => {
    mockUserContext();
    const processor = new EntityStatusUpdate(eventService, await UpdateRequestFactory.project().create());
    const statusUpdateSpy = jest.spyOn(processor as any, "sendStatusUpdateEmail");
    const updateActionsSpy = jest.spyOn(processor as any, "updateActions");
    const createAuditStatusSpy = jest.spyOn(processor as any, "createAuditStatus");
    await processor.handle();
    expect(createAuditStatusSpy).toHaveBeenCalled();
    expect(updateActionsSpy).not.toHaveBeenCalled();
    expect(statusUpdateSpy).not.toHaveBeenCalled();
  });

  it("should send a status update email", async () => {
    mockUserContext();
    const project = await ProjectFactory.create();
    await new EntityStatusUpdate(eventService, project).handle();
    expect(eventService.emailQueue.add).toHaveBeenCalledWith(
      EntityStatusUpdateEmail.NAME,
      expect.objectContaining({ type: "projects", id: project.id })
    );
  });

  it("should update actions", async () => {
    mockUserContext();
    const project = await ProjectFactory.create({ status: APPROVED });
    const action = await ActionFactory.forProject.create({ targetableId: project.id });
    await new EntityStatusUpdate(eventService, project).handle();

    const actions = await Action.for(project).findAll();
    expect(actions.length).toBe(1);
    expect(actions[0].id).not.toBe(action.id);
    expect(actions[0]).toMatchObject({
      status: "pending",
      type: "notification",
      projectId: project.id,
      organisationId: project.organisationId,
      title: project.name,
      text: "Approved"
    });
  });

  it("should update actions and not delete them if the task is not found", async () => {
    mockUserContext();
    const project = await ProjectFactory.create({ status: APPROVED });
    const task = await TaskFactory.create({ projectId: project.id });
    const projectReport = await ProjectReportFactory.create({ projectId: project.id, taskId: task.id });
    await ActionFactory.forProjectReport.create({ targetableId: projectReport.id });
    await new EntityStatusUpdate(eventService, projectReport).handle();
    const actions = await Action.for(projectReport).findAll();
    expect(actions.length).toBeGreaterThan(0);
  });

  it("should update actions and not delete them if the taskId is null", async () => {
    mockUserContext();
    const project = await ProjectFactory.create({ status: APPROVED });
    const projectReport = await ProjectReportFactory.create({ projectId: project.id, taskId: null });
    await ActionFactory.forProjectReport.create({ targetableId: projectReport.id });
    await new EntityStatusUpdate(eventService, projectReport).handle();
    const actions = await Action.for(projectReport).findAll();
    expect(actions.length).toBeGreaterThan(0);
  });

  it("should create an approved audit status", async () => {
    const user = await UserFactory.create();
    mockUserContext({ userId: user.id });

    const feedback = faker.lorem.sentence();
    const project = await ProjectFactory.create({ status: APPROVED, feedback });
    await new EntityStatusUpdate(eventService, project, PENDING_APPROVAL).handle();

    const auditStatus = await AuditStatus.for(project).findOne({ order: [["createdAt", "DESC"]] });
    expect(auditStatus).toMatchObject({
      userId: user.id,
      oldStatus: PENDING_APPROVAL,
      newStatus: APPROVED,
      createdBy: user.emailAddress,
      firstName: user.firstName,
      lastName: user.lastName,
      comment: `Approved: ${feedback}`
    });
  });

  it("should not add a default comment to polygon audit statuses", async () => {
    mockUserContext();
    const sitePolygon = await SitePolygonFactory.create({ status: APPROVED });
    await new EntityStatusUpdate(eventService, sitePolygon as StatusUpdateModel, PENDING_APPROVAL).handle();

    const auditStatus = await AuditStatus.for(sitePolygon).findOne({ order: [["createdAt", "DESC"]] });
    expect(auditStatus).toMatchObject({ comment: null, oldStatus: PENDING_APPROVAL, newStatus: APPROVED });
  });

  it("should create a needs more information audit status", async () => {
    const user = await UserFactory.create();
    mockUserContext({ userId: user.id });

    const feedback = faker.lorem.sentence();
    const question = await FormQuestionFactory.section().create({ label: "Form Question Label" });
    const project = await ProjectFactory.create({
      status: INFORMATION_REQUIRED,
      feedback,
      feedbackFields: [question.uuid]
    });
    await new EntityStatusUpdate(eventService, project).handle();

    const auditStatus = await AuditStatus.for(project).findOne({ order: [["createdAt", "DESC"]] });
    expect(auditStatus).toMatchObject({
      createdBy: user.emailAddress,
      firstName: user.firstName,
      lastName: user.lastName,
      type: "change-request",
      comment: `Request More Information on the following fields: ${question.label}. Feedback: ${feedback}`
    });
  });

  describe("checkTaskStatus", () => {
    function createHandler(report: ReportModel) {
      const handler = new EntityStatusUpdate(eventService, report);
      jest.spyOn(handler as any, "sendStatusUpdateEmail").mockResolvedValue(undefined);
      jest.spyOn(handler as any, "updateActions").mockResolvedValue(undefined);
      jest.spyOn(handler as any, "createAuditStatus").mockResolvedValue(undefined);
      return handler;
    }

    async function createOldTask(props?: Partial<Attributes<Task>>) {
      const creationTime = DateTime.fromJSDate(new Date()).minus({ minutes: 5 }).set({ millisecond: 0 }).toJSDate();
      const clock = FakeTimers.install({ shouldAdvanceTime: true });
      try {
        clock.setSystemTime(creationTime);
        return await TaskFactory.create(props);
      } finally {
        clock.uninstall();
      }
    }

    it("should only be called for valid task update statuses", async () => {
      const report = await ProjectReportFactory.create();
      const handler = createHandler(report);
      const spy = jest.spyOn(handler as any, "checkTaskStatus").mockResolvedValue(undefined);
      await handler.handle();
      expect(spy).not.toHaveBeenCalled();

      async function expectCall(status: ReportStatus, expectCall: boolean) {
        spy.mockClear();
        report.status = status;
        await handler.handle();
        if (expectCall) expect(spy).toHaveBeenCalledTimes(1);
        else expect(spy).not.toHaveBeenCalled();
      }

      await expectCall(DRAFT, false);
      await expectCall(PENDING_APPROVAL, true);
      await expectCall(INFORMATION_REQUIRED, true);
      await expectCall(APPROVED, true);
    });

    it("should log a warning if no task ID is found", async () => {
      const projectReport = await ProjectReportFactory.create({ taskId: null, status: PENDING_APPROVAL });
      const handler = createHandler(projectReport);
      const logSpy = jest.spyOn((handler as any).logger, "warn");
      await handler.handle();
      expect(logSpy).toHaveBeenCalledWith(expect.stringMatching("No task found for status changed report"));
    });

    it("should skip task status check for FinancialReport (which has no taskId)", async () => {
      const financialReport = await FinancialReportFactory.org().create({ status: PENDING_APPROVAL });
      const handler = createHandler(financialReport);
      const logSpy = jest.spyOn((handler as any).logger, "log");
      await handler.handle();
      expect(logSpy).toHaveBeenCalledWith(
        `Skipping task status check for model without taskId [${financialReport.constructor.name}, ${financialReport.id}]`
      );
    });

    it("should log a warning if the task for the ID is not found", async () => {
      const projectReport = await ProjectReportFactory.create({ status: PENDING_APPROVAL });
      await Task.destroy({ where: { id: projectReport.taskId as number } });
      const handler = createHandler(projectReport);
      const logSpy = jest.spyOn((handler as any).logger, "error");
      await handler.handle();
      expect(logSpy).toHaveBeenCalledWith(expect.stringMatching("No task found for task id"));
    });

    it("should move task to approved if all reports are approved", async () => {
      const task = await createOldTask({ status: PENDING_APPROVAL });
      const projectReport = await ProjectReportFactory.create({ taskId: task.id, status: APPROVED });
      await SiteReportFactory.create({ taskId: task.id, status: APPROVED });
      await NurseryReportFactory.create({ taskId: task.id, status: APPROVED });
      await createHandler(projectReport).handle();
      await task.reload();
      expect(task.updatedAt).not.toEqual(task.createdAt);
      expect(task.status).toBe(APPROVED);
    });

    it("should NOOP if there is a report in due or started", async () => {
      const task = await createOldTask({ status: PENDING_APPROVAL });
      const projectReport = await ProjectReportFactory.create({ taskId: task.id, status: APPROVED });
      await SiteReportFactory.create({ taskId: task.id, status: DUE });
      await createHandler(projectReport).handle();
      await task.reload();
      expect(task.updatedAt).toEqual(task.createdAt);
    });

    it("should move to information-required if a report is in that status", async () => {
      const task = await createOldTask({ status: PENDING_APPROVAL });
      const projectReport = await ProjectReportFactory.create({ taskId: task.id, status: APPROVED });
      const siteReport = await SiteReportFactory.create({ taskId: task.id, status: INFORMATION_REQUIRED });
      await createHandler(projectReport).handle();
      await task.reload();
      expect(task.updatedAt).not.toEqual(task.createdAt);
      expect(task.status).toBe(INFORMATION_REQUIRED);

      await task.update({ status: PENDING_APPROVAL });
      await siteReport.update({ status: PENDING_APPROVAL, updateRequestStatus: INFORMATION_REQUIRED });
      await createHandler(projectReport).handle();
      await task.reload();
      expect(task.updatedAt).not.toEqual(task.createdAt);
      expect(task.status).toBe(INFORMATION_REQUIRED);
    });

    it("should move the task to pending-approval when all reports are in pending-approval", async () => {
      const task = await createOldTask({ status: DUE });
      const projectReport = await ProjectReportFactory.create({ taskId: task.id, status: PENDING_APPROVAL });
      await SiteReportFactory.create({ taskId: task.id, status: PENDING_APPROVAL });
      await NurseryReportFactory.create({
        taskId: task.id,
        status: INFORMATION_REQUIRED,
        updateRequestStatus: PENDING_APPROVAL
      });
      await createHandler(projectReport).handle();
      await task.reload();
      expect(task.updatedAt).not.toEqual(task.createdAt);
      expect(task.status).toBe(PENDING_APPROVAL);
    });

    it("should send status update email for FinancialReport to createdBy user", async () => {
      mockUserContext();
      const user = await UserFactory.create();
      const { id } = await FinancialReportFactory.org().create({ status: APPROVED, createdBy: user.id });
      // the org type has to be loaded on the report for this test to work (see Form's entity scope).
      const financialReport = (await FinancialReport.findByPk(id, {
        include: [{ association: "organisation", attributes: ["type"] }]
      })) as FinancialReport;

      await new EntityStatusUpdate(eventService, financialReport).handle();

      expect(eventService.emailQueue.add).toHaveBeenCalledWith(
        EntityStatusUpdateEmail.NAME,
        expect.objectContaining({ type: "financialReports", id: financialReport.id })
      );
    });
  });

  describe("handleUpdateRequest", () => {
    it("should NOOP if base model is missing or not an entity", async () => {
      const project = await ProjectFactory.create();
      let updateRequest = await UpdateRequestFactory.project(project).create();
      await project.destroy();
      await expect(new EntityStatusUpdate(eventService, updateRequest).handle()).resolves.toBeUndefined();

      const org = await Organisation.create();
      updateRequest = await UpdateRequestFactory.project().create({
        updateRequestableType: Organisation.LARAVEL_TYPE,
        updateRequestableId: org.id
      });
      await expect(new EntityStatusUpdate(eventService, updateRequest).handle()).resolves.toBeUndefined();
    });

    it("turns off nothingToReport", async () => {
      const siteReport = await SiteReportFactory.create({ status: PENDING_APPROVAL, nothingToReport: true });
      const updateRequest = await UpdateRequestFactory.siteReport(siteReport).create({ status: APPROVED });
      await new EntityStatusUpdate(eventService, updateRequest).handle();
      await siteReport.reload();
      expect(siteReport.nothingToReport).toBe(false);
      expect(siteReport.updateRequestStatus).toBe(APPROVED);
      expect(siteReport.status).toBe(APPROVED);
    });

    it("records the admin's decision on the change request", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      for (const [baseStatus, status] of [
        [APPROVED, INFORMATION_REQUIRED],
        [APPROVED, APPROVED]
      ]) {
        const project = await ProjectFactory.create({ status: baseStatus });
        const updateRequest = await UpdateRequestFactory.project(project).create({ status });
        updateRequest.feedback = "Looks good";
        await new EntityStatusUpdate(eventService, updateRequest, PENDING_APPROVAL).handle();

        const audits = await AuditStatus.for(project).findAll({ where: { type: "change-request-updated" } });
        expect(audits).toHaveLength(1);
        expect(audits[0]).toMatchObject({
          userId: user.id,
          comment: "Looks good",
          oldStatus: PENDING_APPROVAL,
          newStatus: status
        });
      }
    });

    it("sends status update email and checks status", async () => {
      const { id: taskId } = await TaskFactory.create({ status: PENDING_APPROVAL });
      const siteReport = await SiteReportFactory.create({ status: PENDING_APPROVAL, taskId });
      const updateRequest = await UpdateRequestFactory.siteReport(siteReport).create({
        status: INFORMATION_REQUIRED
      });
      const processor = new EntityStatusUpdate(eventService, updateRequest);
      const statusUpdateSpy = jest.spyOn(processor as any, "sendStatusUpdateEmail");
      const checkStatusSpy = jest.spyOn(processor as any, "checkTaskStatus");
      await processor.handle();
      expect(statusUpdateSpy).toHaveBeenCalledWith("siteReports");
      expect(checkStatusSpy).toHaveBeenCalledWith(expect.objectContaining({ uuid: siteReport.uuid }));
    });

    it("creates and audit status and sends a PM email", async () => {
      const siteReport = await SiteReportFactory.create({ status: INFORMATION_REQUIRED });
      const form = await EntityFormFactory.siteReport(siteReport).create();
      const section = await FormSectionFactory.form(form).create();
      const question = await FormQuestionFactory.section(section).create({
        linkedFieldKey: "site-rep-survival-calculation"
      });
      const updateRequest = await UpdateRequestFactory.siteReport(siteReport).create({
        status: PENDING_APPROVAL,
        content: { [question.uuid]: "survival calculation" }
      });
      const processor = new EntityStatusUpdate(eventService, updateRequest);
      const auditStatusSpy = jest.spyOn(processor as any, "createAuditStatus");
      const pmEmailSpy = jest.spyOn(processor as any, "sendProjectManagerEmail");
      await processor.handle();
      expect(auditStatusSpy).toHaveBeenCalledWith(
        expect.objectContaining({ uuid: siteReport.uuid }),
        PENDING_APPROVAL,
        `Pending Approval: ${getLinkedFieldConfig("site-rep-survival-calculation")?.field.label}`
      );
      expect(pmEmailSpy).toHaveBeenCalledWith("siteReports", expect.objectContaining({ uuid: siteReport.uuid }));
    });
  });

  describe("handleFormSubmission", () => {
    it("should create an audit status", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      const feedback = faker.lorem.sentence();
      const submission = await FormSubmissionFactory.create({ status: REJECTED, feedback });
      await new EntityStatusUpdate(eventService, submission).handle();

      const auditStatus = await AuditStatus.for(submission).findOne({ order: [["createdAt", "DESC"]] });
      expect(auditStatus).toMatchObject({
        createdBy: user.emailAddress,
        firstName: user.firstName,
        lastName: user.lastName,
        comment: feedback
      });
    });

    it("should handle submit for approval", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      const application = await ApplicationFactory.create();
      const pitch = await ProjectPitchFactory.create();
      const submission = await FormSubmissionFactory.create({
        applicationId: application.id,
        projectPitchUuid: pitch.uuid,
        status: "pending-approval"
      });

      await new EntityStatusUpdate(eventService, submission).handle();
      await application.reload();
      await pitch.reload();

      expect(application.updatedBy).toBe(user.id);
      expect(pitch.status).toBe("active");
      expect(eventService.productEventService.notify).toHaveBeenCalledWith(APPLICATION_SUBMITTED, submission);
    });

    it("should handle admin feedback", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      const submission = await FormSubmissionFactory.create({ status: "rejected" });

      await new EntityStatusUpdate(eventService, submission).handle();
      expect(eventService.emailQueue.add).toHaveBeenCalledWith(
        FormSubmissionFeedbackEmail.NAME,
        expect.objectContaining({ submissionId: submission.id })
      );
    });

    it("should add a job to the entities queue on approval when stage is null", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      const submission = await FormSubmissionFactory.create({ status: "approved" });

      await new EntityStatusUpdate(eventService, submission).handle();
      expect(eventService.entitiesQueue.add).toHaveBeenCalledWith("createProjectForApplication", {
        applicationId: submission.applicationId,
        userId: user.id
      });
    });

    it("should add a job to the entities queue on approval when stage is final in programme", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      const fp = await FundingProgrammeFactory.create();
      const stages = await Promise.all([
        StageFactory.create({ fundingProgrammeId: fp.uuid, name: "Stage 1", order: 1 }),
        StageFactory.create({ fundingProgrammeId: fp.uuid, name: "Stage 2", order: 2 })
      ]);
      const submission = await FormSubmissionFactory.create({ status: "approved", stageUuid: stages[1].uuid });

      await new EntityStatusUpdate(eventService, submission).handle();
      expect(eventService.entitiesQueue.add).toHaveBeenCalledWith("createProjectForApplication", {
        applicationId: submission.applicationId,
        userId: user.id
      });
    });

    it("should not add a job to the entities queue on approval when stage is not final in programme", async () => {
      const user = await UserFactory.create();
      mockUserContext({ userId: user.id });

      const fp = await FundingProgrammeFactory.create();
      const stages = await Promise.all([
        StageFactory.create({ fundingProgrammeId: fp.uuid, name: "Stage 1", order: 1 }),
        StageFactory.create({ fundingProgrammeId: fp.uuid, name: "Stage 2", order: 2 })
      ]);
      const submission = await FormSubmissionFactory.create({ status: "approved", stageUuid: stages[0].uuid });

      await new EntityStatusUpdate(eventService, submission).handle();
      expect(eventService.entitiesQueue.add).not.toHaveBeenCalled();
    });
  });

  describe("disturbance report polygon sync", () => {
    async function handleStatusUpdate(report: Awaited<ReturnType<typeof DisturbanceReportFactory.create>>) {
      mockUserContext();
      const handler = new EntityStatusUpdate(eventService, report);
      jest.spyOn(handler as any, "sendStatusUpdateEmail").mockResolvedValue(undefined);
      jest.spyOn(handler as any, "updateActions").mockResolvedValue(undefined);
      jest.spyOn(handler as any, "createAuditStatus").mockResolvedValue(undefined);
      await handler.handle();
    }

    it("populates site_polygon.disturbance_id when the report is pending-approval", async () => {
      const polygon = await SitePolygonFactory.create({ isActive: true, disturbanceId: null });
      const report = await DisturbanceReportFactory.create({ status: PENDING_APPROVAL });
      await DisturbanceReportEntryFactory.report(report).create({
        name: "polygon-affected",
        value: `[[{"polyUuid":"${polygon.uuid}"}]]`
      });

      await handleStatusUpdate(report);

      const disturbance = await Disturbance.for(report).findOne();
      expect(disturbance).not.toBeNull();
      await polygon.reload();
      expect(polygon.disturbanceId).toBe(disturbance?.id);
    });

    it("populates site_polygon.disturbance_id when the report is information-required", async () => {
      const polygon = await SitePolygonFactory.create({ isActive: true, disturbanceId: null });
      const report = await DisturbanceReportFactory.create({ status: INFORMATION_REQUIRED });
      await DisturbanceReportEntryFactory.report(report).create({
        name: "polygon-affected",
        value: `[[{"polyUuid":"${polygon.uuid}"}]]`
      });

      await handleStatusUpdate(report);

      const disturbance = await Disturbance.for(report).findOne();
      expect(disturbance).not.toBeNull();
      await polygon.reload();
      expect(polygon.disturbanceId).toBe(disturbance?.id);
    });

    it("does not populate site_polygon.disturbance_id while the report is draft", async () => {
      const polygon = await SitePolygonFactory.create({ isActive: true, disturbanceId: null });
      const report = await DisturbanceReportFactory.create({ status: DRAFT });
      await DisturbanceReportEntryFactory.report(report).create({
        name: "polygon-affected",
        value: `[[{"polyUuid":"${polygon.uuid}"}]]`
      });

      await handleStatusUpdate(report);

      expect(await Disturbance.for(report).findOne()).toBeNull();
      await polygon.reload();
      expect(polygon.disturbanceId).toBeNull();
    });

    it("overwrites site_polygon.disturbance_id with the most recently submitted report", async () => {
      const polygon = await SitePolygonFactory.create({ isActive: true, disturbanceId: null });

      const reportA = await DisturbanceReportFactory.create({ status: PENDING_APPROVAL });
      await DisturbanceReportEntryFactory.report(reportA).create({
        name: "polygon-affected",
        value: `[[{"polyUuid":"${polygon.uuid}"}]]`
      });
      await handleStatusUpdate(reportA);

      const disturbanceA = await Disturbance.for(reportA).findOne();
      await polygon.reload();
      expect(polygon.disturbanceId).toBe(disturbanceA?.id);

      const reportB = await DisturbanceReportFactory.create({ status: PENDING_APPROVAL });
      await DisturbanceReportEntryFactory.report(reportB).create({
        name: "polygon-affected",
        value: `[[{"polyUuid":"${polygon.uuid}"}]]`
      });
      await handleStatusUpdate(reportB);

      const disturbanceB = await Disturbance.for(reportB).findOne();
      await polygon.reload();
      expect(disturbanceB?.id).not.toBe(disturbanceA?.id);
      expect(polygon.disturbanceId).toBe(disturbanceB?.id);
    });
  });
});
