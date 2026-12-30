/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { ProjectReport } from "@terramatch-microservices/database/entities";
import { DeepMocked } from "@golevelup/ts-jest";
import { EntitiesService } from "../entities.service";
import { Dictionary, reverse, sortBy, sum } from "lodash";
import { EntityQueryDto } from "../dto/entity-query.dto";
import {
  EntityFormFactory,
  OrganisationFactory,
  ProjectFactory,
  ProjectReportFactory,
  ProjectUserFactory,
  UserFactory,
  TrackingFactory,
  TreeSpeciesFactory
} from "@terramatch-microservices/database/factories";
import { BadRequestException } from "@nestjs/common/exceptions/bad-request.exception";
import { ProjectReportProcessor } from "./project-report.processor";
import { DateTime } from "luxon";
import { PolicyService } from "@terramatch-microservices/common";
import { buildJsonApi } from "@terramatch-microservices/common/util";
import { ProjectReportLightDto } from "../dto/project-report.dto";
import { expectExportAllFiltersManaged, expectExportAllFiltersOwn, mockEntityService } from "./entity.processor.spec";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { mockContextForUser, setMockedPermissions } from "@terramatch-microservices/common/util/testing";
import { TestingModule } from "@nestjs/testing";
import { Response } from "express";
import { InternalServerErrorException, NotFoundException } from "@nestjs/common";
import { Op } from "sequelize";
import archiver from "archiver";

describe("ProjectReportProcessor", () => {
  let module: TestingModule;
  let processor: ProjectReportProcessor;

  const policyService = () => module.get(PolicyService);
  const csvExportService = (): DeepMocked<CsvExportService> => module.get(CsvExportService);
  const entitiesService = () => module.get(EntitiesService);

  beforeEach(async () => {
    await ProjectReport.truncate();

    module = await mockEntityService();
    processor = module.get(EntitiesService).createEntityProcessor("projectReports") as ProjectReportProcessor;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("findMany", () => {
    async function expectProjectReports(
      expected: ProjectReport[],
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

    it("should returns project reports", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: project.id });
      const managedProjectReports = await ProjectReportFactory.createMany(3, { projectId: project.id });
      await ProjectReportFactory.createMany(5);
      await expectProjectReports(managedProjectReports, {}, { permissions: ["manage-own"] });
    });

    it("should returns managed project reports", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({
        userId: policyService().userId,
        projectId: project.id,
        isManaging: true
      });
      await ProjectFactory.create();
      const projectReports = await ProjectReportFactory.createMany(3, { projectId: project.id });
      await ProjectReportFactory.createMany(5);
      await expectProjectReports(projectReports, {}, { permissions: ["projects-manage"] });
    });

    it("should returns framework project reports", async () => {
      const projectReports = await ProjectReportFactory.createMany(3, { frameworkKey: "hbf" });
      await ProjectReportFactory.createMany(3, { frameworkKey: "ppc" });
      for (const p of await ProjectReportFactory.createMany(3, { frameworkKey: "terrafund-non-profits" })) {
        projectReports.push(p);
      }

      await expectProjectReports(
        projectReports,
        {},
        { permissions: ["framework-hbf", "framework-terrafund-non-profits"] }
      );
    });

    it("should return project reports that match the search term", async () => {
      const project1 = await ProjectFactory.create({ name: "Foo Bar" });
      const project2 = await ProjectFactory.create({ name: "Baz Foo" });
      const projectReport1 = await ProjectReportFactory.create({ projectId: project1.id });
      const projectReport2 = await ProjectReportFactory.create({ projectId: project2.id });
      projectReport1.project = await projectReport1.$get("project");
      projectReport2.project = await projectReport2.$get("project");
      await ProjectReportFactory.createMany(3);

      await expectProjectReports([projectReport1, projectReport2], { search: "foo" });
    });

    it("should return project reports filtered by the update request status or project", async () => {
      const p1 = await ProjectFactory.create({ level0Project: ["MX"] });
      const p2 = await ProjectFactory.create({ level0Project: ["CA"] });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: p1.id });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: p2.id });

      const first = await ProjectReportFactory.create({
        title: "first project report",
        status: "approved",
        updateRequestStatus: "pending-approval",
        frameworkKey: "ppc",
        projectId: p1.id
      });
      const second = await ProjectReportFactory.create({
        title: "second project report",
        status: "draft",
        updateRequestStatus: "pending-approval",
        frameworkKey: "ppc",
        projectId: p1.id
      });
      const third = await ProjectReportFactory.create({
        title: "third project report",
        status: "approved",
        updateRequestStatus: "pending-approval",
        frameworkKey: "ppc",
        projectId: p1.id
      });
      const fourth = await ProjectReportFactory.create({
        title: "fourth project report",
        status: "approved",
        updateRequestStatus: "approved",
        frameworkKey: "terrafund-non-profits",
        projectId: p2.id
      });

      await expectProjectReports([first, second, third], { updateRequestStatus: "pending-approval" });

      await expectProjectReports([fourth], { projectUuid: p2.uuid });

      await expectProjectReports([first, second, third], { country: "MX" });
    });

    it("should throw an error if the project uuid is not found", async () => {
      await expect(processor.findMany({ projectUuid: "123" })).rejects.toThrow(BadRequestException);
    });

    it("should sort project reports by title", async () => {
      const projectReportA = await ProjectReportFactory.create({ title: "A Project Report" });
      const projectReportB = await ProjectReportFactory.create({ title: "B Project Report" });
      const projectReportC = await ProjectReportFactory.create({ title: "C Project Report" });
      await expectProjectReports(
        [projectReportA, projectReportB, projectReportC],
        { sort: { field: "title" } },
        { sortField: "title" }
      );
      await expectProjectReports(
        [projectReportA, projectReportB, projectReportC],
        { sort: { field: "title", direction: "ASC" } },
        { sortField: "title" }
      );
      await expectProjectReports(
        [projectReportC, projectReportB, projectReportA],
        { sort: { field: "title", direction: "DESC" } },
        { sortField: "title", sortUp: false }
      );
    });

    it("should sort project reports by project name", async () => {
      const projectA = await ProjectFactory.create({ name: "A Project" });
      const projectB = await ProjectFactory.create({ name: "B Project" });
      const projectC = await ProjectFactory.create({ name: "C Project" });
      const projectReportA = await ProjectReportFactory.create({ projectId: projectA.id });
      const projectReportB = await ProjectReportFactory.create({ projectId: projectB.id });
      const projectReportC = await ProjectReportFactory.create({ projectId: projectC.id });
      await expectProjectReports(
        [projectReportA, projectReportB, projectReportC],
        { sort: { field: "projectName" } },
        { sortField: "projectName" }
      );
      await expectProjectReports(
        [projectReportC, projectReportB, projectReportA],
        { sort: { field: "projectName", direction: "DESC" } },
        { sortField: "projectName" }
      );
    });

    it("should sort project reports by organisation name", async () => {
      const org1 = await OrganisationFactory.create({ name: "A Org" });
      const org2 = await OrganisationFactory.create({ name: "B Org" });
      const org3 = await OrganisationFactory.create({ name: "C Org" });
      const projectA = await ProjectFactory.create({ organisationId: org1.id });
      const projectB = await ProjectFactory.create({ organisationId: org2.id });
      const projectC = await ProjectFactory.create({ organisationId: org3.id });
      projectA.organisation = await projectA.$get("organisation");
      projectB.organisation = await projectB.$get("organisation");
      projectC.organisation = await projectC.$get("organisation");

      const projectReports = [
        await ProjectReportFactory.create({
          projectId: projectA.id
        })
      ];
      projectReports.push(
        await ProjectReportFactory.create({
          projectId: projectB.id
        })
      );
      projectReports.push(
        await ProjectReportFactory.create({
          projectId: projectC.id
        })
      );
      for (const n of projectReports) {
        n.project = await n.$get("project");
      }

      await expectProjectReports(
        projectReports,
        { sort: { field: "organisationName" } },
        { sortField: "organisationName" }
      );
      await expectProjectReports(
        projectReports,
        { sort: { field: "organisationName", direction: "DESC" } },
        { sortField: "organisationName", sortUp: false }
      );
    });

    it("should sort project reports by status", async () => {
      const projectReportA = await ProjectReportFactory.create({ status: "draft" });
      const projectReportB = await ProjectReportFactory.create({ status: "approved" });
      const projectReportC = await ProjectReportFactory.create({ status: "approved" });
      await expectProjectReports(
        [projectReportA, projectReportB, projectReportC],
        { sort: { field: "status" } },
        { sortField: "status" }
      );
      await expectProjectReports(
        [projectReportA, projectReportB, projectReportC],
        { sort: { field: "status", direction: "ASC" } },
        { sortField: "status" }
      );
      await expectProjectReports(
        [projectReportC, projectReportB, projectReportA],
        { sort: { field: "status", direction: "DESC" } },
        { sortField: "status", sortUp: false }
      );
    });

    it("should sort project reports by due date", async () => {
      const projectReportA = await ProjectReportFactory.create({ dueAt: DateTime.now().minus({ days: 1 }).toJSDate() });
      const projectReportB = await ProjectReportFactory.create({
        dueAt: DateTime.now().minus({ days: 10 }).toJSDate()
      });
      const projectReportC = await ProjectReportFactory.create({ dueAt: DateTime.now().minus({ days: 5 }).toJSDate() });
      await expectProjectReports(
        [projectReportA, projectReportC, projectReportB],
        { sort: { field: "dueAt", direction: "DESC" } },
        { sortField: "dueAt", sortUp: false }
      );
      await expectProjectReports(
        [projectReportB, projectReportC, projectReportA],
        { sort: { field: "dueAt", direction: "ASC" } },
        { sortField: "dueAt", sortUp: true }
      );
    });

    it("should sort project reports by submitted at", async () => {
      const now = DateTime.now();
      const projectReportA = await ProjectReportFactory.create({
        submittedAt: now.minus({ minutes: 1 }).toJSDate()
      });
      const projectReportB = await ProjectReportFactory.create({
        submittedAt: now.minus({ minutes: 10 }).toJSDate()
      });
      const projectReportC = await ProjectReportFactory.create({
        submittedAt: now.minus({ minutes: 5 }).toJSDate()
      });
      await expectProjectReports(
        [projectReportA, projectReportC, projectReportB],
        { sort: { field: "submittedAt", direction: "DESC" } },
        { sortField: "submittedAt", sortUp: false }
      );
      await expectProjectReports(
        [projectReportB, projectReportC, projectReportA],
        { sort: { field: "submittedAt", direction: "ASC" } },
        { sortField: "submittedAt", sortUp: true }
      );
    });

    it("should paginate project reports", async () => {
      const projectReports = sortBy(await ProjectReportFactory.createMany(25), "id");
      await expectProjectReports(projectReports.slice(0, 10), { page: { size: 10 } }, { total: projectReports.length });
      await expectProjectReports(
        projectReports.slice(10, 20),
        { page: { size: 10, number: 2 } },
        { total: projectReports.length }
      );
      await expectProjectReports(
        projectReports.slice(20),
        { page: { size: 10, number: 3 } },
        { total: projectReports.length }
      );
    });

    it("should throw an error if the sort field is not recognized", async () => {
      setMockedPermissions();
      await expect(processor.findMany({ sort: { field: "foo" } })).rejects.toThrow(BadRequestException);
    });
  });

  describe("findOne", () => {
    it("should return a requested project report", async () => {
      const projectReport = await ProjectReportFactory.create();
      const result = await processor.findOne(projectReport.uuid);
      expect(result?.id).toBe(projectReport.id);
    });
  });

  describe("getFullDto / getLightDto", () => {
    it.each(["terrafund-cohort-2", "terrafund-landscapes", null])(
      "includes project cohort %s only on the full DTO",
      async cohort => {
        const project = await ProjectFactory.create({ cohort });
        const { uuid } = await ProjectReportFactory.create({ projectId: project.id });
        const entity = await processor.findOne(uuid);
        if (entity == null) throw new Error("Expected ProjectReport");

        expect((await processor.getFullDto(entity)).dto).toHaveProperty("cohort", cohort);
        expect((await processor.getLightDto(entity)).dto).not.toHaveProperty("cohort");
      }
    );

    it("should serialize a Project Report as a light resource (ProjectReportLightDto)", async () => {
      const { uuid } = await ProjectReportFactory.create();
      const projectReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getLightDto(projectReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: true
      });
    });

    it("should include calculated fields in ProjectReportFullDto", async () => {
      const ppcProject = await ProjectFactory.create({ frameworkKey: "ppc" });
      const tfProject = await ProjectFactory.create({ frameworkKey: "terrafund-non-profits" });
      const hbfProject = await ProjectFactory.create({ frameworkKey: "hbf" });

      const { uuid: ppcUuid } = await ProjectReportFactory.create({ projectId: ppcProject.id, frameworkKey: "ppc" });
      const { uuid: tfUuid } = await ProjectReportFactory.create({
        projectId: tfProject.id,
        frameworkKey: "terrafund-non-profits"
      });
      const { uuid: hbfUuid } = await ProjectReportFactory.create({
        projectId: hbfProject.id,
        frameworkKey: "hbf"
      });

      const ppcResult = await processor.getFullDto((await processor.findOne(ppcUuid))!);
      expect(ppcResult.id).toEqual(ppcUuid);
      expect(ppcResult.dto).toMatchObject({
        uuid: ppcUuid,
        lightResource: false,
        projectUuid: ppcProject.uuid
      });

      const tfResult = await processor.getFullDto((await processor.findOne(tfUuid))!);
      expect(tfResult.id).toEqual(tfUuid);
      expect(tfResult.dto).toMatchObject({
        uuid: tfUuid,
        lightResource: false,
        projectUuid: tfProject.uuid
      });

      const hbfResult = await processor.getFullDto((await processor.findOne(hbfUuid))!);
      expect(hbfResult.id).toEqual(hbfUuid);
      expect(hbfResult.dto).toMatchObject({
        uuid: hbfUuid,
        lightResource: false,
        projectUuid: hbfProject.uuid
      });
    });

    it("should include calculated fields in ProjectReportFullDto completion Completed", async () => {
      const project = await ProjectFactory.create();

      const { uuid } = await ProjectReportFactory.create({
        projectId: project.id,
        title: "Project Report",
        completion: 100
      });

      const projectReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getFullDto(projectReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid
      });
    });

    it("should include calculated fields in ProjectReportFullDto completion Not Completed", async () => {
      const project = await ProjectFactory.create();

      const { uuid } = await ProjectReportFactory.create({
        projectId: project.id,
        title: null,
        dueAt: null,
        completion: 0
      });

      const siteReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getFullDto(siteReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid
      });
    });

    it("should include calculated fields in ProjectReportFullDto completion Started", async () => {
      const project = await ProjectFactory.create();

      const { uuid } = await ProjectReportFactory.create({
        projectId: project.id,
        title: "",
        dueAt: null,
        completion: 50
      });

      const siteReport = await processor.findOne(uuid);
      const { id, dto } = await processor.getFullDto(siteReport!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid
      });
    });

    it("resolves planting status as completed from community progress answer", async () => {
      const project = await ProjectFactory.create();
      const { uuid } = await ProjectReportFactory.create({
        projectId: project.id,
        plantingStatus: null,
        landscapeCommunityContribution: null,
        communityProgress: "Yes"
      });

      const report = await processor.findOne(uuid);
      const { dto } = await processor.getFullDto(report!);

      expect(dto.plantingStatus).toBe("completed");
      expect(dto.landscapeCommunityContribution).toBeNull();
      expect(dto.communityProgress).toBe("Yes");
    });

    it("keeps null planting status for non-completed community progress text", async () => {
      const project = await ProjectFactory.create();
      const { uuid } = await ProjectReportFactory.create({
        projectId: project.id,
        plantingStatus: null,
        landscapeCommunityContribution: "trees progress",
        communityProgress: "Planting still in progress"
      });

      const report = await processor.findOne(uuid);
      const { dto } = await processor.getFullDto(report!);

      expect(dto.plantingStatus).toBeNull();
      expect(dto.landscapeCommunityContribution).toBe("trees progress");
      expect(dto.communityProgress).toBe("Planting still in progress");
    });

    it("falls back to completed contribution text when hidden values clear contribution", async () => {
      const project = await ProjectFactory.create();
      const { uuid } = await ProjectReportFactory.create({
        projectId: project.id,
        plantingStatus: "completed",
        landscapeCommunityContribution: null,
        communityProgress: null
      });
      const processorWithEntitiesService = processor as ProjectReportProcessor & {
        entitiesService: Pick<EntitiesService, "removeHiddenValues">;
      };
      jest
        .spyOn(processorWithEntitiesService.entitiesService, "removeHiddenValues")
        .mockImplementation(async (_model, dto) => {
          const maybeDto = dto as { landscapeCommunityContribution?: string | null };
          maybeDto.landscapeCommunityContribution = null;
        });

      const report = await processor.findOne(uuid);
      const { dto } = await processor.getFullDto(report!);

      expect(dto.plantingStatus).toBe("completed");
      expect(dto.landscapeCommunityContribution).toBe("completed");
    });
  });

  describe("processSideload", () => {
    it("should include sideloaded demographics", async () => {
      const projectReport = await ProjectReportFactory.create();
      await TrackingFactory.projectReportWorkday(projectReport).create();
      await TrackingFactory.projectReportJobs(projectReport).create();

      setMockedPermissions(`framework-${projectReport.frameworkKey}`);
      const document = buildJsonApi(ProjectReportLightDto);
      await processor.addIndex(document, {
        sideloads: [{ entity: "trackings", pageSize: 5 }]
      });

      const result = document.serialize();
      expect(result.included?.length).toBe(2);
      expect(result.included!.filter(({ type }) => type === "trackings").length).toBe(2);
    });
  });

  describe("export", () => {
    it("throws if the report is not found", async () => {
      await expect(processor.export("fake-uuid", {} as Response)).rejects.toThrow(NotFoundException);
    });

    it("throws if the report is missing a framework key", async () => {
      const report = await ProjectReportFactory.create({ frameworkKey: null });
      await expect(processor.export(report.uuid, {} as Response)).rejects.toThrow(InternalServerErrorException);
    });

    it("calls entity export", async () => {
      const report = await ProjectReportFactory.create({ frameworkKey: "ppc" });
      const exportSpy = jest.spyOn(entitiesService(), "entityExport").mockResolvedValue();
      await processor.export(report.uuid, {} as Response);
      expect(exportSpy).toHaveBeenCalledWith(
        "projectReports",
        expect.anything(),
        [expect.objectContaining({ uuid: report.uuid })],
        expect.anything()
      );
    });
  });

  describe("exportAll", () => {
    it("throws if the framework key is missing", async () => {
      await expect(processor.exportAll({})).rejects.toThrow("Framework key not found");
    });

    it("writes all project reports to the CSV", async () => {
      setMockedPermissions("framework-ppc");
      await ProjectReport.truncate();
      const orgs = [
        await OrganisationFactory.create({ type: "non-profit-organization" }),
        await OrganisationFactory.create({ type: "for-profit-organization" })
      ];
      const projects = [
        await ProjectFactory.create({ organisationId: orgs[0].id, frameworkKey: "ppc" }),
        await ProjectFactory.create({ organisationId: orgs[1].id, frameworkKey: "ppc" })
      ];
      const reports = [
        await ProjectReportFactory.create({ projectId: projects[0].id, frameworkKey: "ppc" }),
        await ProjectReportFactory.create({ projectId: projects[1].id, frameworkKey: "ppc" }),
        await ProjectReportFactory.create({ projectId: projects[1].id, frameworkKey: "ppc" })
      ];
      // non framework reports should be ignored
      await ProjectReportFactory.create({ frameworkKey: "terrafund-non-profits" });
      await EntityFormFactory.projectReport(reports[0]).create();

      // For PPC, we do some calculations based on trees planted in the project reports
      const firstReportSum = sum(
        (await TreeSpeciesFactory.projectReportNurserySeedling(reports[1]).createMany(2)).map(({ amount }) => amount)
      );
      // make sure this report is "older" than the next
      reports[1].setDataValue("createdAt", DateTime.fromJSDate(reports[1].createdAt).minus({ days: 1 }));
      await reports[1].save();
      const secondReportSum = sum(
        (await TreeSpeciesFactory.projectReportNurserySeedling(reports[2]).createMany(2)).map(({ amount }) => amount)
      );

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ frameworkKey: "ppc" });

      expect(addRow).toHaveBeenCalledTimes(3);
      const [result1, additional1] = addRow.mock.calls[0] as [ProjectReport, Dictionary<unknown>];
      expect(result1).toMatchObject({ uuid: reports[0].uuid });
      expect(result1.projectName).toEqual(projects[0].name);
      expect(result1.organisationReadableType).toEqual("Non Profit Organization");
      expect(result1.organisationName).toEqual(orgs[0].name);
      expect(additional1).toMatchObject({ totalSeedlingsGrownReport: null, totalSeedlingsGrown: null });
      const [result2, additional2] = addRow.mock.calls[1] as [ProjectReport, Dictionary<unknown>];
      expect(result2).toMatchObject({ uuid: reports[1].uuid });
      expect(result2.projectName).toEqual(projects[1].name);
      expect(result2.organisationReadableType).toEqual("For Profit Organization");
      expect(result2.organisationName).toEqual(orgs[1].name);
      expect(additional2).toMatchObject({
        totalSeedlingsGrownReport: firstReportSum,
        totalSeedlingsGrown: firstReportSum
      });
      const [result3, additional3] = addRow.mock.calls[2] as [ProjectReport, Dictionary<unknown>];
      expect(result3).toMatchObject({ uuid: reports[2].uuid });
      expect(result3.projectName).toEqual(projects[1].name);
      expect(result3.organisationReadableType).toEqual("For Profit Organization");
      expect(result3.organisationName).toEqual(orgs[1].name);
      expect(additional3).toMatchObject({
        totalSeedlingsGrownReport: secondReportSum,
        totalSeedlingsGrown: firstReportSum + secondReportSum
      });
    });

    it("writes project project reports to the CSV", async () => {
      await ProjectReport.truncate();
      const org = await OrganisationFactory.create({ type: "non-profit-organization" });
      const projects = [
        await ProjectFactory.create({ organisationId: org.id, frameworkKey: "ppc" }),
        await ProjectFactory.create({ organisationId: org.id, frameworkKey: "ppc" })
      ];
      const reports = [
        await ProjectReportFactory.create({ projectId: projects[0].id, frameworkKey: "ppc" }),
        await ProjectReportFactory.create({ projectId: projects[1].id, frameworkKey: "ppc" }),
        await ProjectReportFactory.create({ projectId: projects[1].id, frameworkKey: "ppc" })
      ];
      await EntityFormFactory.projectReport(reports[0]).create();

      // For PPC, we do some calculations based on trees planted in the project reports
      const firstReportSum = sum(
        (await TreeSpeciesFactory.projectReportNurserySeedling(reports[1]).createMany(2)).map(({ amount }) => amount)
      );
      // make sure this report is "older" than the next
      reports[1].setDataValue("createdAt", DateTime.fromJSDate(reports[1].createdAt).minus({ days: 1 }));
      await reports[1].save();
      const secondReportSum = sum(
        (await TreeSpeciesFactory.projectReportNurserySeedling(reports[2]).createMany(2)).map(({ amount }) => amount)
      );

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ projectUuid: projects[1].uuid });

      expect(addRow).toHaveBeenCalledTimes(2);
      const [result1, additional1] = addRow.mock.calls[0] as [ProjectReport, Dictionary<unknown>];
      expect(result1).toMatchObject({ uuid: reports[1].uuid });
      expect(result1.projectName).toEqual(projects[1].name);
      expect(result1.organisationReadableType).toEqual("Non Profit Organization");
      expect(result1.organisationName).toEqual(org.name);
      expect(additional1).toMatchObject({
        totalSeedlingsGrownReport: firstReportSum,
        totalSeedlingsGrown: firstReportSum
      });
      const [result2, additional2] = addRow.mock.calls[1] as [ProjectReport, Dictionary<unknown>];
      expect(result2).toMatchObject({ uuid: reports[2].uuid });
      expect(result2.projectName).toEqual(projects[1].name);
      expect(result2.organisationReadableType).toEqual("Non Profit Organization");
      expect(result2.organisationName).toEqual(org.name);
      expect(additional2).toMatchObject({
        totalSeedlingsGrownReport: secondReportSum,
        totalSeedlingsGrown: firstReportSum + secondReportSum
      });
    });

    it("writes only the selected project reports to the CSV", async () => {
      await ProjectReport.truncate();
      const org = await OrganisationFactory.create({ type: "non-profit-organization" });
      const project = await ProjectFactory.create({ organisationId: org.id, frameworkKey: "ppc" });
      const reports = await ProjectReportFactory.createMany(3, { projectId: project.id, frameworkKey: "ppc" });
      await EntityFormFactory.projectReport(reports[0]).create();
      jest.spyOn(entitiesService(), "authorize").mockResolvedValue();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ uuids: [reports[0].uuid, reports[2].uuid] });

      expect(addRow).toHaveBeenCalledTimes(2);
      expect(addRow.mock.calls.map(([report]) => (report as ProjectReport).uuid).sort()).toEqual(
        [reports[0].uuid, reports[2].uuid].sort()
      );
    });

    it("returns early when selected project report uuids match nothing", async () => {
      const localizeSpy = jest.spyOn(entitiesService(), "localizeText");
      await processor.exportAll({ uuids: ["00000000-0000-4000-8000-000000000000"] });
      expect(localizeSpy).not.toHaveBeenCalled();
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
    it("returns early if no reports are found", async () => {
      const localizeSpy = jest.spyOn(entitiesService(), "localizeText");
      await processor.exportMedia(["fake-uuid"], archiver("zip"));
      expect(localizeSpy).not.toHaveBeenCalled();
    });

    it("calls the service with the report", async () => {
      const report = await ProjectReportFactory.create();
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
      const project = await ProjectFactory.create({ frameworkKey: "hbf" });
      await ProjectReportFactory.create({ projectId: project.id, frameworkKey: "hbf", title: "Zephyr Mine" });
      const other = await ProjectFactory.create({ frameworkKey: "hbf" });
      await ProjectReportFactory.create({ projectId: other.id, frameworkKey: "hbf", title: "Zephyr Other" });

      const matches = await processor.fuzzySearchMatches("zephyr", project.uuid);
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Mine"]);
    });

    it("suggests the project and organisation names of the reports' projects", async () => {
      setMockedPermissions("framework-hbf");
      const organisation = await OrganisationFactory.create({ name: "Zephyr Org" });
      const project = await ProjectFactory.create({
        name: "Zephyr Project",
        organisationId: organisation.id,
        frameworkKey: "hbf"
      });
      await ProjectReportFactory.create({ projectId: project.id, frameworkKey: "hbf", title: "Report A" });

      const names = async (term: string) => (await processor.fuzzySearchMatches(term)).map(({ name }) => name);
      expect(await names("zephyr project")).toEqual(["Zephyr Project"]);
      expect(await names("zephyr org")).toEqual(["Zephyr Org"]);
    });

    it("returns the reports in the user's frameworks containing the search", async () => {
      setMockedPermissions("framework-hbf");
      const project = await ProjectFactory.create();
      await ProjectReportFactory.create({ projectId: project.id, frameworkKey: "hbf", title: "Zephyr Report" });
      await ProjectReportFactory.create({ projectId: project.id, frameworkKey: "ppc", title: "Zephyr Other" });

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Report"]);
    });

    it("returns only the reports of the user's projects for manage-own", async () => {
      const user = await UserFactory.create();
      const mine = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: user.id, projectId: mine.id });
      await ProjectReportFactory.create({ projectId: mine.id, title: "Zephyr Mine" });
      const theirs = await ProjectFactory.create();
      await ProjectReportFactory.create({ projectId: theirs.id, title: "Zephyr Theirs" });
      mockContextForUser(user, "manage-own");

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Mine"]);
    });

    it("returns only the reports of the projects the user manages for projects-manage", async () => {
      const user = await UserFactory.create();
      const managed = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: user.id, projectId: managed.id, isManaging: true });
      await ProjectReportFactory.create({ projectId: managed.id, title: "Zephyr Managed" });
      const unmanaged = await ProjectFactory.create();
      await ProjectReportFactory.create({ projectId: unmanaged.id, title: "Zephyr Unmanaged" });
      mockContextForUser(user, "projects-manage");

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Managed"]);
    });

    it("returns nothing when no permission scopes the search", async () => {
      const project = await ProjectFactory.create();
      await ProjectReportFactory.create({ projectId: project.id, title: "Zephyr Report" });
      setMockedPermissions();

      expect(await processor.fuzzySearchMatches("zephyr")).toEqual([]);
    });
  });
});
