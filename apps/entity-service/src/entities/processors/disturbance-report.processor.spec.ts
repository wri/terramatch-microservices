import { DisturbanceReport } from "@terramatch-microservices/database/entities";
import { DeepMocked } from "@golevelup/ts-jest";
import { EntitiesService } from "../entities.service";
import { reverse, sortBy } from "lodash";
import { EntityQueryDto } from "../dto/entity-query.dto";
import {
  DisturbanceReportEntryFactory,
  DisturbanceReportFactory,
  MediaFactory,
  OrganisationFactory,
  ProjectFactory,
  ProjectUserFactory
} from "@terramatch-microservices/database/factories";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { DisturbanceReportProcessor } from "./disturbance-report.processor";
import { PolicyService } from "@terramatch-microservices/common";
import { mockEntityService } from "./entity.processor.spec";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { MediaService } from "@terramatch-microservices/common/media/media.service";
import { setMockedPermissions } from "@terramatch-microservices/common/util/testing";
import { Response } from "express";

describe("DisturbanceReportProcessor", () => {
  let processor: DisturbanceReportProcessor;
  let policyService: PolicyService;
  let csvExportService: DeepMocked<CsvExportService>;
  let mediaService: DeepMocked<MediaService>;

  beforeEach(async () => {
    await DisturbanceReport.truncate();

    const module = await mockEntityService();
    policyService = module.get(PolicyService);
    csvExportService = module.get(CsvExportService);
    mediaService = module.get(MediaService);
    processor = module.get(EntitiesService).createEntityProcessor("disturbanceReports") as DisturbanceReportProcessor;
  });

  afterEach(async () => {
    jest.resetAllMocks();
  });

  describe("findOne", () => {
    it("should return a disturbance report with associations", async () => {
      const project = await ProjectFactory.create();
      const disturbanceReport = await DisturbanceReportFactory.create({ projectId: project.id });

      const result = await processor.findOne(disturbanceReport.uuid);

      expect(result).toBeDefined();
      expect(result?.id).toBe(disturbanceReport.id);
      expect(result?.project).toBeDefined();
      expect(result?.project?.id).toBe(project.id);
      expect(result?.project?.uuid).toBe(project.uuid);
      expect(result?.project?.name).toBe(project.name);
    });

    it("should return null for non-existent uuid", async () => {
      const result = await processor.findOne("non-existent-uuid");
      expect(result).toBeNull();
    });
  });

  describe("findMany", () => {
    async function expectDisturbanceReports(
      expected: DisturbanceReport[],
      query: Omit<EntityQueryDto, "field" | "direction" | "size" | "number">,
      {
        permissions = [],
        sortField = "id",
        sortUp = true,
        total = expected.length
      }: { permissions?: string[]; sortField?: string; sortUp?: boolean; total?: number } = {}
    ) {
      setMockedPermissions(...permissions);
      const { models, paginationTotal } = await processor.findMany(query as EntityQueryDto);
      expect(models.length).toBe(expected.length);
      expect(paginationTotal).toBe(total);

      const sorted = sortBy(expected, sortField);
      if (!sortUp) reverse(sorted);
      expect(models.map(({ id }) => id)).toEqual(sorted.map(({ id }) => id));
    }

    it("should filter by status", async () => {
      const project = await ProjectFactory.create();
      const approvedReports = await DisturbanceReportFactory.createMany(2, {
        projectId: project.id,
        status: "approved"
      });
      await DisturbanceReportFactory.createMany(3, {
        projectId: project.id,
        status: "draft"
      });

      await expectDisturbanceReports(approvedReports, { status: "approved" });
    });

    it("should filter by projectUuid", async () => {
      const project1 = await ProjectFactory.create();
      const project2 = await ProjectFactory.create();

      const reports1 = await DisturbanceReportFactory.createMany(2, { projectId: project1.id });
      await DisturbanceReportFactory.createMany(3, { projectId: project2.id });

      await expectDisturbanceReports(reports1, { projectUuid: project1.uuid });
    });

    it("should search by project name", async () => {
      const project = await ProjectFactory.create({ name: "Test Project" });
      const disturbanceReports = await DisturbanceReportFactory.createMany(2, { projectId: project.id });
      await DisturbanceReportFactory.createMany(3);

      await expectDisturbanceReports(disturbanceReports, { search: "Test Project" });
    });

    it("should search by title", async () => {
      const disturbanceReport = await DisturbanceReportFactory.create({ title: "Special Report Title" });
      await DisturbanceReportFactory.createMany(3);

      await expectDisturbanceReports([disturbanceReport], { search: "Special Report Title" });
    });

    it("should sort by valid fields", async () => {
      const project = await ProjectFactory.create();
      const disturbanceReports = await DisturbanceReportFactory.createMany(3, { projectId: project.id });

      await expectDisturbanceReports(disturbanceReports, { sort: { field: "createdAt", direction: "ASC" } });
      await expectDisturbanceReports(disturbanceReports, { sort: { field: "status", direction: "DESC" } });
    });

    it("should sort by project name", async () => {
      const project = await ProjectFactory.create({ name: "A Project" });
      const disturbanceReports = await DisturbanceReportFactory.createMany(3, { projectId: project.id });

      await expectDisturbanceReports(disturbanceReports, { sort: { field: "projectName", direction: "ASC" } });
    });

    it("should returns managed project reports", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({
        userId: policyService.userId,
        projectId: project.id,
        isManaging: true
      });
      await ProjectFactory.create();
      const projectReports = await DisturbanceReportFactory.createMany(3, { projectId: project.id });
      await DisturbanceReportFactory.createMany(5);
      await expectDisturbanceReports(projectReports, {}, { permissions: ["projects-manage"] });
    });

    it("should returns framework disturbance reports", async () => {
      const disturbanceReports = await DisturbanceReportFactory.createMany(3, { frameworkKey: "hbf" });
      await DisturbanceReportFactory.createMany(3, { frameworkKey: "ppc" });
      for (const p of await DisturbanceReportFactory.createMany(3, { frameworkKey: "terrafund-non-profits" })) {
        disturbanceReports.push(p);
      }

      await expectDisturbanceReports(
        disturbanceReports,
        {},
        { permissions: ["framework-hbf", "framework-terrafund-non-profits"] }
      );
    });

    it("should returns own project disturbance reports", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: policyService.userId, projectId: project.id });
      const ownProjectReports = await DisturbanceReportFactory.createMany(3, { projectId: project.id });
      await DisturbanceReportFactory.createMany(5);

      await expectDisturbanceReports(ownProjectReports, {}, { permissions: ["manage-own"] });
    });

    it("should filter by framework key when user has framework permissions", async () => {
      const ppcReports = await DisturbanceReportFactory.createMany(2, { frameworkKey: "ppc" });
      await DisturbanceReportFactory.createMany(3, { frameworkKey: "terrafund-non-profits" });

      await expectDisturbanceReports(ppcReports, {}, { permissions: ["framework-ppc"] });
    });

    it("should throw error for invalid sort field", async () => {
      await expect(processor.findMany({ sort: { field: "invalidField", direction: "ASC" } })).rejects.toThrow(
        BadRequestException
      );
    });
  });

  describe("getFullDto", () => {
    it.each(["terrafund-cohort-2", "terrafund-landscapes", null])(
      "includes project cohort %s only on the full DTO",
      async cohort => {
        const project = await ProjectFactory.create({ cohort });
        const { uuid } = await DisturbanceReportFactory.create({ projectId: project.id });
        const entity = await processor.findOne(uuid);
        if (entity == null) throw new Error("Expected DisturbanceReport");

        expect((await processor.getFullDto(entity)).dto).toHaveProperty("cohort", cohort);
        expect((await processor.getLightDto(entity)).dto).not.toHaveProperty("cohort");
      }
    );

    it("should return full DTO with entries and extracted fields", async () => {
      const project = await ProjectFactory.create();
      const disturbanceReport = await DisturbanceReportFactory.create({ projectId: project.id });

      // Create entries
      await DisturbanceReportEntryFactory.report(disturbanceReport).create({
        name: "intensity",
        value: "high",
        inputType: "select"
      });
      await DisturbanceReportEntryFactory.report(disturbanceReport).create({
        name: "disturbance-start-date",
        value: "2023-12-01",
        inputType: "date"
      });

      await disturbanceReport.reload({ include: [{ association: "project" }] });

      const result = await processor.getFullDto(disturbanceReport);

      expect(result.id).toBe(disturbanceReport.uuid);
      expect(result.dto).toBeDefined();
      expect(result.dto.entries).toHaveLength(2);
      expect(result.dto.intensity).toBe("high");
      expect(result.dto.disturbanceStartDate).toEqual(new Date("2023-12-01"));
    });

    it("should handle missing entry values", async () => {
      const project = await ProjectFactory.create();
      const disturbanceReport = await DisturbanceReportFactory.create({ projectId: project.id });

      // Create entry without intensity
      await DisturbanceReportEntryFactory.report(disturbanceReport).create({
        name: "other-field",
        value: "some-value",
        inputType: "text"
      });

      await disturbanceReport.reload({ include: [{ association: "project" }] });

      const result = await processor.getFullDto(disturbanceReport);

      expect(result.id).toBe(disturbanceReport.uuid);
      expect(result.dto).toBeDefined();
      expect(result.dto.entries).toHaveLength(1);
      expect(result.dto.intensity).toBeNull();
      expect(result.dto.disturbanceStartDate).toBeNull();
    });
  });

  describe("getLightDto", () => {
    it("should return light DTO with entries and extracted fields", async () => {
      const project = await ProjectFactory.create();
      const disturbanceReport = await DisturbanceReportFactory.create({ projectId: project.id });

      // Create entries
      await DisturbanceReportEntryFactory.report(disturbanceReport).create({
        name: "intensity",
        value: "medium",
        inputType: "select"
      });
      await DisturbanceReportEntryFactory.report(disturbanceReport).create({
        name: "disturbance-start-date",
        value: "2023-11-15",
        inputType: "date"
      });

      await disturbanceReport.reload({ include: [{ association: "project" }] });

      const result = await processor.getLightDto(disturbanceReport);

      expect(result.id).toBe(disturbanceReport.uuid);
      expect(result.dto).toBeDefined();
      expect(result.dto.entries).toHaveLength(2);
      expect(result.dto.intensity).toBe("medium");
      expect(result.dto.disturbanceStartDate).toEqual(new Date("2023-11-15"));
    });

    it("should handle missing entry values in light DTO", async () => {
      const project = await ProjectFactory.create();
      const disturbanceReport = await DisturbanceReportFactory.create({ projectId: project.id });

      // No entries created

      await disturbanceReport.reload({ include: [{ association: "project" }] });

      const result = await processor.getLightDto(disturbanceReport);

      expect(result.id).toBe(disturbanceReport.uuid);
      expect(result.dto).toBeDefined();
      expect(result.dto.entries).toHaveLength(0);
      expect(result.dto.intensity).toBeNull();
      expect(result.dto.disturbanceStartDate).toBeNull();
    });
  });

  describe("getDisturbanceReportEntries", () => {
    it("should return entries for a disturbance report", async () => {
      const project = await ProjectFactory.create();
      const disturbanceReport = await DisturbanceReportFactory.create({ projectId: project.id });

      // Create multiple entries
      await DisturbanceReportEntryFactory.report(disturbanceReport).create({
        name: "intensity",
        value: "low",
        inputType: "select"
      });
      await DisturbanceReportEntryFactory.report(disturbanceReport).create({
        name: "disturbance-start-date",
        value: "2023-10-01",
        inputType: "date"
      });

      const entries = await processor.getDisturbanceReportEntries(disturbanceReport);
      expect(entries).toHaveLength(2);

      const intensity = entries.find(({ name }) => name === "intensity");
      expect(intensity?.value).toBe("low");
      const date = entries.find(({ name }) => name === "disturbance-start-date");
      expect(date?.value).toBe("2023-10-01");
    });

    it("should return empty array when no entries exist", async () => {
      const project = await ProjectFactory.create();
      const disturbanceReport = await DisturbanceReportFactory.create({ projectId: project.id });

      const entries = await processor.getDisturbanceReportEntries(disturbanceReport);

      expect(entries).toHaveLength(0);
    });
  });

  describe("export", () => {
    it("throws if the report is not found", async () => {
      await expect(processor.export("fake-uuid", {} as Response)).rejects.toThrow(NotFoundException);
    });

    it("calls writeCsv with report data", async () => {
      const disturbanceReport = await DisturbanceReportFactory.create({ frameworkKey: "ppc" });
      const intensity = await DisturbanceReportEntryFactory.report(disturbanceReport).create({
        name: "intensity",
        value: "low",
        inputType: "select"
      });
      const media = await MediaFactory.disturbanceReport(disturbanceReport).create({ collectionName: "media" });

      const addRow = jest.fn();
      csvExportService.writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      mediaService.getUrl.mockReturnValue("media-url");
      setMockedPermissions("framework-ppc");

      await processor.export(disturbanceReport.uuid, {} as Response);

      expect(addRow).toHaveBeenCalledTimes(1);
      expect(addRow).toHaveBeenCalledWith(
        expect.objectContaining({ uuid: disturbanceReport.uuid }),
        expect.objectContaining({
          intensity: [intensity.value],
          mediaFiles: [`media-url (${media.name})`]
        })
      );
    });
  });

  describe("exportAll", () => {
    it("writes all reports to the CSV", async () => {
      await DisturbanceReport.truncate();
      const disturbanceReport = [
        await DisturbanceReportFactory.create({ frameworkKey: "ppc" }),
        await DisturbanceReportFactory.create({ frameworkKey: "ppc" })
      ];

      const intensity = await DisturbanceReportEntryFactory.report(disturbanceReport[0]).create({
        name: "intensity",
        value: "low",
        inputType: "select"
      });
      const disturbanceStartDate = await DisturbanceReportEntryFactory.report(disturbanceReport[0]).create({
        name: "disturbance-start-date",
        value: "2023-10-01",
        inputType: "date"
      });
      const disturbanceEndDate = await DisturbanceReportEntryFactory.report(disturbanceReport[0]).create({
        name: "disturbance-end-date",
        value: "2023-10-01",
        inputType: "date"
      });
      await DisturbanceReportEntryFactory.report(disturbanceReport[1]).create({
        name: "site-affected",
        value: JSON.stringify([{ siteName: "Alderaan" }, { siteName: "Tatooine" }]),
        inputType: "disturbanceAffectedSite"
      });
      await DisturbanceReportEntryFactory.report(disturbanceReport[1]).create({
        name: "polygon-affected",
        value: JSON.stringify([{}, [{ polyName: "Poly1" }], [{ polyName: "Poly2" }, { polyName: "Poly3" }]]),
        inputType: "disturbanceAffectedPolygon"
      });
      await DisturbanceReportEntryFactory.report(disturbanceReport[1]).create({
        name: "nursery-affected",
        value: JSON.stringify([{ nurseryName: "Nursery1" }, { nurseryName: "Nursery2" }]),
        inputType: "disturbanceAffectedNursery"
      });

      const media = [
        await MediaFactory.disturbanceReport(disturbanceReport[1]).create({ collectionName: "media" }),
        await MediaFactory.disturbanceReport(disturbanceReport[1]).create({ collectionName: "media" })
      ];

      const addRow = jest.fn();
      csvExportService.writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      mediaService.getUrl.mockReturnValue("media-url");
      setMockedPermissions("framework-ppc");
      await processor.exportAll();

      expect(addRow).toHaveBeenCalledTimes(2);
      expect(addRow).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ uuid: disturbanceReport[0].uuid }),
        expect.objectContaining({
          disturbanceStartDate: [disturbanceStartDate.value],
          disturbanceEndDate: [disturbanceEndDate.value],
          intensity: [intensity.value]
        })
      );
      expect(addRow).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ uuid: disturbanceReport[1].uuid }),
        expect.objectContaining({
          mediaFiles: [`media-url (${media[0].name})`, `media-url (${media[1].name})`],
          siteAffected: ["Alderaan; Tatooine"],
          polygonAffected: ["Poly1; Poly2; Poly3"],
          nurseryAffected: ["Nursery1; Nursery2"]
        })
      );
    });

    it("writes only the selected disturbance reports to the CSV", async () => {
      await DisturbanceReport.truncate();
      const reports = [
        await DisturbanceReportFactory.create({ frameworkKey: "ppc" }),
        await DisturbanceReportFactory.create({ frameworkKey: "ppc" }),
        await DisturbanceReportFactory.create({ frameworkKey: "ppc" })
      ];

      const addRow = jest.fn();
      csvExportService.writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      setMockedPermissions("framework-ppc");
      await processor.exportAll({ uuids: [reports[0].uuid, reports[2].uuid] });

      expect(addRow).toHaveBeenCalledTimes(2);
      expect(addRow.mock.calls.map(([report]) => (report as DisturbanceReport).uuid).sort()).toEqual(
        [reports[0].uuid, reports[2].uuid].sort()
      );
    });

    it("writes only the reports for the given framework to the CSV", async () => {
      await DisturbanceReport.truncate();
      const ppcReports = await DisturbanceReportFactory.createMany(2, { frameworkKey: "ppc" });
      await DisturbanceReportFactory.createMany(2, { frameworkKey: "terrafund-non-profits" });

      const addRow = jest.fn();
      csvExportService.writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      setMockedPermissions("framework-ppc");
      await processor.exportAll({ frameworkKey: "ppc" });

      expect(addRow).toHaveBeenCalledTimes(2);
      expect(addRow.mock.calls.map(([report]) => (report as DisturbanceReport).uuid).sort()).toEqual(
        ppcReports.map(({ uuid }) => uuid).sort()
      );
    });
  });

  describe("create", () => {
    it("creates a disturbance report with started status", async () => {
      const project = await ProjectFactory.create({ cohort: "terrafund-cohort-2" });
      setMockedPermissions(`framework-${project.frameworkKey}`);

      const report = await processor.create({ parentUuid: project.uuid });

      expect(report.projectId).toBe(project.id);
      expect((await processor.getFullDto(report)).dto.cohort).toBe(project.cohort);
      expect(report.status).toBe("draft");
      expect(report.status).not.toBe("due");
    });

    it("throws if the project is not found", async () => {
      await expect(processor.create({ parentUuid: "fake-uuid" })).rejects.toThrow(BadRequestException);
    });
  });

  describe("fuzzySearchMatches", () => {
    it("suggests the report, project and organisation names containing the search", async () => {
      const organisation = await OrganisationFactory.create({ name: "Quasar Org" });
      const project = await ProjectFactory.create({ name: "Quasar Project", organisationId: organisation.id });
      await DisturbanceReportFactory.create({ projectId: project.id, title: "Quasar Report" });

      const names = async (term: string) => (await processor.fuzzySearchMatches(term)).map(({ name }) => name);
      expect(await names("quasar report")).toEqual(["Quasar Report"]);
      expect(await names("quasar project")).toEqual(["Quasar Project"]);
      expect(await names("quasar org")).toEqual(["Quasar Org"]);
    });

    it("limits the matches to the given project", async () => {
      const mine = await ProjectFactory.create();
      const theirs = await ProjectFactory.create();
      await DisturbanceReportFactory.create({ projectId: mine.id, title: "Quasar Mine" });
      await DisturbanceReportFactory.create({ projectId: theirs.id, title: "Quasar Theirs" });

      const matches = await processor.fuzzySearchMatches("quasar", mine.uuid);
      expect(matches.map(({ name }) => name)).toEqual(["Quasar Mine"]);
    });
  });
});
