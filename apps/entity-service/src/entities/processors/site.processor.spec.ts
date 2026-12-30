/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { ScheduledJob, Site, SiteReport } from "@terramatch-microservices/database/entities";
import { Response } from "express";
import { DeepMocked } from "@golevelup/ts-jest";
import { EntitiesService } from "../entities.service";
import { SiteProcessor } from "./site.processor";
import { reverse, sortBy } from "lodash";
import { EntityQueryDto } from "../dto/entity-query.dto";
import {
  EntityFormFactory,
  FrameworkFactory,
  OrganisationFactory,
  ProjectFactory,
  ProjectUserFactory,
  UserFactory,
  SiteFactory,
  TaskFactory
} from "@terramatch-microservices/database/factories";
import { BadRequestException } from "@nestjs/common/exceptions/bad-request.exception";
import { PolicyService } from "@terramatch-microservices/common";
import { SiteLightDto } from "../dto/site.dto";
import { buildJsonApi } from "@terramatch-microservices/common/util";
import { SiteReportFactory } from "@terramatch-microservices/database/factories/site-report.factory";
import { TrackingEntryFactory } from "@terramatch-microservices/database/factories/tracking-entry.factory";
import { TrackingFactory } from "@terramatch-microservices/database/factories/tracking.factory";
import { TreeSpeciesFactory } from "@terramatch-microservices/database/factories/tree-species.factory";
import { SeedingFactory } from "@terramatch-microservices/database/factories/seeding.factory";
import { InternalServerErrorException, NotAcceptableException, NotFoundException } from "@nestjs/common";
import { DateTime } from "luxon";
import { faker } from "@faker-js/faker";
import { ScheduledJobFactory } from "@terramatch-microservices/database/factories/scheduled-job.factory";
import { expectExportAllFiltersManaged, expectExportAllFiltersOwn, mockEntityService } from "./entity.processor.spec";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { mockContextForUser, serialize, setMockedPermissions } from "@terramatch-microservices/common/util/testing";
import { EntitySearchResultDto } from "../dto/entity-search.dto";
import { JsonApiDocument, Resource } from "@terramatch-microservices/common/util";
import { Op } from "sequelize";
import { FrameworkKey } from "@terramatch-microservices/database/constants";
import { TestingModule } from "@nestjs/testing";
import { SiteReportProcessor } from "./site-report.processor";
import archiver, { Archiver } from "archiver";
import { ConfigService } from "@nestjs/config";

describe("SiteProcessor", () => {
  let module: TestingModule;
  let processor: SiteProcessor;

  const policyService = () => module.get(PolicyService);
  const csvExportService = (): DeepMocked<CsvExportService> => module.get(CsvExportService);
  const entitiesService = () => module.get(EntitiesService);
  const configService = (): DeepMocked<ConfigService> => module.get(ConfigService);

  beforeEach(async () => {
    await Site.truncate();

    module = await mockEntityService();
    processor = module.get(EntitiesService).createEntityProcessor("sites") as SiteProcessor;
  });

  afterEach(async () => {
    jest.resetAllMocks();
  });

  describe("findMany", () => {
    async function expectSites(
      expected: Site[],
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

    it("should returns sites", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: project.id });
      const managedSites = await SiteFactory.createMany(3, { projectId: project.id });
      await SiteFactory.createMany(5);
      await expectSites(managedSites, {}, { permissions: ["manage-own"] });
    });

    it("should returns managed sites", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({
        userId: policyService().userId,
        projectId: project.id,
        isManaging: true
      });
      await ProjectFactory.create();
      const sites = await SiteFactory.createMany(3, { projectId: project.id });
      await SiteFactory.createMany(5);
      await expectSites(sites, {}, { permissions: ["projects-manage"] });
    });

    it("should returns framework sites", async () => {
      const sites = await SiteFactory.createMany(3, { frameworkKey: "hbf" });
      await SiteFactory.createMany(3, { frameworkKey: "ppc" });
      for (const p of await SiteFactory.createMany(3, { frameworkKey: "terrafund-non-profits" })) {
        sites.push(p);
      }

      await expectSites(sites, {}, { permissions: ["framework-hbf", "framework-terrafund-non-profits"] });
    });

    it("filters", async () => {
      const p1 = await ProjectFactory.create({ level0Project: ["MX"] });
      const p2 = await ProjectFactory.create({ country: "MX", level0Project: ["CA"] });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: p1.id });
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: p2.id });

      const first = await SiteFactory.create({
        name: "first site",
        status: "approved",
        updateRequestStatus: "pending-approval",
        projectId: p1.id
      });
      const second = await SiteFactory.create({
        name: "second site",
        status: "draft",
        updateRequestStatus: "pending-approval",
        projectId: p1.id
      });
      const third = await SiteFactory.create({
        name: "third site",
        status: "approved",
        updateRequestStatus: "pending-approval",
        projectId: p1.id
      });
      const fourth = await SiteFactory.create({
        name: "fourth site",
        status: "approved",
        updateRequestStatus: "approved",
        projectId: p2.id
      });

      await expectSites([first, second, third], { updateRequestStatus: "pending-approval" });

      await expectSites([fourth], { projectUuid: p2.uuid });

      await expectSites([fourth], { country: "CA" });
    });

    it("filters to the sites that need action", async () => {
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: policyService().userId, projectId: project.id });
      const projectId = project.id;

      const draft = await SiteFactory.create({ projectId, status: "draft", updateRequestStatus: null });
      const informationRequired = await SiteFactory.create({
        projectId,
        status: "information-required",
        updateRequestStatus: null
      });
      const updateInformationRequired = await SiteFactory.create({
        projectId,
        status: "approved",
        updateRequestStatus: "information-required"
      });
      await SiteFactory.create({ projectId, status: "pending-approval", updateRequestStatus: null });
      await SiteFactory.create({ projectId, status: "approved", updateRequestStatus: "draft" });
      await SiteFactory.create({ projectId, status: "approved", updateRequestStatus: "pending-approval" });

      await expectSites([draft, informationRequired, updateInformationRequired], { needsAction: true });
      // The main status and the update request status are separate groups.
      await expectSites([informationRequired], { needsAction: true, status: ["information-required"] });
      await expectSites([updateInformationRequired], {
        needsAction: true,
        status: ["approved"],
        updateRequestStatus: ["information-required"]
      });
      await expectSites([], { needsAction: true, status: ["pending-approval"] });
    });

    it("filters by the latest approved non-null plantingStatus", async () => {
      const inProgress = await SiteFactory.create();
      const completed = await SiteFactory.create();
      const unapprovedNewer = await SiteFactory.create();
      const nullLatestApproved = await SiteFactory.create();

      await SiteReportFactory.create({
        siteId: inProgress.id,
        status: "approved",
        dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
        plantingStatus: "in-progress"
      });
      await SiteReportFactory.create({
        siteId: inProgress.id,
        status: "draft",
        dueAt: DateTime.now().toJSDate(),
        plantingStatus: "completed"
      });

      await SiteReportFactory.create({
        siteId: completed.id,
        status: "approved",
        dueAt: DateTime.now().toJSDate(),
        plantingStatus: "completed"
      });

      await SiteReportFactory.create({
        siteId: unapprovedNewer.id,
        status: "approved",
        dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
        plantingStatus: "in-progress"
      });
      await SiteReportFactory.create({
        siteId: unapprovedNewer.id,
        status: "information-required",
        dueAt: DateTime.now().toJSDate(),
        plantingStatus: "completed"
      });

      await SiteReportFactory.create({
        siteId: nullLatestApproved.id,
        status: "approved",
        dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
        plantingStatus: "in-progress"
      });
      await SiteReportFactory.create({
        siteId: nullLatestApproved.id,
        status: "approved",
        dueAt: DateTime.now().toJSDate(),
        plantingStatus: null
      });

      await expectSites([inProgress, unapprovedNewer, nullLatestApproved], { plantingStatus: "in-progress" });
      await expectSites([completed], { plantingStatus: "completed" });
    });

    it("should throw an error if the project uuid is not found", async () => {
      await expect(processor.findMany({ projectUuid: "123" })).rejects.toThrow(BadRequestException);
    });

    it("sorts by name", async () => {
      const siteA = await SiteFactory.create({ name: "A Site" });
      const siteB = await SiteFactory.create({ name: "B Site" });
      const siteC = await SiteFactory.create({ name: "C Site" });
      await expectSites([siteA, siteB, siteC], { sort: { field: "name" } }, { sortField: "name" });
      await expectSites([siteA, siteB, siteC], { sort: { field: "name", direction: "ASC" } }, { sortField: "name" });
      await expectSites(
        [siteC, siteB, siteA],
        { sort: { field: "name", direction: "DESC" } },
        { sortField: "name", sortUp: false }
      );
    });

    it("sorts by project name", async () => {
      const projectA = await ProjectFactory.create({ name: "A Project" });
      const projectB = await ProjectFactory.create({ name: "B Project" });
      const projectC = await ProjectFactory.create({ name: "C Project" });
      const siteA = await SiteFactory.create({ projectId: projectA.id });
      const siteB = await SiteFactory.create({ projectId: projectB.id });
      const siteC = await SiteFactory.create({ projectId: projectC.id });
      await expectSites([siteA, siteB, siteC], { sort: { field: "projectName" } }, { sortField: "projectName" });
      await expectSites(
        [siteC, siteB, siteA],
        { sort: { field: "projectName", direction: "DESC" } },
        { sortField: "projectName" }
      );
    });

    it("should throw an error if the sort field is not recognized", async () => {
      setMockedPermissions();
      await expect(processor.findMany({ sort: { field: "foo" } })).rejects.toThrow(BadRequestException);
    });

    it("should support search", async () => {
      const project = await ProjectFactory.create({ name: "Fancy Project" });
      const site = await SiteFactory.create({ name: "Boring Site", projectId: project.id });

      await expectSites([site], { search: "Fancy" });
      await expectSites([], { searchFilter: "Fancy" });
      await expectSites([site], { search: "Boring" });
      await expectSites([site], { searchFilter: "Boring" });
    });

    it("should support search by organisation name", async () => {
      const organisation = await OrganisationFactory.create({ name: "Quokka Org" });
      const project = await ProjectFactory.create({ name: "Plain Project", organisationId: organisation.id });
      const site = await SiteFactory.create({ name: "Plain Site", projectId: project.id });

      await expectSites([site], { search: "Quokka" });
    });

    describe("processSideloads", () => {
      it("should throw", async () => {
        setMockedPermissions("framework-terrafund-non-profits");
        await SiteFactory.create({ frameworkKey: "terrafund-non-profits" });
        await expect(
          processor.addIndex(buildJsonApi(SiteLightDto), { sideloads: [{ entity: "siteReports", pageSize: 1 }] })
        ).rejects.toThrow(BadRequestException);
      });
    });
  });

  describe("fuzzySearchMatches", () => {
    const search = async (term: string) => {
      const document = buildJsonApi(EntitySearchResultDto, { forceDataArray: true });
      for (const { uuid, name } of await processor.fuzzySearchMatches(term)) {
        document.addData(uuid, new EntitySearchResultDto({ uuid, name }));
      }
      return serialize(document);
    };
    const names = (result: JsonApiDocument) => (result.data as Resource[]).map(({ attributes }) => attributes.name);

    it("returns sites in the user's frameworks containing the search anywhere in the name, shortest first", async () => {
      setMockedPermissions("framework-hbf");
      await SiteFactory.create({ frameworkKey: "hbf", name: "North Forest Restoration" });
      await SiteFactory.create({ frameworkKey: "hbf", name: "Forest Edge" });
      await SiteFactory.create({ frameworkKey: "hbf", name: "Rainforest" });
      await SiteFactory.create({ frameworkKey: "ppc", name: "Forest Valley" });

      const result = await search("fore");
      expect(names(result)).toEqual(["Rainforest", "Forest Edge", "North Forest Restoration"]);
    });

    it("limits the matches to the given project", async () => {
      setMockedPermissions("framework-hbf");
      const project = await ProjectFactory.create();
      await SiteFactory.create({ frameworkKey: "hbf", projectId: project.id, name: "Zephyr Mine" });
      await SiteFactory.create({ frameworkKey: "hbf", name: "Zephyr Other" });

      const matches = await processor.fuzzySearchMatches("zephyr", project.uuid);
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Mine"]);
    });

    it("suggests the project and organisation names that contain the search", async () => {
      setMockedPermissions("framework-hbf");
      const organisation = await OrganisationFactory.create({ name: "Zephyr Org" });
      const project = await ProjectFactory.create({ name: "Zephyr Project", organisationId: organisation.id });
      await SiteFactory.create({ frameworkKey: "hbf", projectId: project.id, name: "Site A" });
      await SiteFactory.create({ frameworkKey: "hbf", name: "Site B" });

      expect(names(await search("zephyr project"))).toEqual(["Zephyr Project"]);
      expect(names(await search("zephyr org"))).toEqual(["Zephyr Org"]);
    });

    it("returns only sites in the user's projects for manage-own", async () => {
      const user = await UserFactory.create();
      mockContextForUser(user, "manage-own");
      const project = await ProjectFactory.create();
      await ProjectUserFactory.create({ userId: user.id, projectId: project.id });
      await SiteFactory.create({ projectId: project.id, name: "Forest Edge" });
      await SiteFactory.create({ name: "Forest Valley" });

      expect(names(await search("forest"))).toEqual(["Forest Edge"]);
    });

    it("leaves out the matching sites the user may not read", async () => {
      setMockedPermissions();
      await SiteFactory.create({ name: "Forest Edge" });
      expect(names(await search("forest"))).toEqual([]);
    });
  });

  describe("findOne", () => {
    it("should return a requested site", async () => {
      const site = await SiteFactory.create();
      const result = await processor.findOne(site.uuid);
      expect(result?.id).toBe(site.id);
    });
  });

  describe("DTOs", () => {
    it.each(["terrafund-cohort-2", "terrafund-landscapes", null])(
      "includes project cohort %s only on the full DTO",
      async cohort => {
        const project = await ProjectFactory.create({ cohort });
        const { uuid } = await SiteFactory.create({ projectId: project.id });
        const entity = await processor.findOne(uuid);
        if (entity == null) throw new Error("Expected Site");

        expect((await processor.getFullDto(entity)).dto).toHaveProperty("cohort", cohort);
        expect((await processor.getLightDto(entity)).dto).not.toHaveProperty("cohort");
      }
    );

    it("should serialize a Site as a light resource (SiteLightDto)", async () => {
      const { uuid } = await SiteFactory.create();
      const site = await processor.findOne(uuid);
      const { id, dto } = await processor.getLightDto(site!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: true
      });
    });
    it("should includes calculated fields in SiteFullDto", async () => {
      const project = await ProjectFactory.create();

      const { uuid } = await SiteFactory.create({
        projectId: project.id
      });

      const site = await processor.findOne(uuid);
      const { id, dto } = await processor.getFullDto(site!);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        projectUuid: project.uuid,
        treesRestoredPpc: 0
      });
    });

    it("should include landTenureApproach in SiteFullDto when set", async () => {
      const project = await ProjectFactory.create();
      const { uuid } = await SiteFactory.create({
        projectId: project.id,
        landTenureApproach: "Lease agreements with smallholders"
      });
      const site = await processor.findOne(uuid);
      const { dto } = await processor.getFullDto(site!);
      expect(dto.landTenureApproach).toBe("Lease agreements with smallholders");
    });

    describe("plantingStatus", () => {
      it("uses plantingStatus from the most recent approved report (by dueAt)", async () => {
        const { id: siteId, uuid } = await SiteFactory.create();

        await SiteReportFactory.create({
          siteId,
          status: "approved",
          dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
          plantingStatus: "in-progress"
        });
        await SiteReportFactory.create({
          siteId,
          status: "draft",
          dueAt: DateTime.now().toJSDate(),
          plantingStatus: "completed"
        });

        const site = await processor.findOne(uuid);
        const { dto: fullDto } = await processor.getFullDto(site!);
        expect(fullDto.plantingStatus).toBe("in-progress");

        const { dto: lightDto } = await processor.getLightDto(site!);
        expect(lightDto.plantingStatus).toBe("in-progress");

        const [{ dto: indexDto }] = await processor.getLightDtos([site!]);
        expect(indexDto.plantingStatus).toBe("in-progress");
      });

      it("ignores a newer approved report with null plantingStatus", async () => {
        const { id: siteId, uuid } = await SiteFactory.create();

        await SiteReportFactory.create({
          siteId,
          status: "approved",
          dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
          plantingStatus: "in-progress"
        });
        await SiteReportFactory.create({
          siteId,
          status: "approved",
          dueAt: DateTime.now().toJSDate(),
          plantingStatus: null
        });

        const site = await processor.findOne(uuid);
        const { dto: fullDto } = await processor.getFullDto(site!);
        expect(fullDto.plantingStatus).toBe("in-progress");

        const [{ dto: indexDto }] = await processor.getLightDtos([site!]);
        expect(indexDto.plantingStatus).toBe("in-progress");
      });
    });

    it("includes combined workdays in light DTOs, matching the full DTO", async () => {
      const { id: siteId, uuid } = await SiteFactory.create();
      await SiteReportFactory.create({
        siteId,
        status: "approved",
        dueAt: new Date("2024-01-01"),
        workdaysPaid: 3,
        workdaysVolunteer: 2
      });
      await SiteReportFactory.create({
        siteId,
        status: "draft",
        dueAt: new Date("2024-01-01"),
        workdaysPaid: 10,
        workdaysVolunteer: 10
      });

      const site = await processor.findOne(uuid);
      const { dto: fullDto } = await processor.getFullDto(site!);
      const { dto: lightDto } = await processor.getLightDto(site!);
      const [{ dto: indexDto }] = await processor.getLightDtos([site!]);
      const progressMetrics = await processor.getProgressMetrics([site!]);

      expect(fullDto.combinedWorkdayCount).toBe(5);
      expect(lightDto.combinedWorkdayCount).toBe(5);
      expect(indexDto.combinedWorkdayCount).toBe(5);
      expect(progressMetrics.get(uuid)?.combinedWorkdayCount).toBe(5);
    });

    it("counts demographic workdays from tracking entries for reports due after the cutoff", async () => {
      const { id: siteId, uuid } = await SiteFactory.create();
      const report = await SiteReportFactory.create({
        siteId,
        status: "approved",
        dueAt: new Date("2025-01-01"),
        workdaysPaid: 0,
        workdaysVolunteer: 0
      });
      const tracking = await TrackingFactory.siteReportWorkday(report).create();
      await TrackingEntryFactory.gender(tracking).create({ amount: 4 });
      await TrackingEntryFactory.gender(tracking).create({ amount: 6 });

      const [{ dto: indexDto }] = await processor.getLightDtos([(await processor.findOne(uuid))!]);

      expect(indexDto.combinedWorkdayCount).toBe(10);
    });

    it("computes treesRestoredPpc per site, matching the full DTO", async () => {
      const project = await ProjectFactory.create({ survivalRate: 50, directSeedingSurvivalRate: 10 });
      const { id: siteId, uuid } = await SiteFactory.create({ projectId: project.id });
      const report = await SiteReportFactory.create({
        siteId,
        status: "approved",
        dueAt: new Date("2025-01-01"),
        numTreesRegenerating: 7
      });
      await TreeSpeciesFactory.siteReportTreePlanted(report).create({ amount: 100 });
      await SeedingFactory.siteReport(report).create({ amount: 20 });

      const site = await processor.findOne(uuid);
      const { dto: fullDto } = await processor.getFullDto(site!);
      const [{ dto: indexDto }] = await processor.getLightDtos([site!]);
      const progressMetrics = await processor.getProgressMetrics([site!]);

      // 7 regenerated + 100 planted × 50% + 20 seeds × 10%
      expect(fullDto.treesRestoredPpc).toBe(59);
      expect(indexDto.treesRestoredPpc).toBe(59);
      expect(progressMetrics.get(uuid)?.treesRestoredPpc).toBe(59);
    });
  });

  describe("delete", () => {
    it("should allow an admin to delete a site", async () => {
      const user = await UserFactory.create();
      const site = await SiteFactory.create();
      mockContextForUser(user, "manage-own");
      await processor.delete(site);
      expect(site.deletedAt).not.toBeNull();
    });

    it("should not allow a non-admin to delete a non-draft site", async () => {
      const user = await UserFactory.create();
      const site = await SiteFactory.create({ status: "approved" });
      mockContextForUser(user, "manage-own");
      await expect(processor.delete(site)).rejects.toThrow(NotAcceptableException);
    });

    it("should allow a non-admin to delete a draft site even if it has reports", async () => {
      const user = await UserFactory.create();
      const site = await SiteFactory.create({ status: "draft" });
      await SiteReportFactory.create({ siteId: site.id });
      mockContextForUser(user, "manage-own");
      await processor.delete(site);
      expect(site.deletedAt).not.toBeNull();
    });

    it("should allow a non-admin to delete a draft site if it has no reports", async () => {
      const user = await UserFactory.create();
      const site = await SiteFactory.create({ status: "draft" });
      mockContextForUser(user, "manage-own");
      await processor.delete(site);
      expect(site.deletedAt).not.toBeNull();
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
      setMockedPermissions(`framework-${project.frameworkKey}`);
      const site = await processor.create({ parentUuid: project.uuid });
      expect(site.projectId).toBe(project.id);
      expect(site.frameworkKey).toBe(project.frameworkKey);
      const report = await SiteReport.findOne({ where: { siteId: site.id } });
      expect(report).toBeNull();
    });

    it("creates a report with a future due task", async () => {
      const project = await ProjectFactory.create();
      await FrameworkFactory.create({ slug: project.frameworkKey, siteReportFormUuid: faker.string.uuid() });
      const task = await TaskFactory.create({
        projectId: project.id,
        dueAt: DateTime.now().plus({ days: 5 }).set({ millisecond: 0 }).toJSDate()
      });
      setMockedPermissions(`framework-${project.frameworkKey}`);
      const site = await processor.create({ parentUuid: project.uuid });
      const report = await SiteReport.findOne({ where: { siteId: site.id } });
      expect(report?.taskId).toBe(task.id);
      expect(report?.dueAt).toEqual(task.dueAt);
    });

    it("creates a report with a recently due task", async () => {
      const project = await ProjectFactory.create();
      await FrameworkFactory.create({ slug: project.frameworkKey, siteReportFormUuid: faker.string.uuid() });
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
      setMockedPermissions(`framework-${project.frameworkKey}`);
      const site = await processor.create({ parentUuid: project.uuid });
      const report = await SiteReport.findOne({ where: { siteId: site.id } });
      expect(report?.taskId).toBe(task.id);
      expect(report?.dueAt).toEqual(task.dueAt);
    });
    it("does not create a report if the framework has no site report form", async () => {
      const project = await ProjectFactory.create({ frameworkKey: "no-site-reports" as FrameworkKey });
      await FrameworkFactory.create({ slug: project.frameworkKey, projectReportFormUuid: faker.string.uuid() });
      await TaskFactory.create({
        projectId: project.id,
        dueAt: DateTime.now().plus({ days: 5 }).set({ millisecond: 0 }).toJSDate()
      });
      setMockedPermissions(`framework-${project.frameworkKey}`);
      const site = await processor.create({ parentUuid: project.uuid });
      expect(await SiteReport.findOne({ where: { siteId: site.id } })).toBeNull();
    });
  });

  describe("export", () => {
    it("should throw if the site is not found", async () => {
      await expect(processor.export("fake-uuid", {} as Response)).rejects.toThrow(NotFoundException);
    });

    it("should throw if the site is missing a framework", async () => {
      const { uuid } = await SiteFactory.create({ frameworkKey: null });
      await expect(processor.export(uuid, {} as Response)).rejects.toThrow(InternalServerErrorException);
    });

    it("should fill the archive with site and report exports", async () => {
      const mockSubProcessor = {
        exportAll: jest.fn()
      } as unknown as SiteReportProcessor;
      const authSpy = jest.spyOn(entitiesService(), "authorize").mockResolvedValue();
      const createSpy = jest.spyOn(entitiesService(), "createEntityProcessor").mockReturnValue(mockSubProcessor);
      const exportSpy = jest.spyOn(entitiesService(), "entityExport").mockResolvedValue();
      const { id, uuid, frameworkKey, name } = await SiteFactory.create();
      const target = {} as Archiver;
      await processor.export(uuid, {} as Archiver);
      expect(authSpy).toHaveBeenCalledWith("read", expect.objectContaining({ uuid }));
      expect(exportSpy).toHaveBeenCalledWith(
        "sites",
        expect.anything(),
        [expect.objectContaining({ uuid })],
        expect.anything()
      );
      expect(createSpy).toHaveBeenCalledWith("siteReports");
      expect(mockSubProcessor.exportAll).toHaveBeenCalledWith(
        expect.objectContaining({
          siteId: id,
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

    it("writes all sites to the CSV", async () => {
      setMockedPermissions("framework-ppc");
      await Site.truncate();
      const orgs = [
        await OrganisationFactory.create({ type: "non-profit-organization" }),
        await OrganisationFactory.create({ type: "for-profit-organization" })
      ];
      const projects = [
        await ProjectFactory.create({ organisationId: orgs[0].id, frameworkKey: "ppc" }),
        await ProjectFactory.create({ organisationId: orgs[1].id, frameworkKey: "ppc" })
      ];
      const sites = [
        await SiteFactory.create({ projectId: projects[0].id, frameworkKey: "ppc" }),
        await SiteFactory.create({ projectId: projects[1].id, frameworkKey: "ppc" })
      ];
      // non-framework site should be ignored
      await SiteFactory.create({ frameworkKey: "terrafund-non-profits" });
      await EntityFormFactory.site(sites[0]).create();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ frameworkKey: "ppc" });

      expect(addRow).toHaveBeenCalledTimes(2);
      const [result1, additional1] = addRow.mock.calls[0] as [Site, { linkToTerramatch: string }];
      expect(result1).toMatchObject({ uuid: sites[0].uuid });
      expect(additional1.linkToTerramatch).toEqual(`https://www.terramatch.org/admin#/site/${sites[0].uuid}/show`);
      expect(result1.projectName).toEqual(projects[0].name);
      expect(result1.organisationReadableType).toEqual("Non Profit Organization");
      expect(result1.organisationName).toEqual(orgs[0].name);
      const [result2, additional2] = addRow.mock.calls[1] as [Site, { linkToTerramatch: string }];
      expect(result2).toMatchObject({ uuid: sites[1].uuid });
      expect(additional2.linkToTerramatch).toEqual(`https://www.terramatch.org/admin#/site/${sites[1].uuid}/show`);
      expect(result2.projectName).toEqual(projects[1].name);
      expect(result2.organisationReadableType).toEqual("For Profit Organization");
      expect(result2.organisationName).toEqual(orgs[1].name);
    });

    it("writes project sites to the CSV", async () => {
      await Site.truncate();
      const org = await OrganisationFactory.create({ type: "non-profit-organization" });
      const projects = [
        await ProjectFactory.create({ organisationId: org.id, frameworkKey: "ppc" }),
        await ProjectFactory.create({ organisationId: org.id, frameworkKey: "ppc" })
      ];
      const sites = [
        await SiteFactory.create({ projectId: projects[0].id, frameworkKey: "ppc" }),
        await SiteFactory.create({ projectId: projects[1].id, frameworkKey: "ppc" })
      ];
      await EntityFormFactory.site(sites[0]).create();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ projectUuid: projects[0].uuid });

      expect(addRow).toHaveBeenCalledTimes(1);
      const result1 = addRow.mock.calls[0][0] as Site;
      expect(result1).toMatchObject({ uuid: sites[0].uuid });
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
    it("returns early if no sites are found", async () => {
      const localizeSpy = jest.spyOn(entitiesService(), "localizeText");
      await processor.exportMedia(["fake-uuid"], archiver("zip"));
      expect(localizeSpy).not.toHaveBeenCalled();
    });

    it("calls the service with the site", async () => {
      const mockSubProcessor = {
        exportMedia: jest.fn()
      } as unknown as SiteReportProcessor;
      const createSpy = jest.spyOn(entitiesService(), "createEntityProcessor").mockReturnValue(mockSubProcessor);
      const site = await SiteFactory.create();
      const exportSpy = jest.spyOn(entitiesService(), "exportMedia");
      const archive = archiver("zip");
      await processor.exportMedia([site.uuid], archive);
      expect(exportSpy).toHaveBeenCalledWith(
        [expect.objectContaining({ id: site.id })],
        archive,
        expect.any(Function),
        undefined
      );
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(mockSubProcessor.exportMedia).toHaveBeenCalledTimes(1);
    });
  });
});
