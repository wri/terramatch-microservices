/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { Nursery, NurseryReport, ScheduledJob, Site } from "@terramatch-microservices/database/entities";
import { DeepMocked } from "@golevelup/ts-jest";
import { EntitiesService } from "../entities.service";
import { reverse, sortBy } from "lodash";
import { EntityQueryDto } from "../dto/entity-query.dto";
import {
  EntityFormFactory,
  FrameworkFactory,
  NurseryFactory,
  NurseryReportFactory,
  OrganisationFactory,
  ProjectFactory,
  ProjectUserFactory,
  UserFactory,
  TaskFactory
} from "@terramatch-microservices/database/factories";
import { BadRequestException } from "@nestjs/common/exceptions/bad-request.exception";
import { NurseryProcessor } from "./nursery.processor";
import { DateTime } from "luxon";
import { faker } from "@faker-js/faker";
import { PolicyService } from "@terramatch-microservices/common";
import { InternalServerErrorException, NotAcceptableException, NotFoundException } from "@nestjs/common";
import { ScheduledJobFactory } from "@terramatch-microservices/database/factories/scheduled-job.factory";
import { expectExportAllFiltersManaged, expectExportAllFiltersOwn, mockEntityService } from "./entity.processor.spec";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import {
  mockContextForUser,
  mockUserContext,
  setMockedPermissions
} from "@terramatch-microservices/common/util/testing";
import { Op } from "sequelize";
import { FrameworkKey } from "@terramatch-microservices/database/constants";
import { TestingModule } from "@nestjs/testing";
import { Response } from "express";
import archiver, { Archiver } from "archiver";
import { NurseryReportProcessor } from "./nursery-report.processor";
import { ConfigService } from "@nestjs/config";

describe("NurseryProcessor", () => {
  let module: TestingModule;
  let processor: NurseryProcessor;

  const policyService = () => module.get(PolicyService);
  const csvExportService = (): DeepMocked<CsvExportService> => module.get(CsvExportService);
  const entitiesService = () => module.get(EntitiesService);
  const configService = (): DeepMocked<ConfigService> => module.get(ConfigService);

  beforeEach(async () => {
    await Nursery.truncate();

    module = await mockEntityService();
    processor = module.get(EntitiesService).createEntityProcessor("nurseries") as NurseryProcessor;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("should return a list of nurseries when findMany is called with valid parameters", () => {
    async function expectNurseries(
      expected: Nursery[],
      query: Omit<EntityQueryDto, "field" | "direction" | "size" | "number">,
      {
        permissions = [],
        sortField = "id",
        sortUp = true,
        total = expected.length
      }: { permissions?: string[]; sortField?: string; sortUp?: boolean; total?: number } = {}
    ) {
      setMockedPermissions(...permissions);
      const { models, paginationTotal } = await processor.findMany(query);
      expect(models.length).toBe(expected.length);
      expect(paginationTotal).toBe(total);

      const sorted = sortBy(expected, sortField);
      if (!sortUp) reverse(sorted);
      expect(models.map(({ id }) => id)).toEqual(sorted.map(({ id }) => id));
    }

    it("should return nurseries the user is allowed to manage", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: project.id });
      const managedNurseries = await NurseryFactory.createMany(3, { projectId: project.id });
      await NurseryFactory.createMany(5);
      await expectNurseries(managedNurseries, {}, { permissions: ["manage-own"] });
    });

    it("should return nurseries managed by the user for the project", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({
        userId: policyService().userId,
        projectId: project.id,
        isManaging: true
      });
      await ProjectFactory.create();
      const nurseries = await NurseryFactory.createMany(3, { projectId: project.id });
      await NurseryFactory.createMany(5);
      await expectNurseries(nurseries, {}, { permissions: ["projects-manage"] });
    });

    it("should return nurseries associated with specific frameworks", async () => {
      const nurseries = await NurseryFactory.createMany(3, { frameworkKey: "hbf" });
      await NurseryFactory.createMany(3, { frameworkKey: "ppc" });
      for (const p of await NurseryFactory.createMany(3, { frameworkKey: "terrafund-non-profits" })) {
        nurseries.push(p);
      }

      await expectNurseries(nurseries, {}, { permissions: ["framework-hbf", "framework-terrafund-non-profits"] });
    });

    it("should return nurseries that match the search term", async () => {
      const n1 = await NurseryFactory.create({ name: "Foo Bar" });
      const n2 = await NurseryFactory.create({ name: "Baz Foo" });
      await NurseryFactory.createMany(3);

      await expectNurseries([n1, n2], { search: "foo" });
    });

    it("should return nurseries filtered by the update request status or project", async () => {
      const p1 = await ProjectFactory.create({ level0Project: ["MX"] });
      const p2 = await ProjectFactory.create({ country: "MX", level0Project: ["CA"] });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: p1.id });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: p2.id });

      const first = await NurseryFactory.create({
        name: "first nursery",
        status: "approved",
        updateRequestStatus: "pending-approval",
        projectId: p1.id
      });
      const second = await NurseryFactory.create({
        name: "second nursery",
        status: "draft",
        updateRequestStatus: "pending-approval",
        projectId: p1.id
      });
      const third = await NurseryFactory.create({
        name: "third nursery",
        status: "approved",
        updateRequestStatus: "pending-approval",
        projectId: p1.id
      });
      const fourth = await NurseryFactory.create({
        name: "fourth nursery",
        status: "approved",
        updateRequestStatus: "approved",
        projectId: p2.id
      });

      await expectNurseries([first, second, third], { updateRequestStatus: "pending-approval" });

      await expectNurseries([fourth], { projectUuid: p2.uuid });

      await expectNurseries([fourth], { country: "CA" });
    });

    it("filters to the nurseries that need action", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: project.id });
      const projectId = project.id;

      const draft = await NurseryFactory.create({ projectId, status: "draft", updateRequestStatus: null });
      const informationRequired = await NurseryFactory.create({
        projectId,
        status: "information-required",
        updateRequestStatus: null
      });
      const updateInformationRequired = await NurseryFactory.create({
        projectId,
        status: "approved",
        updateRequestStatus: "information-required"
      });
      await NurseryFactory.create({ projectId, status: "pending-approval", updateRequestStatus: null });
      await NurseryFactory.create({ projectId, status: "approved", updateRequestStatus: "draft" });
      await NurseryFactory.create({ projectId, status: "approved", updateRequestStatus: "pending-approval" });

      await expectNurseries([draft, informationRequired, updateInformationRequired], { needsAction: true });
      // The main status and the update request status are separate groups.
      await expectNurseries([informationRequired], { needsAction: true, status: ["information-required"] });
      await expectNurseries([updateInformationRequired], {
        needsAction: true,
        status: ["approved"],
        updateRequestStatus: ["information-required"]
      });
      await expectNurseries([], { needsAction: true, status: ["pending-approval"] });
    });

    it("should throw an error if the project uuid is not found", async () => {
      await expect(processor.findMany({ projectUuid: "123" })).rejects.toThrow(BadRequestException);
    });

    it("should sort nurseries by name in ascending and descending order", async () => {
      const nurseryA = await NurseryFactory.create({ name: "A Nursery" });
      const nurseryB = await NurseryFactory.create({ name: "B Nursery" });
      const nurseryC = await NurseryFactory.create({ name: "C Nursery" });
      await expectNurseries([nurseryA, nurseryB, nurseryC], { sort: { field: "name" } }, { sortField: "name" });
      await expectNurseries(
        [nurseryA, nurseryB, nurseryC],
        { sort: { field: "name", direction: "ASC" } },
        { sortField: "name" }
      );
      await expectNurseries(
        [nurseryC, nurseryB, nurseryA],
        { sort: { field: "name", direction: "DESC" } },
        { sortField: "name", sortUp: false }
      );
    });

    it("should sort nurseries by project name in ascending and descending order", async () => {
      const projectA = await ProjectFactory.create({ name: "A Project" });
      const projectB = await ProjectFactory.create({ name: "B Project" });
      const projectC = await ProjectFactory.create({ name: "C Project" });
      const nurseryA = await NurseryFactory.create({ projectId: projectA.id });
      const nurseryB = await NurseryFactory.create({ projectId: projectB.id });
      const nurseryC = await NurseryFactory.create({ projectId: projectC.id });
      await expectNurseries(
        [nurseryA, nurseryB, nurseryC],
        { sort: { field: "projectName" } },
        { sortField: "projectName" }
      );
      await expectNurseries(
        [nurseryC, nurseryB, nurseryA],
        { sort: { field: "projectName", direction: "DESC" } },
        { sortField: "projectName" }
      );
    });

    it("should sort nurseries by start date in ascending and descending order", async () => {
      const nurseryA = await NurseryFactory.create({ startDate: DateTime.now().minus({ days: 1 }).toJSDate() });
      const nurseryB = await NurseryFactory.create({ startDate: DateTime.now().minus({ days: 10 }).toJSDate() });
      const nurseryC = await NurseryFactory.create({ startDate: DateTime.now().minus({ days: 5 }).toJSDate() });
      await expectNurseries(
        [nurseryA, nurseryC, nurseryB],
        { sort: { field: "startDate", direction: "DESC" } },
        { sortField: "startDate", sortUp: false }
      );
      await expectNurseries(
        [nurseryB, nurseryC, nurseryA],
        { sort: { field: "startDate", direction: "ASC" } },
        { sortField: "startDate", sortUp: true }
      );
    });

    it("should sort nurseries by created date in ascending and descending order", async () => {
      const now = DateTime.now();
      const nurseryA = await NurseryFactory.create({
        startDate: now.minus({ days: 1 }).toJSDate(),
        createdAt: now.minus({ minutes: 1 }).toJSDate()
      });
      const nurseryB = await NurseryFactory.create({
        startDate: now.minus({ days: 10 }).toJSDate(),
        createdAt: now.minus({ minutes: 10 }).toJSDate()
      });
      const nurseryC = await NurseryFactory.create({
        startDate: now.minus({ days: 5 }).toJSDate(),
        createdAt: now.minus({ minutes: 5 }).toJSDate()
      });
      await expectNurseries(
        [nurseryA, nurseryC, nurseryB],
        { sort: { field: "createdAt", direction: "DESC" } },
        { sortField: "createdAt", sortUp: false }
      );
      await expectNurseries(
        [nurseryB, nurseryC, nurseryA],
        { sort: { field: "createdAt", direction: "ASC" } },
        { sortField: "createdAt", sortUp: true }
      );
    });

    it("should sort nurseries by status in ascending and descending order", async () => {
      const nurseryA = await NurseryFactory.create({ status: "draft" });
      const nurseryB = await NurseryFactory.create({ status: "approved" });
      const nurseryC = await NurseryFactory.create({ status: "approved" });
      await expectNurseries([nurseryA, nurseryB, nurseryC], { sort: { field: "status" } }, { sortField: "status" });
      await expectNurseries(
        [nurseryA, nurseryB, nurseryC],
        { sort: { field: "status", direction: "ASC" } },
        { sortField: "status" }
      );
      await expectNurseries(
        [nurseryC, nurseryB, nurseryA],
        { sort: { field: "status", direction: "DESC" } },
        { sortField: "status", sortUp: false }
      );
    });

    it("should sort nurseries by update request status in ascending and descending order", async () => {
      const nurseryA = await NurseryFactory.create({ updateRequestStatus: "pending-approval" });
      const nurseryB = await NurseryFactory.create({ updateRequestStatus: "approved" });
      const nurseryC = await NurseryFactory.create({ updateRequestStatus: "approved" });
      await expectNurseries(
        [nurseryA, nurseryB, nurseryC],
        { sort: { field: "updateRequestStatus" } },
        { sortField: "updateRequestStatus" }
      );
      await expectNurseries(
        [nurseryA, nurseryB, nurseryC],
        { sort: { field: "updateRequestStatus", direction: "ASC" } },
        { sortField: "updateRequestStatus" }
      );
      await expectNurseries(
        [nurseryC, nurseryB, nurseryA],
        { sort: { field: "updateRequestStatus", direction: "DESC" } },
        { sortField: "updateRequestStatus", sortUp: false }
      );
    });

    it("should sort nurseries by organisation name in ascending and descending order", async () => {
      const org1 = await OrganisationFactory.create({ name: "A Org" });
      const org2 = await OrganisationFactory.create({ name: "B Org" });
      const org3 = await OrganisationFactory.create({ name: "C Org" });
      const projectA = await ProjectFactory.create({ organisationId: org1.id });
      const projectB = await ProjectFactory.create({ organisationId: org2.id });
      const projectC = await ProjectFactory.create({ organisationId: org3.id });
      projectA.organisation = await projectA.$get("organisation");
      projectB.organisation = await projectB.$get("organisation");
      projectC.organisation = await projectC.$get("organisation");

      const nurseries = [
        await NurseryFactory.create({
          projectId: projectA.id
        })
      ];
      nurseries.push(
        await NurseryFactory.create({
          projectId: projectB.id
        })
      );
      nurseries.push(
        await NurseryFactory.create({
          projectId: projectC.id
        })
      );
      for (const n of nurseries) {
        n.project = await n.$get("project");
      }

      await expectNurseries(nurseries, { sort: { field: "organisationName" } }, { sortField: "organisationName" });
      await expectNurseries(
        nurseries,
        { sort: { field: "organisationName", direction: "DESC" } },
        { sortField: "organisationName", sortUp: false }
      );
    });

    it("should throw an error when sorts by a field that does not exist", async () => {
      await expect(processor.findMany({ sort: { field: "non-existing-field" } })).rejects.toThrow(BadRequestException);
    });

    it("paginates", async () => {
      const nurseries = sortBy(await NurseryFactory.createMany(25), "id");
      await expectNurseries(nurseries.slice(0, 10), { page: { size: 10 } }, { total: nurseries.length });
      await expectNurseries(nurseries.slice(10, 20), { page: { size: 10, number: 2 } }, { total: nurseries.length });
      await expectNurseries(nurseries.slice(20), { page: { size: 10, number: 3 } }, { total: nurseries.length });
    });
  });

  describe("Should return a single nursery when searching by UUID", () => {
    it("should return the nursery with the specified UUID", async () => {
      const nursery = await NurseryFactory.create();
      const result = await processor.findOne(nursery.uuid);
      expect(result?.id).toBe(nursery.id);
    });

    it("should return null when uuid does not exist", async () => {
      const uuid = "non-existing-uuid";
      const result = await processor.findOne(uuid);
      expect(result).toBeNull();
    });
  });

  describe("Should properly map the nursery data into its respective DTOs", () => {
    it.each(["terrafund-cohort-2", "terrafund-landscapes", null])(
      "includes project cohort %s only on the full DTO",
      async cohort => {
        const project = await ProjectFactory.create({ cohort });
        const { uuid } = await NurseryFactory.create({ projectId: project.id });
        const entity = await processor.findOne(uuid);
        if (entity == null) throw new Error("Expected Nursery");

        expect((await processor.getFullDto(entity)).dto).toHaveProperty("cohort", cohort);
        expect((await processor.getLightDto(entity)).dto).not.toHaveProperty("cohort");
      }
    );

    it("should return a light resource representation of the nursery in NurseryLightDto", async () => {
      const { uuid } = await NurseryFactory.create();
      const nursery = await processor.findOne(uuid);
      const { id, dto } = await processor.getLightDto(nursery!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: true
      });
    });
    it("should include the projectUuid and lightResource flag as calculated fields in the full NurseryFullDto representation", async () => {
      const project = await ProjectFactory.create();

      const { uuid } = await NurseryFactory.create({
        projectId: project.id
      });

      const nursery = await processor.findOne(uuid);
      nursery!.project = await nursery!.$get("project");
      const { id, dto } = await processor.getFullDto(nursery!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid
      });
    });
  });

  describe("delete", () => {
    it("should allow an admin to delete a nursery", async () => {
      const nursery = await NurseryFactory.create();
      setMockedPermissions("manage-own");
      await processor.delete(nursery);
      expect(nursery.deletedAt).not.toBeNull();
    });

    it("should not allow a non-admin to delete a non-draft nursery if it has reports", async () => {
      const nursery = await NurseryFactory.create({ status: "approved" });
      await NurseryReportFactory.create({ nurseryId: nursery.id });
      setMockedPermissions("manage-own");
      await expect(processor.delete(nursery)).rejects.toThrow(NotAcceptableException);
    });

    it("should allow a non-admin to delete a draft nursery even if it has reports", async () => {
      const nursery = await NurseryFactory.create({ status: "draft" });
      await NurseryReportFactory.create({ nurseryId: nursery.id });
      setMockedPermissions("manage-own");
      await processor.delete(nursery);
      expect(nursery.deletedAt).not.toBeNull();
    });

    it("should allow a non-admin to delete a draft nursery if it has no reports", async () => {
      const nursery = await NurseryFactory.create({ status: "draft" });
      setMockedPermissions("manage-own");
      await processor.delete(nursery);
      expect(nursery.deletedAt).not.toBeNull();
    });
  });

  describe("create", () => {
    beforeEach(async () => {
      await ScheduledJob.truncate();
    });

    it("throws if the project is not found", async () => {
      await expect(processor.create({ parentUuid: "fake-uuid" })).rejects.toThrow(
        "Project with uuid fake-uuid not found"
      );
    });

    it("creates a site with the given project", async () => {
      const project = await ProjectFactory.create();
      // previously due task should not cause report generation
      await TaskFactory.create({
        projectId: project.id,
        dueAt: DateTime.now().minus({ days: 5 }).set({ millisecond: 0 }).toJSDate()
      });
      mockUserContext({ userId: 123, permissions: [`framework-${project.frameworkKey}`] });
      const nursery = await processor.create({ parentUuid: project.uuid });
      expect(nursery.projectId).toBe(project.id);
      expect(nursery.frameworkKey).toBe(project.frameworkKey);
      const report = await NurseryReport.findOne({ where: { nurseryId: nursery.id } });
      expect(report).toBeNull();
    });

    it("creates a report with a future due task", async () => {
      const project = await ProjectFactory.create();
      await FrameworkFactory.create({ slug: project.frameworkKey, nurseryReportFormUuid: faker.string.uuid() });
      const task = await TaskFactory.create({
        projectId: project.id,
        dueAt: DateTime.now().plus({ days: 5 }).set({ millisecond: 0 }).toJSDate()
      });
      mockUserContext({ userId: 123, permissions: [`framework-${project.frameworkKey}`] });
      const nursery = await processor.create({ parentUuid: project.uuid });
      const report = await NurseryReport.findOne({ where: { nurseryId: nursery.id } });
      expect(report?.taskId).toBe(task.id);
      expect(report?.dueAt).toEqual(task.dueAt);
    });

    it("creates a report with a recently due task", async () => {
      const project = await ProjectFactory.create();
      await FrameworkFactory.create({ slug: project.frameworkKey, nurseryReportFormUuid: faker.string.uuid() });
      const task = await TaskFactory.create({
        projectId: project.id,
        dueAt: DateTime.now().minus({ days: 5 }).set({ millisecond: 0 }).toJSDate()
      });
      // if the next scheduled task generation is more than 4 weeks from now, a backdated report
      // should be created for the previous task
      await ScheduledJobFactory.forTaskDue.create({
        taskDefinition: {
          frameworkKey: project.frameworkKey ?? undefined,
          dueAt: DateTime.now().plus({ weeks: 5 }).toISO()
        }
      });
      mockUserContext({ userId: 123, permissions: [`framework-${project.frameworkKey}`] });
      const nursery = await processor.create({ parentUuid: project.uuid });
      const report = await NurseryReport.findOne({ where: { nurseryId: nursery.id } });
      expect(report?.taskId).toBe(task.id);
      expect(report?.dueAt).toEqual(task.dueAt);
    });
    it("does not create a report if the framework has no nursery report form", async () => {
      const project = await ProjectFactory.create({ frameworkKey: "no-nursery-reports" as FrameworkKey });
      await FrameworkFactory.create({ slug: project.frameworkKey, projectReportFormUuid: faker.string.uuid() });
      await TaskFactory.create({
        projectId: project.id,
        dueAt: DateTime.now().plus({ days: 5 }).set({ millisecond: 0 }).toJSDate()
      });
      mockUserContext({ userId: 123, permissions: [`framework-${project.frameworkKey}`] });
      const nursery = await processor.create({ parentUuid: project.uuid });
      expect(await NurseryReport.findOne({ where: { nurseryId: nursery.id } })).toBeNull();
    });
  });

  describe("export", () => {
    it("should throw if the site is not found", async () => {
      await expect(processor.export("fake-uuid", {} as Response)).rejects.toThrow(NotFoundException);
    });

    it("should throw if the site is missing a framework", async () => {
      const { uuid } = await NurseryFactory.create({ frameworkKey: null });
      await expect(processor.export(uuid, {} as Response)).rejects.toThrow(InternalServerErrorException);
    });

    it("should fill the archive with site and report exports", async () => {
      const mockSubProcessor = {
        exportAll: jest.fn()
      } as unknown as NurseryReportProcessor;
      const authSpy = jest.spyOn(entitiesService(), "authorize").mockResolvedValue();
      const createSpy = jest.spyOn(entitiesService(), "createEntityProcessor").mockReturnValue(mockSubProcessor);
      const exportSpy = jest.spyOn(entitiesService(), "entityExport").mockResolvedValue();
      const { id, uuid, frameworkKey, name } = await NurseryFactory.create();
      const target = {} as Archiver;
      await processor.export(uuid, {} as Archiver);
      expect(authSpy).toHaveBeenCalledWith("read", expect.objectContaining({ uuid }));
      expect(exportSpy).toHaveBeenCalledWith(
        "nurseries",
        expect.anything(),
        [expect.objectContaining({ uuid })],
        expect.anything()
      );
      expect(createSpy).toHaveBeenCalledWith("nurseryReports");
      expect(mockSubProcessor.exportAll).toHaveBeenCalledWith(
        expect.objectContaining({
          nurseryId: id,
          target,
          frameworkKey,
          fileNamePrefix: expect.stringContaining(`${name}`)
        })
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

    it("writes all nurseries to the CSV", async () => {
      setMockedPermissions("framework-ppc");
      await Nursery.truncate();
      const orgs = [
        await OrganisationFactory.create({ type: "non-profit-organization" }),
        await OrganisationFactory.create({ type: "for-profit-organization" })
      ];
      const projects = [
        await ProjectFactory.create({ organisationId: orgs[0].id, frameworkKey: "ppc" }),
        await ProjectFactory.create({ organisationId: orgs[1].id, frameworkKey: "ppc" })
      ];
      const nurseries = [
        await NurseryFactory.create({ projectId: projects[0].id, frameworkKey: "ppc" }),
        await NurseryFactory.create({ projectId: projects[1].id, frameworkKey: "ppc" })
      ];
      // non-framework nursery should be ignored
      await NurseryFactory.create({ frameworkKey: "terrafund-non-profits" });
      await EntityFormFactory.nursery(nurseries[0]).create();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ frameworkKey: "ppc" });

      expect(addRow).toHaveBeenCalledTimes(2);
      const [result1, additional1] = addRow.mock.calls[0] as [Site, { linkToTerramatch: string }];
      expect(result1).toMatchObject({ uuid: nurseries[0].uuid });
      expect(additional1.linkToTerramatch).toEqual(
        `https://www.terramatch.org/admin#/nursery/${nurseries[0].uuid}/show`
      );
      expect(result1.projectName).toEqual(projects[0].name);
      expect(result1.organisationReadableType).toEqual("Non Profit Organization");
      expect(result1.organisationName).toEqual(orgs[0].name);
      const [result2, additional2] = addRow.mock.calls[1] as [Site, { linkToTerramatch: string }];
      expect(result2).toMatchObject({ uuid: nurseries[1].uuid });
      expect(additional2.linkToTerramatch).toEqual(
        `https://www.terramatch.org/admin#/nursery/${nurseries[1].uuid}/show`
      );
      expect(result2.projectName).toEqual(projects[1].name);
      expect(result2.organisationReadableType).toEqual("For Profit Organization");
      expect(result2.organisationName).toEqual(orgs[1].name);
    });

    it("writes project nurseries to the CSV", async () => {
      await Nursery.truncate();
      const org = await OrganisationFactory.create({ type: "non-profit-organization" });
      const projects = [
        await ProjectFactory.create({ organisationId: org.id, frameworkKey: "ppc" }),
        await ProjectFactory.create({ organisationId: org.id, frameworkKey: "ppc" })
      ];
      const nurseries = [
        await NurseryFactory.create({ projectId: projects[0].id, frameworkKey: "ppc" }),
        await NurseryFactory.create({ projectId: projects[1].id, frameworkKey: "ppc" })
      ];
      await EntityFormFactory.nursery(nurseries[0]).create();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ projectUuid: projects[0].uuid });

      expect(addRow).toHaveBeenCalledTimes(1);
      const result1 = addRow.mock.calls[0][0] as Site;
      expect(result1).toMatchObject({ uuid: nurseries[0].uuid });
      expect(result1.projectName).toEqual(projects[0].name);
      expect(result1.organisationReadableType).toEqual("Non Profit Organization");
      expect(result1.organisationName).toEqual(org.name);
    });

    it("filters for own projects", async () => {
      await expectExportAllFiltersOwn(entitiesService(), processor, projectIdResult => ({
        "$project.is_test$": false,
        frameworkKey: "ppc",
        projectId: { [Op.in]: projectIdResult }
      }));
    });

    it("filters for managed projects", async () => {
      await expectExportAllFiltersManaged(entitiesService(), processor, projectIdResult => ({
        "$project.is_test$": false,
        frameworkKey: "ppc",
        projectId: { [Op.in]: projectIdResult }
      }));
    });
  });

  describe("exportMedia", () => {
    it("returns early if no nurseries are found", async () => {
      const localizeSpy = jest.spyOn(entitiesService(), "localizeText");
      await processor.exportMedia(["fake-uuid"], archiver("zip"));
      expect(localizeSpy).not.toHaveBeenCalled();
    });

    it("calls the service with the nursery", async () => {
      const mockSubProcessor = {
        exportMedia: jest.fn()
      } as unknown as NurseryReportProcessor;
      const createSpy = jest.spyOn(entitiesService(), "createEntityProcessor").mockReturnValue(mockSubProcessor);
      const nursery = await NurseryFactory.create();
      const exportSpy = jest.spyOn(entitiesService(), "exportMedia");
      const archive = archiver("zip");
      await processor.exportMedia([nursery.uuid], archive);
      expect(exportSpy).toHaveBeenCalledWith(
        [expect.objectContaining({ id: nursery.id })],
        archive,
        expect.any(Function),
        undefined
      );
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(mockSubProcessor.exportMedia).toHaveBeenCalledTimes(1);
    });
  });

  describe("fuzzySearchMatches", () => {
    it("limits the matches to the given project", async () => {
      setMockedPermissions("framework-hbf");
      const project = await ProjectFactory.create();
      await NurseryFactory.create({ frameworkKey: "hbf", projectId: project.id, name: "Zephyr Mine" });
      await NurseryFactory.create({ frameworkKey: "hbf", name: "Zephyr Other" });

      const matches = await processor.fuzzySearchMatches("zephyr", project.uuid);
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Mine"]);
    });

    it("suggests the project and organisation names that contain the search", async () => {
      setMockedPermissions("framework-hbf");
      const organisation = await OrganisationFactory.create({ name: "Zephyr Org" });
      const project = await ProjectFactory.create({ name: "Zephyr Project", organisationId: organisation.id });
      await NurseryFactory.create({ frameworkKey: "hbf", projectId: project.id, name: "Nursery A" });
      await NurseryFactory.create({ frameworkKey: "hbf", name: "Nursery B" });

      const names = async (term: string) => (await processor.fuzzySearchMatches(term)).map(({ name }) => name);
      expect(await names("zephyr project")).toEqual(["Zephyr Project"]);
      expect(await names("zephyr org")).toEqual(["Zephyr Org"]);
    });

    it("returns the nurseries in the user's frameworks containing the search", async () => {
      setMockedPermissions("framework-hbf");
      await NurseryFactory.create({ frameworkKey: "hbf", name: "Zephyr Nursery" });
      await NurseryFactory.create({ frameworkKey: "ppc", name: "Zephyr Other" });

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Nursery"]);
    });

    it("returns only the nurseries in the user's projects for manage-own", async () => {
      const user = await UserFactory.create();
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: user.id, projectId: project.id });
      await NurseryFactory.create({ projectId: project.id, name: "Zephyr Mine" });
      await NurseryFactory.create({ name: "Zephyr Theirs" });
      mockContextForUser(user, "manage-own");

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Mine"]);
    });

    it("returns only the nurseries in the projects the user manages for projects-manage", async () => {
      const user = await UserFactory.create();
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: user.id, projectId: project.id, isManaging: true });
      await NurseryFactory.create({ projectId: project.id, name: "Zephyr Managed" });
      await NurseryFactory.create({ name: "Zephyr Unmanaged" });
      mockContextForUser(user, "projects-manage");

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Managed"]);
    });

    it("returns nothing when no permission scopes the search", async () => {
      await NurseryFactory.create({ name: "Zephyr Nursery" });
      setMockedPermissions();

      expect(await processor.fuzzySearchMatches("zephyr")).toEqual([]);
    });
  });
});
