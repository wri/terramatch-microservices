import {
  TrackingEntryFactory,
  TrackingFactory,
  FormQuestionFactory,
  NurseryFactory,
  ProjectFactory,
  ProjectPitchFactory,
  ProjectReportFactory,
  SiteFactory,
  FormSectionFactory,
  FormQuestionOptionFactory,
  OrganisationFactory
} from "@terramatch-microservices/database/factories";
import { faker } from "@faker-js/faker";
import { VirtualTrackingAggregate } from "@terramatch-microservices/database/constants/linked-fields";
import {
  Tracking,
  TrackingEntry,
  FormQuestion,
  ProjectPitch,
  ProjectReport
} from "@terramatch-microservices/database/entities";
import { FieldResourceCollector } from "./index";
import { CollectorTestHarness, getField } from "../../util/testing";
import { DateTime } from "luxon";

describe("FieldCollector", () => {
  let harness: CollectorTestHarness;
  let collector: FieldResourceCollector;

  beforeEach(() => {
    harness = new CollectorTestHarness();
    collector = harness.collector.fields;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("collects property fields", async () => {
    collector.addField(getField("site-name"), "sites", "one");
    collector.addField(getField("nur-name"), "nurseries", "two");
    // Should NOOP in collect().
    collector.addField(getField("pro-name"), "projects", "three");
    collector.addField(getField("site-landscape-community-contribution"), "sites", "four");

    // Set up some more complicated questions to handle prepareValueForExport coverage
    const section = await FormSectionFactory.form().create();
    const anr = await FormQuestionFactory.section(section).create({
      inputType: "select",
      linkedFieldKey: "site-anr-practices"
    });
    const options = await FormQuestionOptionFactory.forQuestion(anr).createMany(3);
    collector.addField(getField("site-anr-practices"), "sites", anr.uuid);

    // Missing options
    const restoration = await FormQuestionFactory.section(section).create({
      inputType: "select-image",
      linkedFieldKey: "site-restoration-strategy"
    });
    collector.addField(getField("site-restoration-strategy"), "sites", restoration.uuid);

    const months = await FormQuestionFactory.section(section).create({
      inputType: "select",
      optionsList: "months",
      linkedFieldKey: "org-fin_start_month"
    });
    collector.addField(getField("org-fin_start_month"), "organisations", months.uuid);

    collector.addField(getField("site-start-date"), "sites", "five");

    const site = await SiteFactory.create({
      landscapeCommunityContribution: faker.lorem.paragraph(2),
      anrPractices: [options[0].slug as string, options[2].slug as string],
      restorationStrategy: ["fake-restoration-slug"],
      startDate: faker.date.past()
    });
    const nursery = await NurseryFactory.create();
    const org = await OrganisationFactory.create({
      finStartMonth: 3
    });
    await harness.expectAnswers(
      { sites: site, nurseries: nursery, organisations: org },
      {
        one: site.name,
        two: nursery.name,
        four: site.landscapeCommunityContribution,
        [anr.uuid]: [options[0].slug, options[2].slug],
        [months.uuid]: 3,
        [restoration.uuid]: ["fake-restoration-slug"],
        five: site.startDate
      }
    );

    await harness.expectAnswers(
      { sites: site, nurseries: nursery, organisations: org },
      {
        one: site.name,
        two: nursery.name,
        four: site.landscapeCommunityContribution,
        [anr.uuid]: [options[0].label, options[2].label],
        [months.uuid]: ["March"],
        [restoration.uuid]: ["fake-restoration-slug"],
        five: DateTime.fromJSDate(site.startDate as Date).toFormat("yyyy-MM-dd HH:mm:ss")
      },
      { forExport: true }
    );
  });

  it("collects trackingDescription virtual fields", async () => {
    collector.addField(getField("pro-rep-other-workdays-description"), "projectReports", "one");

    const projectReport = await ProjectReportFactory.create();
    // Unrelated demos (one wrong type, one wrong collection)
    await TrackingFactory.projectReport(projectReport).create({
      type: "workdays",
      collection: "volunteer-project-management",
      description: faker.lorem.paragraph()
    });
    await TrackingFactory.projectReport(projectReport).create({
      type: "jobs",
      collection: "paid-other-activities",
      description: faker.lorem.paragraph()
    });
    const demo = await TrackingFactory.projectReport(projectReport).create({
      type: "workdays",
      collection: "paid-other-activities",
      description: faker.lorem.paragraph()
    });

    await harness.expectAnswers({ projectReports: projectReport }, { one: demo.description });
    await harness.expectAnswers({ projectReports: projectReport }, { one: demo.description }, { forExport: true });
  });

  it("collects demographics aggregate virtual fields", async () => {
    collector.addField(getField("pro-pit-volunteers-count"), "projectPitches", "one");
    collector.addField(getField("pro-pit-indirect-beneficiaries-count"), "projectPitches", "two");

    const pitch = await ProjectPitchFactory.create();
    const volDemo = await TrackingFactory.projectPitch(pitch).create({
      type: "volunteers",
      collection: "volunteer"
    });
    // for collection, only gender counts
    await TrackingEntryFactory.gender(volDemo, "unknown").create({ amount: 10 });
    const beneDemo = await TrackingFactory.projectPitch(pitch).create({
      type: "indirect-beneficiaries",
      collection: "indirect"
    });
    await TrackingEntryFactory.gender(beneDemo, "unknown").create({ amount: 20 });

    await harness.expectAnswers({ projectPitches: pitch }, { one: 10, two: 20 });
    await harness.expectAnswers({ projectPitches: pitch }, { one: 10, two: 20 }, { forExport: true });
  });

  it("throws in collect if an invalid virtual config is found", async () => {
    const virtual = {
      type: "foo",
      demographicsType: "workdays",
      collection: "paid-other-activities"
    } as unknown as VirtualTrackingAggregate;
    collector.addField({ virtual, label: "", inputType: "long-text", exportHeading: "" }, "projectReports", "one");

    await expect(harness.getAnswers({ projectReports: new ProjectReport() })).rejects.toThrow(
      "Unrecognized virtual props type: foo"
    );
  });

  it("syncs property fields", async () => {
    const site = await SiteFactory.create();
    const question = await FormQuestionFactory.section().create({
      inputType: "text",
      linkedFieldKey: "site-history"
    });

    await collector.syncField(site, question, getField("site-history"), {
      [question.uuid]: "site history"
    });
    expect(site.history).toBe("site history");
  });

  it("clears date property fields when the answer is an empty string", async () => {
    const project = await ProjectFactory.create({ plantingStartDate: new Date("2029-09-09") });
    const question = await FormQuestionFactory.section().create({
      inputType: "date",
      linkedFieldKey: "pro-plant_start_dte"
    });

    await collector.syncField(project, question, getField("pro-plant_start_dte"), {
      [question.uuid]: ""
    });
    await project.save();
    await project.reload();

    expect(project.plantingStartDate).toBeNull();
  });

  it("stores a single value for a multi-choice JSON field as an array", async () => {
    const project = await ProjectFactory.create({ level0Project: null });
    const question = await FormQuestionFactory.section().create({
      inputType: "select",
      linkedFieldKey: "pro-level-0-project"
    });

    await collector.syncField(project, question, getField("pro-level-0-project"), { [question.uuid]: "IND" });
    await project.save();
    await project.reload();

    expect(project.level0Project).toEqual(["IND"]);
  });

  it("leaves array and empty answers for a multi-choice JSON field unwrapped", async () => {
    const project = await ProjectFactory.create({ level0Project: ["IND"] });
    const question = await FormQuestionFactory.section().create({
      inputType: "select",
      linkedFieldKey: "pro-level-0-project"
    });
    const field = getField("pro-level-0-project");

    await collector.syncField(project, question, field, { [question.uuid]: ["KEN", "UGA"] });
    expect(project.level0Project).toEqual(["KEN", "UGA"]);

    await collector.syncField(project, question, field, { [question.uuid]: "" });
    expect(project.level0Project).toBeNull();
  });

  it("does not wrap multi-choice answers for a non-JSON column", async () => {
    const project = await ProjectFactory.create();
    const question = await FormQuestionFactory.section().create({
      inputType: "select-image",
      linkedFieldKey: "pro-sdgs-impacted"
    });

    await collector.syncField(project, question, getField("pro-sdgs-impacted"), { [question.uuid]: "sdg-1" });

    expect(project.sdgsImpacted).toBe("sdg-1");
  });

  it("normalizes planting status answers to completed", async () => {
    const report = await ProjectReportFactory.create({ plantingStatus: null });
    const question = await FormQuestionFactory.section().create({
      inputType: "select",
      linkedFieldKey: "pro-rep-planting-status"
    });

    await collector.syncField(report, question, getField("pro-rep-planting-status"), {
      [question.uuid]: "Yes"
    });

    expect(report.plantingStatus).toBe("completed");
  });

  it("normalizes boolean planting status answers to completed", async () => {
    const report = await ProjectReportFactory.create({ plantingStatus: null });
    const question = await FormQuestionFactory.section().create({
      inputType: "select",
      linkedFieldKey: "pro-rep-planting-status"
    });

    await collector.syncField(report, question, getField("pro-rep-planting-status"), {
      [question.uuid]: true
    });

    expect(report.plantingStatus).toBe("completed");
  });

  it("clears planting status for negative answers", async () => {
    const report = await ProjectReportFactory.create({ plantingStatus: "in-progress" });
    const question = await FormQuestionFactory.section().create({
      inputType: "select",
      linkedFieldKey: "pro-rep-planting-status"
    });

    await collector.syncField(report, question, getField("pro-rep-planting-status"), {
      [question.uuid]: "No"
    });

    expect(report.plantingStatus).toBeNull();
  });

  it("stores community progress independently from landscapeCommunityContribution", async () => {
    const report = await ProjectReportFactory.create({
      plantingStatus: null,
      landscapeCommunityContribution: "trees and hectares progress"
    });
    const question = await FormQuestionFactory.section().create({
      inputType: "long-text",
      linkedFieldKey: "pro-rep-community-progress"
    });

    await collector.syncField(report, question, getField("pro-rep-community-progress"), {
      [question.uuid]: "Some progress text"
    });

    expect(report.communityProgress).toBe("Some progress text");
    expect(report.landscapeCommunityContribution).toBe("trees and hectares progress");
  });

  it("sets plantingStatus completed when completed answer arrives through community progress", async () => {
    const report = await ProjectReportFactory.create({
      plantingStatus: null,
      landscapeCommunityContribution: "existing value"
    });
    const question = await FormQuestionFactory.section().create({
      inputType: "long-text",
      linkedFieldKey: "pro-rep-community-progress"
    });

    await collector.syncField(report, question, getField("pro-rep-community-progress"), {
      [question.uuid]: "completed"
    });

    expect(report.plantingStatus).toBe("completed");
    expect(report.landscapeCommunityContribution).toBe("existing value");
  });

  describe("trackingAggregate sync", () => {
    let pitch: ProjectPitch;
    let question: FormQuestion;

    beforeEach(async () => {
      pitch = await ProjectPitchFactory.create();
      question = await FormQuestionFactory.section().create({
        inputType: "number",
        linkedFieldKey: "pro-pit-volunteers-count"
      });
    });

    it("throws if the input is not a positive number", async () => {
      await expect(
        collector.syncField(pitch, question, getField("pro-pit-volunteers-count"), {
          [question.uuid]: "not a number"
        })
      ).rejects.toThrow("Invalid demographics aggregate value: [pro-pit-volunteers-count, not a number]");
      await expect(
        collector.syncField(pitch, question, getField("pro-pit-volunteers-count"), {
          [question.uuid]: -1
        })
      ).rejects.toThrow("Invalid demographics aggregate value: [pro-pit-volunteers-count, -1]");
    });

    it("throws if the demographic already has entries from another input", async () => {
      const demo = await TrackingFactory.projectPitch(pitch).create({
        type: "volunteers",
        collection: "volunteer"
      });
      await TrackingEntryFactory.gender(demo, "male").create({ amount: 10 });
      await TrackingEntryFactory.gender(demo, "female").create({ amount: 10 });
      await TrackingEntryFactory.age(demo, "youth").create({ amount: 5 });
      await expect(
        collector.syncField(pitch, question, getField("pro-pit-volunteers-count"), {
          [question.uuid]: 15
        })
      ).rejects.toThrow(
        "Illegal attempt to update complicated demographics through aggregate accessor. [pro-pit-volunteers-count]"
      );
    });

    it("unhides a hidden demographic", async () => {
      const demo = await TrackingFactory.projectPitch(pitch).create({
        type: "volunteers",
        collection: "volunteer",
        hidden: true
      });
      await TrackingEntryFactory.gender(demo, "unknown").create({ amount: 10 });
      await TrackingEntryFactory.age(demo, "unknown").create({ amount: 10 });
      await collector.syncField(pitch, question, getField("pro-pit-volunteers-count"), {
        [question.uuid]: 15
      });
      expect((await demo.reload()).hidden).toBe(false);
    });

    it("updates an existing demographic's entries", async () => {
      const demo = await TrackingFactory.projectPitch(pitch).create({
        type: "volunteers",
        collection: "volunteer"
      });
      const gender = await TrackingEntryFactory.gender(demo, "unknown").create({ amount: 10 });
      const age = await TrackingEntryFactory.age(demo, "unknown").create({ amount: 10 });
      await collector.syncField(pitch, question, getField("pro-pit-volunteers-count"), {
        [question.uuid]: 15
      });
      expect((await gender.reload()).amount).toBe(15);
      expect((await age.reload()).amount).toBe(15);
    });

    it("creates a demographic if one does not exist", async () => {
      await collector.syncField(pitch, question, getField("pro-pit-volunteers-count"), {
        [question.uuid]: 15
      });
      const demo = await Tracking.for(pitch).type("volunteers").collection("volunteer").findOne();
      const entries = demo == null ? [] : await TrackingEntry.tracking(demo.id).findAll();
      expect(entries.length).toBe(2);
      expect(entries).toContainEqual(expect.objectContaining({ type: "gender", subtype: "unknown", amount: 15 }));
      expect(entries).toContainEqual(expect.objectContaining({ type: "age", subtype: "unknown", amount: 15 }));
    });

    it("destroys demographics if the value is null", async () => {
      const demo = await TrackingFactory.projectPitch(pitch).create({
        type: "volunteers",
        collection: "volunteer"
      });
      const gender = await TrackingEntryFactory.gender(demo, "unknown").create({ amount: 10 });
      const age = await TrackingEntryFactory.age(demo, "unknown").create({ amount: 10 });
      await collector.syncField(pitch, question, getField("pro-pit-volunteers-count"), {
        [question.uuid]: null
      });
      expect((await demo.reload({ paranoid: false })).deletedAt).not.toBeNull();
      expect((await gender.reload({ paranoid: false })).deletedAt).not.toBeNull();
      expect((await age.reload({ paranoid: false })).deletedAt).not.toBeNull();
    });
  });

  describe("trackingDescription sync", () => {
    let report: ProjectReport;
    let question: FormQuestion;

    beforeEach(async () => {
      report = await ProjectReportFactory.create();
      question = await FormQuestionFactory.section().create({
        inputType: "number",
        linkedFieldKey: "pro-rep-other-workdays-description"
      });
    });

    it("throws if the input is not a string", async () => {
      await expect(
        collector.syncField(report, question, getField("pro-rep-other-workdays-description"), {
          [question.uuid]: 15
        })
      ).rejects.toThrow("Invalid demographics description: [pro-rep-other-workdays-description, 15]");
    });

    it("creates demographics if they don't exists", async () => {
      await collector.syncField(report, question, getField("pro-rep-other-workdays-description"), {
        [question.uuid]: "description"
      });
      const demographics = await Tracking.for(report).type("workdays").findAll();
      expect(demographics.length).toBe(2);
      expect(demographics).toContainEqual(
        expect.objectContaining({ collection: "paid-other-activities", description: "description" })
      );
      expect(demographics).toContainEqual(
        expect.objectContaining({ collection: "volunteer-other-activities", description: "description" })
      );
    });

    it("updates existing demographics", async () => {
      const paid = await TrackingFactory.projectReportWorkday(report).create({
        collection: "paid-other-activities",
        description: "old description"
      });
      await collector.syncField(report, question, getField("pro-rep-other-workdays-description"), {
        [question.uuid]: "new description"
      });
      const demographics = await Tracking.for(report).type("workdays").findAll();
      expect(demographics.length).toBe(2);
      expect(demographics).toContainEqual(
        expect.objectContaining({ id: paid.id, collection: "paid-other-activities", description: "new description" })
      );
      expect(demographics).toContainEqual(
        expect.objectContaining({ collection: "volunteer-other-activities", description: "new description" })
      );
    });

    it("handles a null value", async () => {
      const paid = await TrackingFactory.projectReportWorkday(report).create({
        collection: "paid-other-activities",
        description: "old description"
      });
      await collector.syncField(report, question, getField("pro-rep-other-workdays-description"), {
        [question.uuid]: null
      });
      const demographics = await Tracking.for(report).type("workdays").findAll();
      expect(demographics.length).toBe(1);
      expect(demographics).toContainEqual(
        expect.objectContaining({ id: paid.id, collection: "paid-other-activities", description: null })
      );
    });
  });
});
