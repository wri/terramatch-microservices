import { MediaService } from "@terramatch-microservices/common/media/media.service";
import { Test } from "@nestjs/testing";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { FormDataService } from "./form-data.service";
import { PolicyService } from "@terramatch-microservices/common";
import {
  ApplicationFactory,
  EntityFormFactory,
  FormFactory,
  FormQuestionFactory,
  FormSectionFactory,
  FormSubmissionFactory,
  FundingProgrammeFactory,
  MediaFactory,
  OrganisationFactory,
  ProjectPitchFactory,
  ProjectReportFactory,
  SiteFactory,
  SiteReportFactory,
  StageFactory,
  UpdateRequestFactory,
  UserFactory
} from "@terramatch-microservices/database/factories";
import {
  Form,
  Project,
  ProjectPitch,
  ProjectReport,
  Site,
  UpdateRequest
} from "@terramatch-microservices/database/entities";
import { DRAFT } from "@terramatch-microservices/database/constants/status";
import { BadRequestException } from "@nestjs/common";
import { mockUserContext, serialize, mockContextForUser } from "@terramatch-microservices/common/util/testing";
import {
  LinkedAnswerCollector,
  RelationResourceCollector
} from "@terramatch-microservices/common/linkedFields/linkedAnswerCollector";
import { LinkedFieldResource } from "@terramatch-microservices/database/constants/linked-fields";
import { faker } from "@faker-js/faker";
import { buildJsonApi, Resource } from "@terramatch-microservices/common/util";
import { SubmissionDto } from "./dto/submission.dto";
import { FundingProgrammeDto } from "../fundingProgrammes/dto/funding-programme.dto";

jest.mock("@terramatch-microservices/common/linkedFields/linkedAnswerCollector", () => {
  const { LinkedAnswerCollector } = jest.requireActual(
    "@terramatch-microservices/common/linkedFields/linkedAnswerCollector"
  );
  class StubbedLinkedAnswerCollector extends LinkedAnswerCollector {
    static singleton?: StubbedLinkedAnswerCollector;

    constructor(mediaService: MediaService, clearSingleton = false) {
      super(mediaService);
      if (clearSingleton) StubbedLinkedAnswerCollector.singleton = undefined;
      return StubbedLinkedAnswerCollector.singleton ?? (StubbedLinkedAnswerCollector.singleton = this);
    }

    protected getCollector(resource: LinkedFieldResource): RelationResourceCollector {
      return super.getCollector(
        resource,
        jest.fn((): RelationResourceCollector => ({
          syncRelation: jest.fn(),
          addField: jest.fn(),
          collect: jest.fn(),
          clearRelations: jest.fn()
        }))
      );
    }
  }

  return {
    __esModule: true,
    LinkedAnswerCollector: StubbedLinkedAnswerCollector
  };
});

describe("FormDataService", () => {
  let service: FormDataService;
  let mediaService: DeepMocked<MediaService>;
  let policyService: PolicyService;
  let collector: LinkedAnswerCollector;

  beforeEach(async () => {
    await Form.truncate();

    const module = await Test.createTestingModule({
      providers: [
        FormDataService,
        PolicyService,
        { provide: MediaService, useValue: (mediaService = createMock<MediaService>()) }
      ]
    }).compile();

    service = module.get(FormDataService);
    policyService = module.get(PolicyService);
    // @ts-expect-error Passing an extra param to the stubbed mock singleton collector
    collector = new LinkedAnswerCollector(mediaService, true);

    mockUserContext({ userId: 123 });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("storeEntityAnswers", () => {
    it("updates the update request if there is one", async () => {
      const site = await SiteFactory.create({ status: "approved" });
      const updateRequest = await UpdateRequestFactory.site(site).create({ content: { color: "blue" } });
      const form = await EntityFormFactory.site(site).create();
      await service.storeEntityAnswers(site, form, { color: "red" });
      await updateRequest.reload();
      expect(updateRequest.content).toStrictEqual({ color: "red" });
    });

    it("creates an update request if the user cannot update answers", async () => {
      const site = await SiteFactory.create({ status: "approved" });
      jest.spyOn(policyService, "hasAccess").mockResolvedValue(false);
      mockUserContext({ userId: 123 });
      const form = await EntityFormFactory.site(site).create();
      await service.storeEntityAnswers(site, form, { color: "red" });

      const updateRequest = await UpdateRequest.for(site).findOne();
      expect(updateRequest).toBeDefined();
      expect(updateRequest?.content).toStrictEqual({ color: "red" });
      expect(updateRequest?.status).toBe(DRAFT);
      expect(updateRequest?.projectId).toBe(site.projectId);
      expect(updateRequest?.frameworkKey).toBe(site.frameworkKey);
      expect(updateRequest?.createdById).toBe(123);

      await site.reload();
      expect(site.updateRequestStatus).toBe(DRAFT);
    });

    it("creates a change request instead of editing an information-required entity directly", async () => {
      const site = await SiteFactory.create({ status: "information-required", updateRequestStatus: null });
      jest.spyOn(policyService, "hasAccess").mockResolvedValue(false);
      mockUserContext({ userId: 123 });
      const form = await EntityFormFactory.site(site).create();
      await service.storeEntityAnswers(site, form, { color: "red" });

      const updateRequest = await UpdateRequest.for(site).findOne();
      expect(updateRequest?.content).toStrictEqual({ color: "red" });
      await site.reload();
      expect(site.updateRequestStatus).toBe(DRAFT);
    });

    it("does not create a change request when the entity is pending-approval", async () => {
      const site = await SiteFactory.create({ status: "pending-approval", updateRequestStatus: null });
      jest.spyOn(policyService, "hasAccess").mockResolvedValue(false);
      const form = await EntityFormFactory.site(site).create();
      await expect(service.storeEntityAnswers(site, form, { color: "red" })).rejects.toThrow(BadRequestException);
      expect(await UpdateRequest.for(site).findOne()).toBeNull();
      await site.reload();
      expect(site.updateRequestStatus).toBeNull();
    });

    it("updates the entity content", async () => {
      const site = await SiteFactory.create();
      const form = await EntityFormFactory.site(site).create();
      const section = await FormSectionFactory.form(form).create();
      const conditional = await FormQuestionFactory.section(section).create({
        inputType: "conditional"
      });
      const name = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "site-name"
      });
      const trees = await FormQuestionFactory.section(section).create({
        inputType: "treeSpecies",
        linkedFieldKey: "site-rel-tree-species",
        collection: "tree-planted"
      });
      jest.spyOn(policyService, "hasAccess").mockResolvedValue(true);
      await service.storeEntityAnswers(site, await form.reload(), {
        [conditional.uuid]: true,
        [name.uuid]: "Site Name",
        [trees.uuid]: [{}]
      });

      expect(site.name).toBe("Site Name");
      expect(site.answers).toStrictEqual({ [conditional.uuid]: true });
      expect(collector.treeSpecies.syncRelation).toHaveBeenCalledTimes(1);
    });

    it("reads the parent conditional answer by question name", async () => {
      const site = await SiteFactory.create();
      const form = await EntityFormFactory.site(site).create();
      const section = await FormSectionFactory.form(form).create();
      // Copied forms keep the original question name, so it no longer matches the uuid.
      const conditional = await FormQuestionFactory.section(section).create({
        inputType: "conditional",
        name: faker.string.uuid()
      });
      const trees = await FormQuestionFactory.section(section).create({
        inputType: "treeSpecies",
        linkedFieldKey: "site-rel-tree-species",
        collection: "tree-planted",
        parentId: conditional.uuid,
        showOnParentCondition: true
      });
      jest.spyOn(policyService, "hasAccess").mockResolvedValue(true);
      await service.storeEntityAnswers(site, await form.reload(), {
        [conditional.formName]: true,
        [trees.formName]: [{}]
      });

      expect(collector.treeSpecies.syncRelation).toHaveBeenCalledWith(site, expect.anything(), [{}], false);
    });

    it("normalizes completed planting answers to plantingStatus completed", async () => {
      const report = await ProjectReportFactory.create({ plantingStatus: null });
      const form = await FormFactory.create({
        frameworkKey: report.frameworkKey ?? "ppc",
        model: ProjectReport.LARAVEL_TYPE,
        type: "project-report"
      });
      const section = await FormSectionFactory.form(form).create();
      const plantingStatusQuestion = await FormQuestionFactory.section(section).create({
        inputType: "select",
        linkedFieldKey: "pro-rep-planting-status"
      });

      jest.spyOn(policyService, "hasAccess").mockResolvedValue(true);
      await service.storeEntityAnswers(report, await form.reload(), {
        [plantingStatusQuestion.uuid]: "Yes"
      });

      expect(report.plantingStatus).toBe("completed");
    });

    it("does additional report processing", async () => {
      mockUserContext({ userId: 123, permissions: ["manage-own"] });
      jest.spyOn(policyService, "hasAccess").mockResolvedValue(true);
      const siteReport = await SiteReportFactory.create({ submittedAt: null, nothingToReport: true });
      const form = await EntityFormFactory.siteReport(siteReport).create();
      const section = await FormSectionFactory.form(form).create();
      const questions = await FormQuestionFactory.section(section).createMany(3, {
        validation: { required: true }
      });
      const nonRequired = await FormQuestionFactory.section(section).create();
      const conditional = await FormQuestionFactory.section(section).create({ inputType: "conditional" });
      // hidden question that won't count for completion
      await FormQuestionFactory.section(section).create({
        parentId: conditional.uuid,
        showOnParentCondition: true,
        validation: { required: true }
      });

      await service.storeEntityAnswers(siteReport, await form.reload(), {
        [questions[0].uuid]: "foo",
        [questions[1].uuid]: "bar",
        [nonRequired.uuid]: "baz",
        [conditional.uuid]: false
      });

      expect(siteReport.completion).toBe(67); // Math.round((2 / 3) * 100)
      expect(siteReport.createdBy).toBe(123);
      expect(siteReport.status).toBe(DRAFT);
      expect(siteReport.nothingToReport).toBe(false);
    });

    it("keeps an information-required report in that status when a non-admin saves answers", async () => {
      mockUserContext({ userId: 123, permissions: ["manage-own"] });
      jest.spyOn(policyService, "hasAccess").mockResolvedValue(true);
      const siteReport = await SiteReportFactory.create({ status: "information-required" });
      const form = await EntityFormFactory.siteReport(siteReport).create();
      const section = await FormSectionFactory.form(form).create();
      const question = await FormQuestionFactory.section(section).create();

      await service.storeEntityAnswers(siteReport, await form.reload(), { [question.uuid]: "foo" });

      expect(siteReport.status).toBe("information-required");
    });
  });

  describe("storeSubmissionAnswers", () => {
    it("throws if the org or project pitch is missing", async () => {
      const form = await FormFactory.create();
      const pitch = await ProjectPitchFactory.create();
      let submission = await FormSubmissionFactory.create({ projectPitchUuid: pitch.uuid });
      await expect(service.storeSubmissionAnswers(submission, form, {})).rejects.toThrow(
        "Submission must have an organisation and project pitch"
      );

      const organisation = await OrganisationFactory.create();
      submission = await FormSubmissionFactory.create({ organisationUuid: organisation.uuid });
      await expect(service.storeSubmissionAnswers(submission, form, {})).rejects.toThrow(
        "Submission must have an organisation and project pitch"
      );
    });

    it("updates content in the org and pitch", async () => {
      const pitch = await ProjectPitchFactory.create();
      const org = await OrganisationFactory.create();
      const submission = await FormSubmissionFactory.create({
        organisationUuid: org.uuid,
        projectPitchUuid: pitch.uuid
      });
      const form = await FormFactory.create();
      const section = await FormSectionFactory.form(form).create();
      const conditional = await FormQuestionFactory.section(section).create({ inputType: "conditional" });
      const orgQuestion = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "org-name"
      });
      const pitchQuestion = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "pro-pit-name"
      });
      await service.storeSubmissionAnswers(submission, form, {
        [conditional.uuid]: true,
        [orgQuestion.uuid]: "Org Name",
        [pitchQuestion.uuid]: "Pitch Name"
      });

      await org.reload();
      await pitch.reload();
      expect(submission.answers).toMatchObject({ [conditional.uuid]: true });
      expect(org.name).toEqual("Org Name");
      expect(pitch.projectName).toEqual("Pitch Name");
    });
  });

  describe("storeOrganisationAnswers", () => {
    it("updates the organisation and its answers", async () => {
      const org = await OrganisationFactory.create({ name: "Old Name" });
      const form = await FormFactory.create({ type: "organisation" });
      const section = await FormSectionFactory.form(form).create();
      const conditional = await FormQuestionFactory.section(section).create({ inputType: "conditional" });
      const name = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "org-name"
      });
      const leadership = await FormQuestionFactory.section(section).create({
        inputType: "leaderships",
        linkedFieldKey: "org-leadership-team"
      });

      await service.storeOrganisationAnswers(org, form, {
        [conditional.uuid]: true,
        [name.uuid]: "New Name",
        [leadership.uuid]: [{}]
      });

      await org.reload();
      expect(org.name).toBe("New Name");
      expect(org.answers).toStrictEqual({ [conditional.uuid]: true });
      expect(collector.leaderships.syncRelation).toHaveBeenCalledTimes(1);
    });
  });

  describe("getDtoForOrganisation", () => {
    it("collects answers from the organisation", async () => {
      const org = await OrganisationFactory.create({ name: "Org Name" });
      const form = await FormFactory.create({ type: "organisation", title: "Organization Profile" });
      const section = await FormSectionFactory.form(form).create();
      const question = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "org-name"
      });

      const dto = await service.getDtoForOrganisation(org, form);
      expect(dto).toMatchObject({
        entityType: "organisations",
        entityUuid: org.uuid,
        formUuid: form.uuid,
        formTitle: "Organization Profile",
        frameworkKey: null,
        feedback: null,
        feedbackFields: null,
        answers: { [question.uuid]: "Org Name" }
      });
    });
  });

  describe("getDtoForEntity", () => {
    it("uses update request content and feedback when one exists", async () => {
      const site = await SiteFactory.create();
      const updateRequest = await UpdateRequestFactory.site(site).create({
        content: { color: "blue" },
        feedback: "please provide new color",
        feedbackFields: ["color"]
      });
      const form = await EntityFormFactory.site(site).create();
      const dto = await service.getDtoForEntity("sites", site, form);
      expect(dto.answers).toStrictEqual(updateRequest.content);
      expect(dto.feedback).toBe(updateRequest.feedback);
      expect(dto.feedbackFields).toStrictEqual(updateRequest.feedbackFields);
    });

    it("falls back to entity answers for questions missing from the update request content", async () => {
      const site = await SiteFactory.create({ name: "Site Name" });
      const form = await EntityFormFactory.site(site).create();
      const section = await FormSectionFactory.form(form).create();
      const question = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "site-name"
      });
      await UpdateRequestFactory.site(site).create({ content: { color: "blue" } });

      const dto = await service.getDtoForEntity("sites", site, form);
      expect(dto.answers).toStrictEqual({ [question.uuid]: "Site Name", color: "blue" });
    });

    it("keeps the update request answer over the entity answer", async () => {
      const site = await SiteFactory.create({ name: "Site Name" });
      const form = await EntityFormFactory.site(site).create();
      const section = await FormSectionFactory.form(form).create();
      const question = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "site-name"
      });
      const updateRequest = await UpdateRequestFactory.site(site).create({ content: { [question.uuid]: null } });

      const { entityAnswers, updateRequestAnswers } = await service.getUpdateRequestAnswers(
        form,
        { sites: site },
        updateRequest
      );
      expect(entityAnswers).toStrictEqual({ [question.uuid]: "Site Name" });
      expect(updateRequestAnswers).toStrictEqual({ [question.uuid]: null });
    });

    it("uses entity content for answers and feedback", async () => {
      const site = await SiteFactory.create({
        name: "Site Name",
        feedback: "New name please!",
        feedbackFields: ["name"]
      });
      const form = await EntityFormFactory.site(site).create();
      const section = await FormSectionFactory.form(form).create();
      const question = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "site-name"
      });
      const dto = await service.getDtoForEntity("sites", site, form);
      expect(dto.answers).toStrictEqual({ [question.uuid]: "Site Name" });
      expect(dto.feedback).toBe("New name please!");
      expect(dto.feedbackFields).toStrictEqual(["name"]);
      expect(dto.frameworkKey).toBe(site.frameworkKey);
    });
  });

  describe("getAnswers", () => {
    it("throws when inputs are invalid", async () => {
      await expect(service.getAnswers(new Form(), {})).rejects.toThrow(
        "Expected exactly one model if no answers model is provided"
      );

      await expect(service.getAnswers(new Form(), { projects: new Project(), sites: new Site() })).rejects.toThrow(
        "Expected exactly one model if no answers model is provided"
      );

      await expect(service.getAnswers(new Form(), { projectPitches: new ProjectPitch() })).rejects.toThrow(
        "Expected entity or organisation if no answers model is provided"
      );
    });

    it("collects answers from the entity model", async () => {
      const site = await SiteFactory.create({ history: faker.lorem.paragraphs(3) });
      const form = await EntityFormFactory.site(site).create();
      const section = await FormSectionFactory.form(form).create();
      const historyQ = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "site-history"
      });
      const conditional = await FormQuestionFactory.section(section).create({ inputType: "conditional" });
      await site.update({ answers: { [conditional.uuid]: true } });
      const fileQ = await FormQuestionFactory.section(section).create({
        inputType: "file",
        linkedFieldKey: "site-col-media"
      });
      const media = await MediaFactory.site(site).create({ collectionName: "media" });
      const treesQ1 = await FormQuestionFactory.section(section).create({
        inputType: "treeSpecies",
        linkedFieldKey: "site-rel-tree-species",
        order: 0
      });
      const treesQ2 = await FormQuestionFactory.section(section).create({
        inputType: "treeSpecies",
        linkedFieldKey: "site-rel-non-tree-species",
        order: 1
      });

      const answers = await service.getAnswers(form, { sites: site });
      expect(answers).toStrictEqual({
        [historyQ.uuid]: site.history,
        [conditional.uuid]: true,
        [fileQ.uuid]: [expect.objectContaining({ uuid: media.uuid, collectionName: "media", fileName: media.fileName })]
      });
      expect(collector.treeSpecies.addField).toHaveBeenCalledTimes(2);
      expect(collector.treeSpecies.addField).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ collection: "tree-planted" }),
        "sites",
        treesQ1.uuid
      );
      expect(collector.treeSpecies.addField).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ collection: "non-tree" }),
        "sites",
        treesQ2.uuid
      );
    });
  });

  describe("getFullSubmission", () => {
    it("returns a submission with all necessary associations", async () => {
      const org = await OrganisationFactory.create();
      const pitch = await ProjectPitchFactory.create();
      const application = await ApplicationFactory.create({ organisationUuid: org.uuid });
      const form = await FormFactory.create();
      const stage = await StageFactory.create({});
      const user = await UserFactory.create();
      const submission = await FormSubmissionFactory.create({
        organisationUuid: org.uuid,
        applicationId: application.id,
        projectPitchUuid: pitch.uuid,
        formId: form.uuid,
        stageUuid: stage.uuid,
        userId: user.uuid
      });

      const result = await service.getFullSubmission(submission.uuid);
      expect(result?.form?.title).toBe(form.title);
      expect(result?.application?.uuid).toBe(application.uuid);
      expect(result?.organisation?.name).toBe(org.name);
      expect(result?.projectPitch?.projectCountry).toBe(pitch.projectCountry);
      expect(result?.stage?.name).toBe(stage.name);
      expect(result?.user?.firstName).toBe(user.firstName);
    });
  });

  describe("addSubmissionDto", () => {
    it("throws if the submission does not have a form", async () => {
      const submission = await FormSubmissionFactory.create({ formId: "fake-uuid" });
      await expect(service.addSubmissionDto(buildJsonApi(SubmissionDto), submission)).rejects.toThrow(
        "Form not found for submission"
      );
    });

    it("fills out the full submission dto", async () => {
      const org = await OrganisationFactory.create({ phone: faker.phone.number() });
      const pitch = await ProjectPitchFactory.create({ totalHectares: faker.number.int({ min: 10, max: 100 }) });
      const application = await ApplicationFactory.create({ organisationUuid: org.uuid });
      const form = await FormFactory.create();
      const section = await FormSectionFactory.form(form).create();
      const orgQuestion = await FormQuestionFactory.section(section).create({
        inputType: "text",
        linkedFieldKey: "org-phone"
      });
      const pitchQuestion = await FormQuestionFactory.section(section).create({
        inputType: "number",
        linkedFieldKey: "pro-pit-tot-ha"
      });
      const conditional = await FormQuestionFactory.section(section).create({ inputType: "conditional" });
      const stage = await StageFactory.create({});
      const user = await UserFactory.create();
      mockContextForUser(user);
      const submission = await FormSubmissionFactory.create({
        answers: { [conditional.uuid]: true },
        organisationUuid: org.uuid,
        applicationId: application.id,
        projectPitchUuid: pitch.uuid,
        formId: form.uuid,
        stageUuid: stage.uuid,
        userId: user.uuid,
        feedbackFields: ["Organisation Phone Number"]
      });

      const document = buildJsonApi(SubmissionDto);
      // Setting up this test is easier if the appropriate associations are loaded by the service.
      const forService = await service.getFullSubmission(submission.uuid);
      if (forService == null) throw new Error("Expected submission to exist");
      // test the service call fetching these when needed
      forService.organisation = null;
      forService.projectPitch = null;
      await service.addSubmissionDto(document, forService);

      const dto = (serialize(document).data as Resource).attributes;
      expect(dto.uuid).toBe(submission.uuid);
      expect(dto.updatedByName).toBe(user.fullName);
      expect(dto.applicationUuid).toBe(application.uuid);
      expect(dto.projectPitchUuid).toBe(pitch.uuid);
      expect(dto.formUuid).toBe(form.uuid);
      expect(dto.frameworkKey).toBe(form.frameworkKey);
      expect(dto.status).toBe(submission.status);
      expect(dto.organisationName).toBe(org.name);
      expect(dto.feedbackFields).toEqual(["Organisation Phone Number"]);
      expect(dto.answers).toMatchObject({
        [conditional.uuid]: true,
        [orgQuestion.uuid]: org.phone,
        [pitchQuestion.uuid]: pitch.totalHectares
      });
    });
  });

  describe("addFundingProgrammeDto", () => {
    it("fills out the funding programme dto", async () => {
      const programme = await FundingProgrammeFactory.create();
      const cover = await MediaFactory.fundingProgrammes(programme).create({ collectionName: "cover" });
      const stages = [
        await StageFactory.create({ fundingProgrammeId: programme.uuid, order: 2 }),
        await StageFactory.create({ fundingProgrammeId: programme.uuid, order: 1 })
      ];
      await Promise.all(stages.map(stage => stage.reload()));
      stages.reverse(); // the orders are swapped in the creation order to test the order sort in the service.
      const forms = await Promise.all(stages.map(stage => FormFactory.create({ stageId: stage.uuid })));

      const result = serialize(await service.addFundingProgrammeDtos(buildJsonApi(FundingProgrammeDto), [programme]));
      const dto = (result.data as Resource).attributes;
      expect(dto).toMatchObject({
        uuid: programme.uuid,
        name: programme.name,
        description: programme.description,
        location: programme.location,
        cover: expect.objectContaining({ uuid: cover.uuid, collectionName: "cover" }),
        stages: stages.map((stage, index) =>
          expect.objectContaining({ uuid: stage.uuid, formUuid: forms[index].uuid, deadlineAt: stage.deadlineAt })
        )
      });
    });
  });
});
