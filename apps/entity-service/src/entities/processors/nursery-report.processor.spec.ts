/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { NurseryReport } from "@terramatch-microservices/database/entities";
import { DeepMocked } from "@golevelup/ts-jest";
import { EntitiesService } from "../entities.service";
import { reverse, sortBy } from "lodash";
import { EntityQueryDto } from "../dto/entity-query.dto";
import {
  EntityFormFactory,
  NurseryFactory,
  NurseryReportFactory,
  OrganisationFactory,
  ProjectFactory,
  ProjectReportFactory,
  ProjectUserFactory,
  UserFactory,
  TaskFactory
} from "@terramatch-microservices/database/factories";
import { BadRequestException } from "@nestjs/common/exceptions/bad-request.exception";
import { DateTime } from "luxon";
import { NurseryReportProcessor } from "./nursery-report.processor";
import { PolicyService } from "@terramatch-microservices/common";
import { expectExportAllFiltersManaged, expectExportAllFiltersOwn, mockEntityService } from "./entity.processor.spec";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { mockContextForUser, setMockedPermissions } from "@terramatch-microservices/common/util/testing";
import { Response } from "express";
import { InternalServerErrorException, NotFoundException } from "@nestjs/common";
import { TestingModule } from "@nestjs/testing";
import { Op } from "sequelize";
import { ConfigService } from "@nestjs/config";
import archiver from "archiver";

describe("NurseryReportProcessor", () => {
  let module: TestingModule;
  let processor: NurseryReportProcessor;

  const policyService = () => module.get(PolicyService);
  const csvExportService = (): DeepMocked<CsvExportService> => module.get(CsvExportService);
  const entitiesService = () => module.get(EntitiesService);
  const configService = (): DeepMocked<ConfigService> => module.get(ConfigService);

  beforeEach(async () => {
    await NurseryReport.truncate();
    module = await mockEntityService();
    processor = module.get(EntitiesService).createEntityProcessor("nurseryReports") as NurseryReportProcessor;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
  });

  describe("should return a list of nursery reports when findMany is called with valid parameters", () => {
    async function expectNurseryReports(
      expected: NurseryReport[],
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

    it("should returns nursery reports", async () => {
      const project = await ProjectFactory.create();
      const nursery = await NurseryFactory.create({ projectId: project.id });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: project.id });
      const managedNurseryReports = await NurseryReportFactory.createMany(3, { nurseryId: nursery.id });
      await NurseryReportFactory.createMany(5);
      await expectNurseryReports(managedNurseryReports, {}, { permissions: ["manage-own"] });
    });

    it("should returns managed nursery reports", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({
        userId: policyService().userId,
        projectId: project.id,
        isManaging: true
      });
      await ProjectFactory.create();
      const nursery = await NurseryFactory.create({ projectId: project.id });
      const nurseryReports = await NurseryReportFactory.createMany(3, { nurseryId: nursery.id });
      await NurseryReportFactory.createMany(5);
      await expectNurseryReports(nurseryReports, {}, { permissions: ["projects-manage"] });
    });

    it("should returns framework nursery reports", async () => {
      const nurseryReports = await NurseryReportFactory.createMany(3, { frameworkKey: "hbf" });
      await NurseryReportFactory.createMany(3, { frameworkKey: "ppc" });
      for (const p of await NurseryReportFactory.createMany(3, { frameworkKey: "terrafund-non-profits" })) {
        nurseryReports.push(p);
      }

      await expectNurseryReports(
        nurseryReports,
        {},
        { permissions: ["framework-hbf", "framework-terrafund-non-profits"] }
      );
    });

    it("should return nursery reports that match the search term", async () => {
      const org1 = await OrganisationFactory.create({ name: "A Org" });
      const org2 = await OrganisationFactory.create({ name: "B Org" });
      const project1 = await ProjectFactory.create({ name: "Foo Bar", organisationId: org1.id });
      const project2 = await ProjectFactory.create({ name: "Baz Foo", organisationId: org2.id });
      const nursery1 = await NurseryFactory.create({ projectId: project1.id });
      const nursery2 = await NurseryFactory.create({ projectId: project2.id });
      nursery1.project = await nursery1.$get("project");
      nursery2.project = await nursery2.$get("project");
      project1.organisation = await project1.$get("organisation");
      project2.organisation = await project2.$get("organisation");
      const nurseryReport1 = await NurseryReportFactory.create({ nurseryId: nursery1.id });
      const nurseryReport2 = await NurseryReportFactory.create({ nurseryId: nursery2.id });
      nurseryReport1.nursery = await nurseryReport1.$get("nursery");
      nurseryReport2.nursery = await nurseryReport2.$get("nursery");
      await NurseryReportFactory.createMany(3);

      await expectNurseryReports([nurseryReport1, nurseryReport2], { search: "foo" });

      await expectNurseryReports([nurseryReport1, nurseryReport2], { search: "org" });
    });

    it("should return nursery reports filtered by the status, update request status, nursery, country, organisation", async () => {
      const org1 = await OrganisationFactory.create();
      const org2 = await OrganisationFactory.create();
      const p1 = await ProjectFactory.create({ level0Project: ["MX"], organisationId: org1.id });
      const p2 = await ProjectFactory.create({ level0Project: ["CA"], organisationId: org2.id });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: p1.id });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: p2.id });
      const n1 = await NurseryFactory.create({ projectId: p1.id });
      const n2 = await NurseryFactory.create({ projectId: p2.id });
      const first = await NurseryReportFactory.create({
        title: "first nursery report",
        status: "approved",
        updateRequestStatus: "pending-approval",
        frameworkKey: "ppc",
        nurseryId: n1.id
      });
      const second = await NurseryReportFactory.create({
        title: "second project report",
        status: "draft",
        updateRequestStatus: "pending-approval",
        frameworkKey: "ppc",
        nurseryId: n1.id
      });
      const third = await NurseryReportFactory.create({
        title: "third project report",
        status: "approved",
        updateRequestStatus: "pending-approval",
        frameworkKey: "ppc",
        nurseryId: n1.id
      });
      const fourth = await NurseryReportFactory.create({
        title: "fourth project report",
        status: "approved",
        updateRequestStatus: "approved",
        frameworkKey: "terrafund-non-profits",
        nurseryId: n2.id
      });

      first.nursery = await first.$get("nursery");
      second.nursery = await second.$get("nursery");
      third.nursery = await third.$get("nursery");
      fourth.nursery = await fourth.$get("nursery");

      await expectNurseryReports([first, second, third], { updateRequestStatus: "pending-approval" });

      await expectNurseryReports([first, third, fourth], { status: "approved" });

      await expectNurseryReports([fourth], { projectUuid: p2.uuid });

      await expectNurseryReports([first, second, third], { country: "MX" });

      await expectNurseryReports([first, second, third], { nurseryUuid: n1.uuid });

      await expectNurseryReports([second], { status: "draft", updateRequestStatus: "pending-approval" });

      await expectNurseryReports([first, second, third], { projectUuid: p1.uuid });

      await expectNurseryReports([], { projectUuid: "123" });
    });

    it("should throw an error if the nursery uuid is not found", async () => {
      await expect(processor.findMany({ nurseryUuid: "123" })).rejects.toThrow(BadRequestException);
    });

    it("should filter nursery reports by taskId", async () => {
      const project = await ProjectFactory.create();
      const nursery = await NurseryFactory.create({ projectId: project.id });
      const task1 = await TaskFactory.create({ projectId: project.id });
      const task2 = await TaskFactory.create({ projectId: project.id });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: project.id });

      const task1Reports = await NurseryReportFactory.createMany(2, { nurseryId: nursery.id, taskId: task1.id });
      await NurseryReportFactory.createMany(3, { nurseryId: nursery.id, taskId: task2.id });

      for (const report of task1Reports) {
        report.nursery = await report.$get("nursery");
      }

      await expectNurseryReports(task1Reports, { taskIds: [task1.id] }, { permissions: ["manage-own"] });
    });

    it("should sort nursery reports by project name", async () => {
      const projectA = await ProjectFactory.create({ name: "A Project" });
      const projectB = await ProjectFactory.create({ name: "B Project" });
      const projectC = await ProjectFactory.create({ name: "C Project" });
      const nurseryA = await NurseryFactory.create({ projectId: projectA.id });
      const nurseryB = await NurseryFactory.create({ projectId: projectB.id });
      const nurseryC = await NurseryFactory.create({ projectId: projectC.id });
      const nurseryReportA = await NurseryReportFactory.create({ nurseryId: nurseryA.id });
      const nurseryReportB = await NurseryReportFactory.create({ nurseryId: nurseryB.id });
      const nurseryReportC = await NurseryReportFactory.create({ nurseryId: nurseryC.id });
      await expectNurseryReports(
        [nurseryReportA, nurseryReportB, nurseryReportC],
        { sort: { field: "projectName" } },
        { sortField: "projectName" }
      );
      await expectNurseryReports(
        [nurseryReportC, nurseryReportB, nurseryReportA],
        { sort: { field: "projectName", direction: "DESC" } },
        { sortField: "projectName" }
      );
    });

    it("should throw an error if the sort field is not valid", async () => {
      await expect(processor.findMany({ sort: { field: "invalid" } })).rejects.toThrow(BadRequestException);
    });

    it("should sort nursery reports by organisation name", async () => {
      const org1 = await OrganisationFactory.create({ name: "A Org" });
      const org2 = await OrganisationFactory.create({ name: "B Org" });
      const org3 = await OrganisationFactory.create({ name: "C Org" });
      const projectA = await ProjectFactory.create({ organisationId: org1.id });
      const projectB = await ProjectFactory.create({ organisationId: org2.id });
      const projectC = await ProjectFactory.create({ organisationId: org3.id });
      const nurseryA = await NurseryFactory.create({ projectId: projectA.id });
      const nurseryB = await NurseryFactory.create({ projectId: projectB.id });
      const nurseryC = await NurseryFactory.create({ projectId: projectC.id });
      projectA.organisation = await projectA.$get("organisation");
      projectB.organisation = await projectB.$get("organisation");
      projectC.organisation = await projectC.$get("organisation");

      const nurseryReports = [
        await NurseryReportFactory.create({
          nurseryId: nurseryA.id
        })
      ];
      nurseryReports.push(
        await NurseryReportFactory.create({
          nurseryId: nurseryB.id
        })
      );
      nurseryReports.push(
        await NurseryReportFactory.create({
          nurseryId: nurseryC.id
        })
      );
      for (const n of nurseryReports) {
        n.nursery = await n.$get("nursery");
      }

      await expectNurseryReports(
        nurseryReports,
        { sort: { field: "organisationName" } },
        { sortField: "organisationName" }
      );
      await expectNurseryReports(
        nurseryReports,
        { sort: { field: "organisationName", direction: "DESC" } },
        { sortField: "organisationName", sortUp: false }
      );
    });

    it("should sort nursery reports by due date", async () => {
      const nurseryReportA = await NurseryReportFactory.create({ dueAt: DateTime.now().minus({ days: 1 }).toJSDate() });
      const nurseryReportB = await NurseryReportFactory.create({
        dueAt: DateTime.now().minus({ days: 10 }).toJSDate()
      });
      const nurseryReportC = await NurseryReportFactory.create({ dueAt: DateTime.now().minus({ days: 5 }).toJSDate() });
      await expectNurseryReports(
        [nurseryReportA, nurseryReportC, nurseryReportB],
        { sort: { field: "dueAt", direction: "DESC" } },
        { sortField: "dueAt", sortUp: false }
      );
      await expectNurseryReports(
        [nurseryReportB, nurseryReportC, nurseryReportA],
        { sort: { field: "dueAt", direction: "ASC" } },
        { sortField: "dueAt", sortUp: true }
      );
    });

    it("should sort nursery reports by submitted at", async () => {
      const now = DateTime.now();
      const nurseryReportA = await NurseryReportFactory.create({
        submittedAt: now.minus({ minutes: 1 }).toJSDate()
      });
      const nurseryReportB = await NurseryReportFactory.create({
        submittedAt: now.minus({ minutes: 10 }).toJSDate()
      });
      const nurseryReportC = await NurseryReportFactory.create({
        submittedAt: now.minus({ minutes: 5 }).toJSDate()
      });
      await expectNurseryReports(
        [nurseryReportA, nurseryReportC, nurseryReportB],
        { sort: { field: "submittedAt", direction: "DESC" } },
        { sortField: "submittedAt", sortUp: false }
      );
      await expectNurseryReports(
        [nurseryReportB, nurseryReportC, nurseryReportA],
        { sort: { field: "submittedAt", direction: "ASC" } },
        { sortField: "submittedAt", sortUp: true }
      );
    });

    it("should sort nursery reports by updated at", async () => {
      const nurseryReportA = await NurseryReportFactory.create();
      nurseryReportA.updatedAt = DateTime.now().minus({ days: 1 }).toJSDate();

      await expectNurseryReports([nurseryReportA], { sort: { field: "updatedAt" } }, { sortField: "updatedAt" });
      await expectNurseryReports(
        [nurseryReportA],
        { sort: { field: "updatedAt", direction: "DESC" } },
        { sortField: "updatedAt", sortUp: false }
      );
    });

    it("should sort nursery reports by update request status", async () => {
      const nurseryReportA = await NurseryReportFactory.create({ updateRequestStatus: "pending-approval" });
      const nurseryReportB = await NurseryReportFactory.create({ updateRequestStatus: "pending-approval" });
      const nurseryReportC = await NurseryReportFactory.create({ updateRequestStatus: "pending-approval" });
      await expectNurseryReports(
        [nurseryReportA, nurseryReportB, nurseryReportC],
        { sort: { field: "updateRequestStatus" } },
        { sortField: "updateRequestStatus" }
      );
      await expectNurseryReports(
        [nurseryReportA, nurseryReportB, nurseryReportC],
        { sort: { field: "updateRequestStatus", direction: "ASC" } },
        { sortField: "updateRequestStatus" }
      );
      await expectNurseryReports(
        [nurseryReportC, nurseryReportB, nurseryReportA],
        { sort: { field: "updateRequestStatus", direction: "DESC" } },
        { sortField: "updateRequestStatus", sortUp: false }
      );
    });

    it("should sort nursery reports by status", async () => {
      const nurseryReportA = await NurseryReportFactory.create({ status: "draft" });
      const nurseryReportB = await NurseryReportFactory.create({ status: "approved" });
      const nurseryReportC = await NurseryReportFactory.create({ status: "approved" });
      await expectNurseryReports(
        [nurseryReportA, nurseryReportB, nurseryReportC],
        { sort: { field: "status" } },
        { sortField: "status" }
      );
      await expectNurseryReports(
        [nurseryReportA, nurseryReportB, nurseryReportC],
        { sort: { field: "status", direction: "ASC" } },
        { sortField: "status" }
      );
      await expectNurseryReports(
        [nurseryReportC, nurseryReportB, nurseryReportA],
        { sort: { field: "status", direction: "DESC" } },
        { sortField: "status", sortUp: false }
      );
    });

    it("should return an empty list when there are no matches in the search", async () => {
      await NurseryReportFactory.createMany(3, { title: "foo" });
      await expectNurseryReports([], { search: "test" });
    });

    it("should paginate nursery reports", async () => {
      const nurseryReports = sortBy(await NurseryReportFactory.createMany(25), "id");
      await expectNurseryReports(nurseryReports.slice(0, 10), { page: { size: 10 } }, { total: nurseryReports.length });
      await expectNurseryReports(
        nurseryReports.slice(10, 20),
        { page: { size: 10, number: 2 } },
        { total: nurseryReports.length }
      );
      await expectNurseryReports(
        nurseryReports.slice(20),
        { page: { size: 10, number: 3 } },
        { total: nurseryReports.length }
      );
    });
  });

  describe("should return a requested nursery report when findOne is called with a valid uuid", () => {
    it("should return a requested nursery report", async () => {
      const nurseryReport = await NurseryReportFactory.create();
      const result = await processor.findOne(nurseryReport.uuid);
      expect(result?.id).toBe(nurseryReport.id);
    });
  });

  describe("should properly map the nursery report data into its respective DTOs", () => {
    it.each(["terrafund-cohort-2", "terrafund-landscapes", null])(
      "includes project cohort %s only on the full DTO",
      async cohort => {
        const project = await ProjectFactory.create({ cohort });
        const nursery = await NurseryFactory.create({ projectId: project.id });
        const { uuid } = await NurseryReportFactory.create({ nurseryId: nursery.id });
        const entity = await processor.findOne(uuid);
        if (entity == null) throw new Error("Expected NurseryReport");

        expect((await processor.getFullDto(entity)).dto).toHaveProperty("cohort", cohort);
        expect((await processor.getLightDto(entity)).dto).not.toHaveProperty("cohort");
      }
    );

    it("should serialize a Nursery Report as a light resource (NurseryReportLightDto)", async () => {
      const { uuid } = await NurseryReportFactory.create();
      const nurseryReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getLightDto(nurseryReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: true
      });
    });

    it("should include calculated fields in NurseryReportFullDto", async () => {
      const project = await ProjectFactory.create();
      const nursery = await NurseryFactory.create({ projectId: project.id });

      const { taskId } = await ProjectReportFactory.create({ projectId: project.id });
      const { uuid } = await NurseryReportFactory.create({
        nurseryId: nursery.id,
        taskId: taskId!,
        dueAt: null
      });

      const nurseryReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getFullDto(nurseryReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid,
        nurseryUuid: nursery.uuid,
        dueAt: null
      });
    });

    it("should handle a missing taskId", async () => {
      const project = await ProjectFactory.create();
      const nursery = await NurseryFactory.create({ projectId: project.id });

      const { uuid } = await NurseryReportFactory.create({
        nurseryId: nursery.id,
        taskId: undefined,
        dueAt: null
      });

      const nurseryReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getFullDto(nurseryReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid,
        nurseryUuid: nursery.uuid,
        dueAt: null
      });
    });

    it("should include calculated fields in NurseryReportFullDto completion Completed", async () => {
      const project = await ProjectFactory.create();
      const nursery = await NurseryFactory.create({ projectId: project.id });

      const { uuid } = await NurseryReportFactory.create({
        nurseryId: nursery.id,
        title: "Nursery Report",
        completion: 100
      });

      const nurseryReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getFullDto(nurseryReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid,
        nurseryUuid: nursery.uuid
      });
    });

    it("should include calculated fields in NurseryReportFullDto completion Not Completed", async () => {
      const project = await ProjectFactory.create();
      const nursery = await NurseryFactory.create({ projectId: project.id });

      const { uuid } = await NurseryReportFactory.create({
        nurseryId: nursery.id,
        title: null,
        dueAt: null,
        completion: 0
      });

      const nurseryReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getFullDto(nurseryReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid,
        nurseryUuid: nursery.uuid
      });
    });

    it("should include calculated fields in NurseryReportFullDto completion Started", async () => {
      const project = await ProjectFactory.create();
      const nursery = await NurseryFactory.create({ projectId: project.id });

      const { uuid } = await NurseryReportFactory.create({
        nurseryId: nursery.id,
        title: "",
        dueAt: null,
        completion: 50
      });

      const nurseryReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getFullDto(nurseryReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid,
        nurseryUuid: nursery.uuid
      });
    });
  });

  describe("export", () => {
    it("throws if the report is not found", async () => {
      await expect(processor.export("fake-uuid", {} as Response)).rejects.toThrow(NotFoundException);
    });

    it("throws if the report is missing a framework key", async () => {
      const report = await NurseryReportFactory.create({ frameworkKey: null });
      await expect(processor.export(report.uuid, {} as Response)).rejects.toThrow(InternalServerErrorException);
    });

    it("calls entity export", async () => {
      const report = await NurseryReportFactory.create({ frameworkKey: "ppc" });
      const exportSpy = jest.spyOn(entitiesService(), "entityExport").mockResolvedValue();
      await processor.export(report.uuid, {} as Response);
      expect(exportSpy).toHaveBeenCalledWith(
        "nurseryReports",
        expect.anything(),
        [expect.objectContaining({ uuid: report.uuid })],
        expect.anything()
      );
    });
  });

  describe("exportAll", () => {
    beforeEach(() => {
      configService().get.mockImplementation((key: string) =>
        key === "APP_FRONT_END" ? "https://www.terramatch.org" : undefined
      );
    });

    it("throws if the framework key is missing", async () => {
      await expect(processor.exportAll({})).rejects.toThrow("Framework key not found");
    });

    it("writes all nursery reports to the CSV", async () => {
      setMockedPermissions("framework-terrafund-non-profits");
      await NurseryReport.truncate();
      const orgs = [
        await OrganisationFactory.create({ type: "non-profit-organization" }),
        await OrganisationFactory.create({ type: "for-profit-organization" })
      ];
      const projects = [
        await ProjectFactory.create({ organisationId: orgs[0].id, frameworkKey: "terrafund-non-profits" }),
        await ProjectFactory.create({ organisationId: orgs[1].id, frameworkKey: "terrafund-non-profits" })
      ];
      const nurseries = [
        await NurseryFactory.create({ projectId: projects[0].id, frameworkKey: "terrafund-non-profits" }),
        await NurseryFactory.create({ projectId: projects[1].id, frameworkKey: "terrafund-non-profits" })
      ];
      const reports = [
        await NurseryReportFactory.create({ nurseryId: nurseries[0].id, frameworkKey: "terrafund-non-profits" }),
        await NurseryReportFactory.create({ nurseryId: nurseries[1].id, frameworkKey: "terrafund-non-profits" })
      ];
      // non framework reports should be ignored
      await NurseryReportFactory.create({ frameworkKey: "hbf" });
      await EntityFormFactory.nurseryReport(reports[0]).create();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ frameworkKey: "terrafund-non-profits" });

      expect(addRow).toHaveBeenCalledTimes(2);
      const [result1, additional1] = addRow.mock.calls[0] as [NurseryReport, { linkToTerramatch: string }];
      expect(result1).toMatchObject({ uuid: reports[0].uuid });
      expect(additional1.linkToTerramatch).toEqual(
        `https://www.terramatch.org/admin#/nurseryReport/${reports[0].uuid}/show`
      );
      expect(result1.projectName).toEqual(projects[0].name);
      expect(result1.organisationReadableType).toEqual("Non Profit Organization");
      expect(result1.organisationName).toEqual(orgs[0].name);
      const [result2, additional2] = addRow.mock.calls[1] as [NurseryReport, { linkToTerramatch: string }];
      expect(result2).toMatchObject({ uuid: reports[1].uuid });
      expect(additional2.linkToTerramatch).toEqual(
        `https://www.terramatch.org/admin#/nurseryReport/${reports[1].uuid}/show`
      );
      expect(result2.projectName).toEqual(projects[1].name);
      expect(result2.organisationReadableType).toEqual("For Profit Organization");
      expect(result2.organisationName).toEqual(orgs[1].name);
    });

    it("writes project nursery reports to the CSV", async () => {
      await NurseryReport.truncate();
      const org = await OrganisationFactory.create({ type: "non-profit-organization" });
      const projects = [
        await ProjectFactory.create({ organisationId: org.id, frameworkKey: "terrafund-non-profits" }),
        await ProjectFactory.create({ organisationId: org.id, frameworkKey: "terrafund-non-profits" })
      ];
      const nurseries = [
        await NurseryFactory.create({ projectId: projects[0].id, frameworkKey: "terrafund-non-profits" }),
        await NurseryFactory.create({ projectId: projects[1].id, frameworkKey: "terrafund-non-profits" })
      ];
      const reports = [
        await NurseryReportFactory.create({ nurseryId: nurseries[0].id, frameworkKey: "terrafund-non-profits" }),
        await NurseryReportFactory.create({ nurseryId: nurseries[1].id, frameworkKey: "terrafund-non-profits" })
      ];
      await EntityFormFactory.nurseryReport(reports[0]).create();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ projectUuid: projects[0].uuid });

      expect(addRow).toHaveBeenCalledTimes(1);
      const result1 = addRow.mock.calls[0][0] as NurseryReport;
      expect(result1).toMatchObject({ uuid: reports[0].uuid });
      expect(result1.projectName).toEqual(projects[0].name);
      expect(result1.organisationReadableType).toEqual("Non Profit Organization");
      expect(result1.organisationName).toEqual(org.name);
    });

    it("writes only the selected nursery reports to the CSV", async () => {
      await NurseryReport.truncate();
      const org = await OrganisationFactory.create({ type: "non-profit-organization" });
      const project = await ProjectFactory.create({ organisationId: org.id, frameworkKey: "terrafund-non-profits" });
      const nursery = await NurseryFactory.create({ projectId: project.id, frameworkKey: "terrafund-non-profits" });
      const reports = await NurseryReportFactory.createMany(3, {
        nurseryId: nursery.id,
        frameworkKey: "terrafund-non-profits"
      });
      await EntityFormFactory.nurseryReport(reports[0]).create();
      jest.spyOn(entitiesService(), "authorize").mockResolvedValue();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ uuids: [reports[0].uuid, reports[2].uuid] });

      expect(addRow).toHaveBeenCalledTimes(2);
      expect(addRow.mock.calls.map(([report]) => (report as NurseryReport).uuid).sort()).toEqual(
        [reports[0].uuid, reports[2].uuid].sort()
      );
    });

    it("returns early when selected nursery report uuids match nothing", async () => {
      const localizeSpy = jest.spyOn(entitiesService(), "localizeText");
      await processor.exportAll({ uuids: ["00000000-0000-4000-8000-000000000000"] });
      expect(localizeSpy).not.toHaveBeenCalled();
    });

    it("filters for own projects", async () => {
      await expectExportAllFiltersOwn(entitiesService(), processor, projectIdResult => ({
        "$nursery.project.is_test$": false,
        frameworkKey: "ppc",
        "$nursery.project.id$": { [Op.in]: projectIdResult }
      }));
    });

    it("filters for managed projects", async () => {
      await expectExportAllFiltersManaged(entitiesService(), processor, projectIdResult => ({
        "$nursery.project.is_test$": false,
        frameworkKey: "ppc",
        "$nursery.project.id$": { [Op.in]: projectIdResult }
      }));
    });
  });

  describe("exportMedia", () => {
    it("returns early if no reports are found", async () => {
      const localizeSpy = jest.spyOn(entitiesService(), "localizeText");
      await processor.exportMedia(["fake-uuid"], archiver("zip"));
      expect(localizeSpy).not.toHaveBeenCalled();
    });

    it("calls the service with the report", async () => {
      const report = await NurseryReportFactory.create();
      const exportSpy = jest.spyOn(entitiesService(), "exportMedia");
      const archive = archiver("zip");
      await processor.exportMedia([report.uuid], archive);
      expect(exportSpy).toHaveBeenCalledWith(
        [expect.objectContaining({ id: report.id })],
        archive,
        expect.any(Function),
        undefined
      );
    });
  });

  describe("fuzzySearchMatches", () => {
    it("limits the matches to the given project", async () => {
      setMockedPermissions("framework-hbf");
      const project = await ProjectFactory.create();
      const nursery = await NurseryFactory.create({ frameworkKey: "hbf", projectId: project.id, name: "Zephyr Mine" });
      await NurseryReportFactory.create({ nurseryId: nursery.id, frameworkKey: "hbf" });
      const other = await NurseryFactory.create({ frameworkKey: "hbf", name: "Zephyr Other" });
      await NurseryReportFactory.create({ nurseryId: other.id, frameworkKey: "hbf" });

      const matches = await processor.fuzzySearchMatches("zephyr", project.uuid);
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Mine"]);
    });

    it("suggests the project and organisation names of the reports' nurseries", async () => {
      setMockedPermissions("framework-hbf");
      const organisation = await OrganisationFactory.create({ name: "Zephyr Org" });
      const project = await ProjectFactory.create({ name: "Zephyr Project", organisationId: organisation.id });
      const nursery = await NurseryFactory.create({ frameworkKey: "hbf", projectId: project.id, name: "Nursery A" });
      await NurseryReportFactory.create({ nurseryId: nursery.id, frameworkKey: "hbf" });

      const names = async (term: string) => (await processor.fuzzySearchMatches(term)).map(({ name }) => name);
      expect(await names("zephyr project")).toEqual(["Zephyr Project"]);
      expect(await names("zephyr org")).toEqual(["Zephyr Org"]);
    });

    it("returns the reports of the nurseries in the user's frameworks containing the search", async () => {
      setMockedPermissions("framework-hbf");
      const nursery = await NurseryFactory.create({ frameworkKey: "hbf", name: "Zephyr Nursery" });
      await NurseryReportFactory.create({ nurseryId: nursery.id, frameworkKey: "hbf" });
      const other = await NurseryFactory.create({ frameworkKey: "ppc", name: "Zephyr Other" });
      await NurseryReportFactory.create({ nurseryId: other.id, frameworkKey: "ppc" });

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Nursery"]);
    });

    it("returns only the reports of the nurseries in the user's projects for manage-own", async () => {
      const user = await UserFactory.create();
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: user.id, projectId: project.id });
      const mine = await NurseryFactory.create({ projectId: project.id, name: "Zephyr Mine" });
      await NurseryReportFactory.create({ nurseryId: mine.id });
      const theirs = await NurseryFactory.create({ name: "Zephyr Theirs" });
      await NurseryReportFactory.create({ nurseryId: theirs.id });
      mockContextForUser(user, "manage-own");

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Mine"]);
    });

    it("returns only the reports of the nurseries in the projects the user manages for projects-manage", async () => {
      const user = await UserFactory.create();
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: user.id, projectId: project.id, isManaging: true });
      const managed = await NurseryFactory.create({ projectId: project.id, name: "Zephyr Managed" });
      await NurseryReportFactory.create({ nurseryId: managed.id });
      const unmanaged = await NurseryFactory.create({ name: "Zephyr Unmanaged" });
      await NurseryReportFactory.create({ nurseryId: unmanaged.id });
      mockContextForUser(user, "projects-manage");

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Managed"]);
    });

    it("returns nothing when no permission scopes the search", async () => {
      const nursery = await NurseryFactory.create({ name: "Zephyr Nursery" });
      await NurseryReportFactory.create({ nurseryId: nursery.id });
      setMockedPermissions();

      expect(await processor.fuzzySearchMatches("zephyr")).toEqual([]);
    });
  });
});
