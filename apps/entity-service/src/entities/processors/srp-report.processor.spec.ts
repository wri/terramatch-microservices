import { SrpReport } from "@terramatch-microservices/database/entities";
import { DeepMocked } from "@golevelup/ts-jest";
import { EntitiesService } from "../entities.service";
import { orderBy, reverse, sortBy } from "lodash";
import { EntityQueryDto } from "../dto/entity-query.dto";
import {
  FormFactory,
  OrganisationFactory,
  ProjectFactory,
  ProjectUserFactory,
  SrpReportFactory
} from "@terramatch-microservices/database/factories";
import { BadRequestException } from "@nestjs/common/exceptions/bad-request.exception";
import { SrpReportProcessor } from "./srp-report.processor";
import { PolicyService } from "@terramatch-microservices/common";
import { expectExportAllFiltersManaged, expectExportAllFiltersOwn, mockEntityService } from "./entity.processor.spec";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { setMockedPermissions } from "@terramatch-microservices/common/util/testing";
import { TestingModule } from "@nestjs/testing";
import { Response } from "express";
import { NotFoundException } from "@nestjs/common";
import { Op } from "sequelize";

describe("SrpReportProcessor", () => {
  let module: TestingModule;
  let processor: SrpReportProcessor;

  const policyService = () => module.get(PolicyService);
  const csvExportService = (): DeepMocked<CsvExportService> => module.get(CsvExportService);
  const entitiesService = () => module.get(EntitiesService);

  beforeEach(async () => {
    await SrpReport.truncate();

    module = await mockEntityService();
    processor = module.get(EntitiesService).createEntityProcessor("srpReports") as SrpReportProcessor;
  });

  afterEach(async () => {
    jest.resetAllMocks();
  });

  describe("findOne", () => {
    it("should return a srp report with associations", async () => {
      const project = await ProjectFactory.create();
      const srpReport = await SrpReportFactory.create({ projectId: project.id });

      const result = await processor.findOne(srpReport.uuid);

      expect(result).toBeDefined();
      expect(result?.id).toBe(srpReport.id);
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
    async function expectSrpReports(
      expected: SrpReport[],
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
      const approvedReports = await SrpReportFactory.createMany(2, {
        projectId: project.id,
        status: "approved"
      });
      await SrpReportFactory.createMany(3, {
        projectId: project.id,
        status: "draft"
      });

      await expectSrpReports(approvedReports, { status: "approved" });
    });

    it("should filter by projectUuid", async () => {
      const project1 = await ProjectFactory.create();
      const project2 = await ProjectFactory.create();

      const reports1 = await SrpReportFactory.createMany(2, { projectId: project1.id });
      await SrpReportFactory.createMany(3, { projectId: project2.id });

      await expectSrpReports(reports1, { projectUuid: project1.uuid });
    });

    it("should search by project name", async () => {
      const project = await ProjectFactory.create({ name: "Test Project" });
      const disturbanceReports = await SrpReportFactory.createMany(2, { projectId: project.id });
      await SrpReportFactory.createMany(3);

      await expectSrpReports(disturbanceReports, { search: "Test Project" });
    });

    it("should search by title", async () => {
      const srpReport = await SrpReportFactory.create({ title: "Special Report Title" });
      await SrpReportFactory.createMany(3);

      await expectSrpReports([srpReport], { search: "Special Report Title" });
    });

    it("should sort by valid fields", async () => {
      const project = await ProjectFactory.create();
      const srpReports = await SrpReportFactory.createMany(3, { projectId: project.id });

      await expectSrpReports(srpReports, { sort: { field: "createdAt", direction: "ASC" } });
      await expectSrpReports(srpReports, { sort: { field: "status", direction: "DESC" } });
    });

    it("should sort by project name", async () => {
      const project = await ProjectFactory.create({ name: "A Project" });
      const srpReports = await SrpReportFactory.createMany(3, { projectId: project.id });

      await expectSrpReports(srpReports, { sort: { field: "projectName", direction: "ASC" } });
    });

    it("should returns managed project reports", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({
        userId: policyService().userId,
        projectId: project.id,
        isManaging: true
      });
      await ProjectFactory.create();
      const projectReports = await SrpReportFactory.createMany(3, { projectId: project.id });
      await SrpReportFactory.createMany(5);
      await expectSrpReports(projectReports, {}, { permissions: ["projects-manage"] });
    });

    it("should returns framework disturbance reports", async () => {
      const srpReports = await SrpReportFactory.createMany(3, { frameworkKey: "hbf" });
      await SrpReportFactory.createMany(3, { frameworkKey: "ppc" });
      for (const p of await SrpReportFactory.createMany(3, { frameworkKey: "terrafund-non-profits" })) {
        srpReports.push(p);
      }

      await expectSrpReports(srpReports, {}, { permissions: ["framework-hbf", "framework-terrafund-non-profits"] });
    });

    it("should returns own project disturbance reports", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: project.id });
      const ownProjectReports = await SrpReportFactory.createMany(3, { projectId: project.id });
      await SrpReportFactory.createMany(5);

      await expectSrpReports(ownProjectReports, {}, { permissions: ["manage-own"] });
    });

    it("should filter by framework key when user has framework permissions", async () => {
      const ppcReports = await SrpReportFactory.createMany(2, { frameworkKey: "ppc" });
      await SrpReportFactory.createMany(3, { frameworkKey: "terrafund-non-profits" });

      await expectSrpReports(ppcReports, {}, { permissions: ["framework-ppc"] });
    });

    it("should throw error for invalid sort field", async () => {
      await expect(processor.findMany({ sort: { field: "invalidField", direction: "ASC" } })).rejects.toThrow(
        BadRequestException
      );
    });
  });

  describe("getFullDto", () => {
    it("uses the parent project framework when the SRP report has no key", async () => {
      const project = await ProjectFactory.create({ frameworkKey: "ppc" });
      const { uuid } = await SrpReportFactory.create({ projectId: project.id, frameworkKey: null });
      const entity = await processor.findOne(uuid);
      if (entity == null) throw new Error("Expected SrpReport");
      expect((await processor.getFullDto(entity)).dto).toHaveProperty("analyticsFrameworkKey", "ppc");
    });

    it.each(["terrafund-cohort-2", "terrafund-landscapes", null])(
      "includes project cohort %s only on the full DTO",
      async cohort => {
        const project = await ProjectFactory.create({ cohort });
        const { uuid } = await SrpReportFactory.create({ projectId: project.id });
        const entity = await processor.findOne(uuid);
        if (entity == null) throw new Error("Expected SrpReport");

        expect((await processor.getFullDto(entity)).dto).toHaveProperty("cohort", cohort);
        expect((await processor.getLightDto(entity)).dto).not.toHaveProperty("cohort");
      }
    );

    it("should return full DTO with entries and extracted fields", async () => {
      const project = await ProjectFactory.create();
      const { uuid } = await SrpReportFactory.create({ projectId: project.id });
      const srpReport = await processor.findOne(uuid);
      if (srpReport == null) {
        throw new Error("SrpReport not found");
      }

      const result = await processor.getFullDto(srpReport);

      expect(result.id).toBe(uuid);
      expect(result.dto).toBeDefined();
    });
  });

  describe("getLightDto", () => {
    it("should return light DTO with entries and extracted fields", async () => {
      const project = await ProjectFactory.create();
      const srpReport = await SrpReportFactory.create({ projectId: project.id });

      await srpReport.reload({ include: [{ association: "project" }] });

      const result = await processor.getLightDto(srpReport);

      expect(result.id).toBe(srpReport.uuid);
      expect(result.dto).toBeDefined();
    });
  });

  describe("export", () => {
    it("throws if the report is not found", async () => {
      await expect(processor.export("fake-uuid", {} as Response)).rejects.toThrow(NotFoundException);
    });

    it("calls entity export", async () => {
      const report = await SrpReportFactory.create();
      const exportSpy = jest.spyOn(entitiesService(), "entityExport").mockResolvedValue();
      await processor.export(report.uuid, {} as Response);
      expect(exportSpy).toHaveBeenCalledWith(
        "srpReports",
        expect.anything(),
        [expect.objectContaining({ uuid: report.uuid })],
        expect.anything()
      );
    });
  });

  describe("exportAll", () => {
    it("writes all reports to the CSV", async () => {
      setMockedPermissions("framework-ppc");
      await SrpReport.truncate();
      const projects = orderBy(await ProjectFactory.createMany(2, { frameworkKey: "ppc" }), "id");
      const reports = [
        await SrpReportFactory.create({ projectId: projects[0].id, frameworkKey: "ppc" }),
        await SrpReportFactory.create({ projectId: projects[1].id, frameworkKey: "ppc" })
      ];

      await FormFactory.create({ type: "srp-report" });

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll();

      expect(addRow).toHaveBeenCalledTimes(2);
      expect(addRow).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          uuid: reports[0].uuid,
          projectUuid: projects[0].uuid,
          projectName: projects[0].name
        }),
        expect.anything()
      );
      expect(addRow).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          uuid: reports[1].uuid,
          projectUuid: projects[1].uuid,
          projectName: projects[1].name
        }),
        expect.anything()
      );
    });

    it("exports only the selected SRP reports by uuids", async () => {
      await SrpReport.truncate();
      const project = await ProjectFactory.create({ frameworkKey: "ppc" });
      const reports = [
        await SrpReportFactory.create({ projectId: project.id, frameworkKey: "ppc" }),
        await SrpReportFactory.create({ projectId: project.id, frameworkKey: "ppc" })
      ];
      jest.spyOn(entitiesService(), "authorize").mockResolvedValue();
      const exportSpy = jest.spyOn(entitiesService(), "entityExport").mockResolvedValue();

      await processor.exportAll({ uuids: [reports[0].uuid] });

      expect(exportSpy).toHaveBeenCalledWith(
        "srpReports",
        expect.anything(),
        [expect.objectContaining({ uuid: reports[0].uuid })],
        expect.objectContaining({ ability: "read" })
      );
    });

    it("returns early when selected SRP report uuids match nothing", async () => {
      const exportSpy = jest.spyOn(entitiesService(), "entityExport").mockResolvedValue();
      await processor.exportAll({ uuids: ["00000000-0000-4000-8000-000000000000"] });
      expect(exportSpy).not.toHaveBeenCalled();
    });

    it("filters for own projects", async () => {
      await expectExportAllFiltersOwn(entitiesService(), processor, projectIdResult => ({
        "$project.is_test$": false,
        projectId: { [Op.in]: projectIdResult }
      }));
    });

    it("filters for managed projects", async () => {
      await expectExportAllFiltersManaged(entitiesService(), processor, projectIdResult => ({
        "$project.is_test$": false,
        projectId: { [Op.in]: projectIdResult }
      }));
    });
  });

  describe("fuzzySearchMatches", () => {
    it("suggests the report, project and organisation names containing the search", async () => {
      const organisation = await OrganisationFactory.create({ name: "Quasar Org" });
      const project = await ProjectFactory.create({ name: "Quasar Project", organisationId: organisation.id });
      await SrpReportFactory.create({ projectId: project.id, title: "Quasar Report" });

      const names = async (term: string) => (await processor.fuzzySearchMatches(term)).map(({ name }) => name);
      expect(await names("quasar report")).toEqual(["Quasar Report"]);
      expect(await names("quasar project")).toEqual(["Quasar Project"]);
      expect(await names("quasar org")).toEqual(["Quasar Org"]);
    });

    it("limits the matches to the given project", async () => {
      const mine = await ProjectFactory.create();
      const theirs = await ProjectFactory.create();
      await SrpReportFactory.create({ projectId: mine.id, title: "Quasar Mine" });
      await SrpReportFactory.create({ projectId: theirs.id, title: "Quasar Theirs" });

      const matches = await processor.fuzzySearchMatches("quasar", mine.uuid);
      expect(matches.map(({ name }) => name)).toEqual(["Quasar Mine"]);
    });
  });
});
