/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
  AuditStatus,
  Organisation,
  Project,
  ProjectReport,
  ProjectUser,
  SiteReport,
  Tracking,
  TrackingEntry,
  TreeSpecies,
  User
} from "@terramatch-microservices/database/entities";
import { UpdateRequestStatus } from "@terramatch-microservices/database/constants/status";
import { CHILD_ENTITIES_FOR_EXPORT, ProjectProcessor } from "./project.processor";
import { MediaService } from "@terramatch-microservices/common/media/media.service";
import { EntitiesService } from "../entities.service";
import {
  ApplicationFactory,
  EntityFormFactory,
  FormSubmissionFactory,
  MediaFactory,
  NurseryFactory,
  NurseryReportFactory,
  OrganisationFactory,
  ProjectFactory,
  ProjectPitchFactory,
  ProjectReportFactory,
  ProjectUserFactory,
  SeedingFactory,
  SiteFactory,
  SitePolygonFactory,
  SiteReportFactory,
  TrackingEntryFactory,
  TrackingFactory,
  TreeSpeciesFactory,
  UserFactory
} from "@terramatch-microservices/database/factories";
import { DeepMocked } from "@golevelup/ts-jest";
import { EntityQueryDto } from "../dto/entity-query.dto";
import { flatten, reverse, sortBy, sum, sumBy } from "lodash";
import { DateTime } from "luxon";
import { faker } from "@faker-js/faker";
import { FrameworkKey } from "@terramatch-microservices/database/constants/framework";
import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException
} from "@nestjs/common";
import { DIRECT, FULL_TIME, PART_TIME } from "@terramatch-microservices/database/constants/demographic-collections";
import { PolicyService } from "@terramatch-microservices/common";
import { ProjectLightDto } from "../dto/project.dto";
import { buildJsonApi, Resource } from "@terramatch-microservices/common/util";
import { ProjectReportMetaDto } from "../dto/project-report-meta.dto";
import { ReportsMetaQueryDto } from "../dto/report-counts-query.dto";
import { ProjectMetaDto, ProjectsMetaQueryDto } from "../dto/project-meta.dto";
import {
  NurseriesMetaQueryDto,
  ProjectNurseriesMetaDto,
  ProjectSitesMetaDto,
  SitesMetaQueryDto
} from "../dto/nurseries-meta.dto";
import { EntityProcessor } from "./entity-processor";
import { expectExportAllFiltersManaged, expectExportAllFiltersOwn, mockEntityService } from "./entity.processor.spec";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { mockContextForUser, setMockedPermissions } from "@terramatch-microservices/common/util/testing";
import { CreationAttributes, Op } from "sequelize";
import { TestingModule } from "@nestjs/testing";
import { Response } from "express";
import archiver, { Archiver } from "archiver";
import { ProjectReportProcessor } from "./project-report.processor";
import { SiteReportProcessor } from "./site-report.processor";

describe("ProjectProcessor", () => {
  let module: TestingModule;
  let processor: ProjectProcessor;

  const mediaService = (): DeepMocked<MediaService> => module.get(MediaService);
  const policyService = () => module.get(PolicyService);
  const csvExportService = (): DeepMocked<CsvExportService> => module.get(CsvExportService);
  const entitiesService = () => module.get(EntitiesService);

  beforeEach(async () => {
    await Project.truncate();

    module = await mockEntityService();
    processor = module.get(EntitiesService).createEntityProcessor("projects") as ProjectProcessor;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
  });

  describe("findMany", () => {
    async function expectProjects(
      expected: Project[],
      query: Omit<EntityQueryDto, "field" | "direction" | "size" | "number">,
      {
        permissions = ["projects-read"],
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

    it("returns my projects", async () => {
      const projects = await ProjectFactory.createMany(3);
      for (const { id } of projects) {
        await ProjectUserFactory.create({ userId: policyService().userId, projectId: id });
      }
      await ProjectFactory.createMany(5);

      await expectProjects(projects, {}, { permissions: ["manage-own"] });
    });

    it("returns managed projects", async () => {
      const projects = await ProjectFactory.createMany(3);
      for (const { id } of projects) {
        await ProjectUserFactory.create({
          userId: policyService().userId,
          projectId: id,
          isManaging: true
        });
      }
      await ProjectFactory.createMany(5);

      await expectProjects(projects, {}, { permissions: ["projects-manage"] });
    });

    it("returns framework projects", async () => {
      const projects = await ProjectFactory.createMany(3, { frameworkKey: "hbf" });
      await ProjectFactory.createMany(3, { frameworkKey: "ppc" });
      for (const p of await ProjectFactory.createMany(3, { frameworkKey: "terrafund-non-profits" })) {
        projects.push(p);
      }

      await expectProjects(projects, {}, { permissions: ["framework-hbf", "framework-terrafund-non-profits"] });
    });

    it("filters", async () => {
      const us = await ProjectFactory.create({
        level0Project: ["US"],
        status: "approved",
        updateRequestStatus: "draft"
      });
      const mx = await ProjectFactory.create({
        level0Project: ["MX"],
        status: "draft",
        updateRequestStatus: "pending-approval"
      });
      const ca = await ProjectFactory.create({
        level0Project: ["CA"],
        status: "approved",
        updateRequestStatus: "pending-approval"
      });

      await expectProjects([mx], { country: "MX" });
      await expectProjects([us, ca], { status: "approved" });
      await expectProjects([mx, ca], { updateRequestStatus: "pending-approval" });
    });

    it("filters by polygonDataSubmission and readyForBaseline", async () => {
      const ready = await ProjectFactory.create({
        polygonDataSubmission: "all-polygons-received",
        readyForBaseline: true
      });
      await ProjectFactory.create({
        polygonDataSubmission: "no-polygons-submitted",
        readyForBaseline: false
      });

      await expectProjects([ready], { polygonDataSubmission: "all-polygons-received" });
      await expectProjects([ready], { readyForBaseline: true });
    });

    it("filters by the latest approved non-null plantingStatus", async () => {
      const inProgress = await ProjectFactory.create();
      const completed = await ProjectFactory.create();
      const unapprovedNewer = await ProjectFactory.create();
      const nullLatestApproved = await ProjectFactory.create();

      await ProjectReportFactory.create({
        projectId: inProgress.id,
        status: "approved",
        dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
        plantingStatus: "in-progress"
      });
      await ProjectReportFactory.create({
        projectId: inProgress.id,
        status: "draft",
        dueAt: DateTime.now().toJSDate(),
        plantingStatus: "completed"
      });

      await ProjectReportFactory.create({
        projectId: completed.id,
        status: "approved",
        dueAt: DateTime.now().toJSDate(),
        plantingStatus: "completed"
      });

      await ProjectReportFactory.create({
        projectId: unapprovedNewer.id,
        status: "approved",
        dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
        plantingStatus: "in-progress"
      });
      await ProjectReportFactory.create({
        projectId: unapprovedNewer.id,
        status: "information-required",
        dueAt: DateTime.now().toJSDate(),
        plantingStatus: "completed"
      });

      await ProjectReportFactory.create({
        projectId: nullLatestApproved.id,
        status: "approved",
        dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
        plantingStatus: "in-progress"
      });
      await ProjectReportFactory.create({
        projectId: nullLatestApproved.id,
        status: "approved",
        dueAt: DateTime.now().toJSDate(),
        plantingStatus: null,
        landscapeCommunityContribution: "community narrative",
        communityProgress: "Planting still in progress"
      });

      await expectProjects([inProgress, unapprovedNewer, nullLatestApproved], { plantingStatus: "in-progress" });
      await expectProjects([completed], { plantingStatus: "completed" });

      setMockedPermissions("projects-read");
      const { models } = await processor.findMany({ plantingStatus: "in-progress" });
      for (const project of models) {
        const { dto } = await processor.getLightDto(project);
        expect(dto.plantingStatus).toBe("in-progress");
      }
    });

    it("filters by projectQaStatus fields", async () => {
      const matching = await ProjectFactory.create({
        projectQaStatus1: "qa-in-progress",
        projectQaStatus3: "qa-completed"
      });
      await ProjectFactory.create({
        projectQaStatus1: "no-data-submitted",
        projectQaStatus3: "no-data-expected"
      });

      await expectProjects([matching], { projectQaStatus1: "qa-in-progress" });
      await expectProjects([matching], { projectQaStatus3: "qa-completed" });
    });

    it("filters by landscape, cohort and organisationType", async () => {
      const orgForProfit = await OrganisationFactory.create({ type: "for-profit-organisation" });
      const orgNonProfit = await OrganisationFactory.create({ type: "non-profit-organisation" });
      const orgOther = await OrganisationFactory.create({ type: "other-organisation" });

      const project1 = await ProjectFactory.create({
        landscape: "Greater Rift Valley of Kenya",
        cohort: "terrafund",
        organisationId: orgForProfit.id
      });
      const project2 = await ProjectFactory.create({
        landscape: "Ghana Cocoa Belt",
        cohort: "terrafund",
        organisationId: orgNonProfit.id
      });
      const project3 = await ProjectFactory.create({
        landscape: "Greater Rift Valley of Kenya",
        cohort: "terrafund-landscapes",
        organisationId: orgOther.id
      });
      const project4 = await ProjectFactory.create({
        landscape: "Lake Kivu & Rusizi River Basin",
        cohort: "enterprise",
        organisationId: orgForProfit.id
      });

      for (const p of [project1, project2, project3, project4]) {
        p.organisation = await p.$get("organisation");
      }

      await expectProjects([project1, project3], { landscape: ["grv"] });
      await expectProjects([project1, project2], { cohort: ["terrafund"] });
      await expectProjects([project1, project4], { organisationType: ["for-profit-organisation"] });
      await expectProjects([project2], { organisationType: ["non-profit-organisation"] });
      await expectProjects([project1], {
        landscape: ["grv"],
        cohort: ["terrafund"],
        organisationType: ["for-profit-organisation"]
      });
      await expectProjects([project1, project3, project4], {
        landscape: ["grv", "ikr"]
      });
    });

    it("searches", async () => {
      const p1 = await ProjectFactory.create({ name: "Foo Bar" });
      const p2 = await ProjectFactory.create({ name: "Baz Foo" });
      await ProjectFactory.createMany(3);

      await expectProjects([p1, p2], { search: "foo" });
    });

    it("sorts", async () => {
      const org1 = await OrganisationFactory.create({ name: "A Org" });
      const org2 = await OrganisationFactory.create({ name: "B Org" });
      const org3 = await OrganisationFactory.create({ name: "C Org" });
      const projects = [
        await ProjectFactory.create({
          name: "A Project",
          country: "KEN",
          level0Project: ["GHA"],
          plantingStartDate: DateTime.now().minus({ days: 1 }).toJSDate(),
          organisationId: org2.id
        })
      ];
      projects.push(
        await ProjectFactory.create({
          name: "Z Project",
          country: "GHA",
          level0Project: ["BRA"],
          plantingStartDate: DateTime.now().minus({ days: 10 }).toJSDate(),
          organisationId: org3.id
        })
      );
      projects.push(
        await ProjectFactory.create({
          name: "M Project",
          country: "BRA",
          level0Project: ["KEN"],
          plantingStartDate: DateTime.now().minus({ days: 5 }).toJSDate(),
          organisationId: org1.id
        })
      );

      for (const p of projects) {
        // required to get the organisationName sort on the expected end to work.
        p.organisation = await p.$get("organisation");
      }

      await expectProjects(projects, { sort: { field: "name" } }, { sortField: "name" });
      await expectProjects(projects, { sort: { field: "name", direction: "ASC" } }, { sortField: "name" });
      await expectProjects(
        projects,
        { sort: { field: "name", direction: "DESC" } },
        { sortField: "name", sortUp: false }
      );
      await expectProjects(projects, { sort: { field: "plantingStartDate" } }, { sortField: "plantingStartDate" });
      await expectProjects(
        projects,
        { sort: { field: "plantingStartDate", direction: "DESC" } },
        { sortField: "plantingStartDate", sortUp: false }
      );
      await expectProjects(projects, { sort: { field: "country" } }, { sortField: "country" });
      await expectProjects(projects, { sort: { field: "level0Project" } }, { sortField: "level0Project[0]" });
      await expectProjects(
        projects,
        { sort: { field: "level0Project", direction: "DESC" } },
        { sortField: "level0Project[0]", sortUp: false }
      );
      await expectProjects(projects, { sort: { field: "organisationName" } }, { sortField: "organisationName" });
      await expectProjects(
        projects,
        { sort: { field: "organisationName", direction: "DESC" } },
        { sortField: "organisationName", sortUp: false }
      );

      setMockedPermissions("projects-read");
      await expect(processor.findMany({ sort: { field: "uuid" } })).rejects.toThrow(BadRequestException);
    });

    it("paginates", async () => {
      const projects = sortBy(await ProjectFactory.createMany(25), "id");
      await expectProjects(projects.slice(0, 10), { page: { size: 10 } }, { total: projects.length });
      await expectProjects(projects.slice(10, 20), { page: { size: 10, number: 2 } }, { total: projects.length });
      await expectProjects(projects.slice(20), { page: { size: 10, number: 3 } }, { total: projects.length });
    });

    it("should throw an error if the sort field is not recognized", async () => {
      setMockedPermissions();
      await expect(processor.findMany({ sort: { field: "foo" } })).rejects.toThrow(BadRequestException);
    });

    describe("processSideload", () => {
      it("throws if the sideloads includes something unsupported", async () => {
        await ProjectFactory.create();
        setMockedPermissions("projects-read");
        const document = buildJsonApi(ProjectLightDto);
        await expect(
          processor.addIndex(document, { sideloads: [{ entity: "siteReports", pageSize: 5 }] })
        ).rejects.toThrow(BadRequestException);
      });

      it("includes sideloaded sites and nurseries", async () => {
        const { id: projectId } = await ProjectFactory.create({ frameworkKey: "terrafund-non-profits" });
        await SiteFactory.createMany(12, { projectId, frameworkKey: "terrafund-non-profits" });
        await NurseryFactory.createMany(3, { projectId, frameworkKey: "terrafund-non-profits" });
        setMockedPermissions("framework-terrafund-non-profits");
        const document = buildJsonApi(ProjectLightDto);
        await processor.addIndex(document, {
          sideloads: [
            { entity: "sites", pageSize: 5 },
            { entity: "nurseries", pageSize: 5 }
          ]
        });

        const result = document.serialize();
        expect(result.included?.length).toBe(8);
        expect(result.included!.filter(({ type }) => type === "sites").length).toBe(5);
        expect(result.included!.filter(({ type }) => type === "nurseries").length).toBe(3);
        expect(result.meta.indices?.length ?? 0).toBeGreaterThanOrEqual(3);
        expect(result.meta.indices!.find(({ resource }) => resource === "sites")?.total).toBe(12);
      });
    });
  });

  describe("addReportsMetaIndex", () => {
    const frameworkKey = "ppc";
    let organisation: Organisation;
    let user: User;
    const createData = async () => {
      user = await UserFactory.create();
      organisation = await OrganisationFactory.create();
      const organisationId = organisation.id;
      const alpha = await ProjectFactory.create({ frameworkKey, organisationId, name: "Alpha Forest" });
      await ProjectReportFactory.create({ projectId: alpha.id, frameworkKey, status: "due" });
      const [river, hill] = await Promise.all([
        SiteFactory.create({ projectId: alpha.id, frameworkKey, name: "River Site" }),
        SiteFactory.create({ projectId: alpha.id, frameworkKey, name: "Hill Site" })
      ]);
      for (const status of ["due", "draft", "information-required", "pending-approval", "approved"] as const) {
        await SiteReportFactory.create({ siteId: river.id, frameworkKey, status });
      }
      await SiteReportFactory.create({ siteId: river.id, frameworkKey, status: "due", deletedAt: new Date() });
      await SiteReportFactory.create({ siteId: hill.id, frameworkKey, status: "approved" });
      const alphaNursery = await NurseryFactory.create({ projectId: alpha.id, frameworkKey, name: "Nursery One" });
      await NurseryReportFactory.create({ nurseryId: alphaNursery.id, frameworkKey, status: "due" });
      await NurseryReportFactory.create({ nurseryId: alphaNursery.id, frameworkKey, status: "approved" });

      const approvedOnly = await ProjectFactory.create({ frameworkKey, organisationId, name: "Beta Woods" });
      await ProjectReportFactory.create({ projectId: approvedOnly.id, frameworkKey, status: "approved" });
      const approvedSite = await SiteFactory.create({ projectId: approvedOnly.id, frameworkKey, name: "Beta Site" });
      await SiteReportFactory.create({ siteId: approvedSite.id, frameworkKey, status: "approved" });

      const coastal = await ProjectFactory.create({ frameworkKey, organisationId, name: "Coastal" });
      const coastalNursery = await NurseryFactory.create({
        projectId: coastal.id,
        frameworkKey,
        name: "Alpha Seedlings"
      });
      await NurseryReportFactory.create({ nurseryId: coastalNursery.id, frameworkKey, status: "draft" });

      // Only has a project report requiring attention
      const delta = await ProjectFactory.create({ frameworkKey, organisationId, name: "Delta" });
      await ProjectReportFactory.create({ projectId: delta.id, frameworkKey, status: "draft" });

      // Has no reports, so it is never listed
      const empty = await ProjectFactory.create({ frameworkKey, organisationId, name: "Echo" });
      await SiteFactory.create({ projectId: empty.id, frameworkKey, name: "Echo Site" });

      for (const { id: projectId } of [alpha, approvedOnly, coastal, delta, empty]) {
        await ProjectUserFactory.create({ userId: user.id, projectId, isManaging: true });
      }

      return { alpha, river, hill, alphaNursery, approvedOnly, approvedSite, coastal, coastalNursery, delta };
    };

    const getIndex = async (query: ReportsMetaQueryDto, permissions = ["projects-manage"]) => {
      mockContextForUser(user, ...permissions);
      const document = buildJsonApi(ProjectReportMetaDto, { pagination: "number" });
      await processor.addReportsMetaIndex(document, query);
      const result = document.serialize();
      const data = (result.data ?? []) as Resource[];
      return { result, data, attributes: data.map(({ attributes }) => attributes) };
    };

    type MetaEntity = { uuid: string; name: string | null };
    const meta = (entity: MetaEntity, reportsRequiringAttention: number) => ({
      [entity.uuid]: { name: entity.name, reportsRequiringAttention }
    });
    const row = (project: MetaEntity, projectCount: number, sites = {}, nurseries = {}) => ({
      uuid: project.uuid,
      organisationName: organisation.name,
      project: { name: project.name, reportsRequiringAttention: projectCount },
      sites,
      nurseries
    });

    it("returns all projects with reports, with their reports requiring attention", async () => {
      const { alpha, river, alphaNursery, approvedOnly, coastal, coastalNursery, delta } = await createData();
      const { result, data, attributes } = await getIndex({});

      expect(result.meta.resourceType).toBe("projectReportsMetas");
      expect(result.meta.indices?.[0]).toMatchObject({
        resource: "projectReportsMetas",
        requestPath: "/entities/v3/projects/reportsMeta",
        total: 4
      });
      expect(data.map(({ id }) => id)).toEqual([alpha.uuid, approvedOnly.uuid, coastal.uuid, delta.uuid]);
      expect(attributes).toEqual([
        row(alpha, 1, meta(river, 3), meta(alphaNursery, 1)),
        row(approvedOnly, 0),
        row(coastal, 0, {}, meta(coastalNursery, 1)),
        row(delta, 1)
      ]);
    });

    it("only returns projects with reports matching the filters, and applies the filters to the counts", async () => {
      const { alpha, river, hill, alphaNursery, approvedOnly, approvedSite, coastal, coastalNursery, delta } =
        await createData();

      const approved = await getIndex({ statuses: ["approved"] });
      expect(approved.result.meta.indices?.[0].total).toBe(2);
      expect(approved.attributes).toEqual([
        row(alpha, 0, { ...meta(river, 1), ...meta(hill, 1) }, meta(alphaNursery, 1)),
        row(approvedOnly, 1, meta(approvedSite, 1))
      ]);

      expect((await getIndex({ reportTypes: ["nurseryReports", "projectReports"] })).attributes).toEqual([
        row(alpha, 1, {}, meta(alphaNursery, 1)),
        row(approvedOnly, 0),
        row(coastal, 0, {}, meta(coastalNursery, 1)),
        row(delta, 1)
      ]);

      expect((await getIndex({ reportTypes: ["nurseryReports"], statuses: ["draft"] })).attributes).toEqual([
        row(coastal, 0, {}, meta(coastalNursery, 1))
      ]);

      const disturbance = await getIndex({ reportTypes: ["disturbanceReports"] });
      expect(disturbance.result.meta.indices?.[0].total).toBe(0);
      expect(disturbance.data).toEqual([]);

      expect((await getIndex({ dueDateFrom: "2999-01-01" })).data).toEqual([]);
      expect((await getIndex({ projectUuid: coastal.uuid })).data.map(({ id }) => id)).toEqual([coastal.uuid]);
    });

    it("matches the report's own status and update request status together", async () => {
      await createData();
      const foxtrot = await ProjectFactory.create({ frameworkKey, organisationId: organisation.id, name: "Foxtrot" });
      const foxtrotNursery = await NurseryFactory.create({ projectId: foxtrot.id, frameworkKey, name: "Fox Nursery" });
      await NurseryReportFactory.create({
        nurseryId: foxtrotNursery.id,
        frameworkKey,
        status: "approved",
        updateRequestStatus: "pending-approval"
      });
      await ProjectUserFactory.create({ userId: user.id, projectId: foxtrot.id, isManaging: true });

      const query = { reportTypes: ["nurseryReports" as const], updateRequestStatuses: ["pending-approval" as const] };
      expect((await getIndex({ ...query, statuses: ["approved"] })).attributes).toEqual([
        row(foxtrot, 0, {}, meta(foxtrotNursery, 1))
      ]);
      expect((await getIndex({ ...query, statuses: ["pending-approval"] })).data).toEqual([]);
    });

    it("counts reports by effective status, ignoring draft change requests", async () => {
      await createData();
      const foxtrot = await ProjectFactory.create({ frameworkKey, organisationId: organisation.id, name: "Foxtrot" });
      const foxtrotNursery = await NurseryFactory.create({ projectId: foxtrot.id, frameworkKey, name: "Fox Nursery" });
      const create = (
        status: "approved" | "pending-approval" | "information-required",
        updateRequestStatus: UpdateRequestStatus | null = null
      ) => NurseryReportFactory.create({ nurseryId: foxtrotNursery.id, frameworkKey, status, updateRequestStatus });
      await create("information-required", "pending-approval");
      await create("approved", "information-required");
      await create("approved", "draft");
      await create("pending-approval");
      await create("pending-approval", "draft");
      await create("approved", "pending-approval");
      await create("approved");
      await ProjectUserFactory.create({ userId: user.id, projectId: foxtrot.id, isManaging: true });

      expect((await getIndex({ projectUuid: foxtrot.uuid })).attributes).toEqual([
        row(foxtrot, 0, {}, meta(foxtrotNursery, 2))
      ]);
    });

    it("searches project, site and nursery names", async () => {
      const { alpha, river, alphaNursery, coastal, coastalNursery } = await createData();

      expect((await getIndex({ search: "River" })).attributes).toEqual([row(alpha, 0, meta(river, 3))]);
      expect((await getIndex({ search: "Hill" })).attributes).toEqual([row(alpha, 0)]);
      expect((await getIndex({ search: "alpha" })).attributes).toEqual([
        row(alpha, 1, meta(river, 3), meta(alphaNursery, 1)),
        row(coastal, 0, {}, meta(coastalNursery, 1))
      ]);
    });

    it("limits framework admins to their frameworks", async () => {
      const { alpha } = await createData();
      const { data } = await getIndex({ projectUuid: alpha.uuid }, ["framework-hbf"]);
      expect(data).toEqual([]);
    });

    it("paginates", async () => {
      const { approvedOnly } = await createData();
      const { result, data } = await getIndex({ page: { number: 2, size: 1 } });
      expect(result.meta.indices?.[0]).toMatchObject({ total: 4, pageNumber: 2 });
      expect(data.map(({ id }) => id)).toEqual([approvedOnly.uuid]);
    });

    it("returns an empty index if the user has no project access", async () => {
      await createData();
      const { result, data } = await getIndex({}, []);
      expect(result.meta.indices?.[0].total).toBe(0);
      expect(data).toEqual([]);
    });
  });

  describe("addNurseriesMetaIndex", () => {
    const frameworkKey = "ppc";
    let organisation: Organisation;
    let user: User;

    // Seedlings are summed from the approved reports only, as the nursery detail page does.
    const createData = async () => {
      user = await UserFactory.create();
      organisation = await OrganisationFactory.create();
      const organisationId = organisation.id;

      const alpha = await ProjectFactory.create({ frameworkKey, organisationId, name: "Alpha Nurseries" });
      const approvedNursery = await NurseryFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Approved Nursery",
        status: "approved",
        updateRequestStatus: null
      });
      const approvedReport = await NurseryReportFactory.create({
        nurseryId: approvedNursery.id,
        frameworkKey,
        status: "approved"
      });
      await TreeSpeciesFactory.nurseryReportSeedling(approvedReport).create({ amount: 100 });
      await TreeSpeciesFactory.nurseryReportSeedling(approvedReport).create({ amount: 50 });
      await TreeSpeciesFactory.nurserySeedling(approvedNursery).create({ amount: 400 });
      const draftReport = await NurseryReportFactory.create({
        nurseryId: approvedNursery.id,
        frameworkKey,
        status: "draft"
      });
      await TreeSpeciesFactory.nurseryReportSeedling(draftReport).create({ amount: 999 });

      const draftNursery = await NurseryFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Draft Nursery",
        status: "draft",
        updateRequestStatus: null
      });
      const draftNurseryReport = await NurseryReportFactory.create({
        nurseryId: draftNursery.id,
        frameworkKey,
        status: "approved"
      });
      await TreeSpeciesFactory.nurseryReportSeedling(draftNurseryReport).create({ amount: 30 });

      const beta = await ProjectFactory.create({ frameworkKey, organisationId, name: "Beta Nurseries" });
      await NurseryFactory.create({
        projectId: beta.id,
        frameworkKey,
        name: "Beta Nursery",
        status: "approved",
        updateRequestStatus: null
      });

      // Has only a draft nursery, so it is listed without filters and not when filtering by approved.
      const gamma = await ProjectFactory.create({ frameworkKey, organisationId, name: "Gamma" });
      await NurseryFactory.create({
        projectId: gamma.id,
        frameworkKey,
        name: "Gamma Nursery",
        status: "draft",
        updateRequestStatus: null
      });

      for (const { id: projectId } of [alpha, beta, gamma]) {
        await ProjectUserFactory.create({ userId: user.id, projectId, isManaging: true });
      }

      return { alpha, beta, gamma };
    };

    const getIndex = async (query: NurseriesMetaQueryDto, permissions = ["projects-manage"]) => {
      mockContextForUser(user, ...permissions);
      const document = buildJsonApi(ProjectNurseriesMetaDto, { pagination: "number" });
      await processor.addNurseriesMetaIndex(document, query);
      const result = document.serialize();
      const data = (result.data ?? []) as Resource[];
      return { result, data, attributes: data.map(({ attributes }) => attributes) };
    };

    it("lists every project with nurseries, with nursery counts and seedlings grown", async () => {
      const { alpha, beta, gamma } = await createData();
      const { result, data, attributes } = await getIndex({});

      expect(result.meta.resourceType).toBe("projectNurseriesMetas");
      expect(result.meta.indices?.[0]).toMatchObject({
        resource: "projectNurseriesMetas",
        requestPath: "/entities/v3/projects/nurseriesMeta",
        total: 3
      });
      expect(data.map(({ id }) => id)).toEqual([alpha.uuid, beta.uuid, gamma.uuid]);
      expect(attributes).toEqual([
        {
          uuid: alpha.uuid,
          name: "Alpha Nurseries",
          organisationName: organisation.name,
          frameworkKey,
          nurseriesTotal: 2,
          nurseriesMatching: 2,
          nurseriesRequiringAttention: 1,
          seedlingsGrownTotal: 180,
          seedlingsGrownMatching: 180,
          seedlingsGrownGoalTotal: 400
        },
        {
          uuid: beta.uuid,
          name: "Beta Nurseries",
          organisationName: organisation.name,
          frameworkKey,
          nurseriesTotal: 1,
          nurseriesMatching: 1,
          nurseriesRequiringAttention: 0,
          seedlingsGrownTotal: 0,
          seedlingsGrownMatching: 0,
          seedlingsGrownGoalTotal: 0
        },
        {
          uuid: gamma.uuid,
          name: "Gamma",
          organisationName: organisation.name,
          frameworkKey,
          nurseriesTotal: 1,
          nurseriesMatching: 1,
          nurseriesRequiringAttention: 1,
          seedlingsGrownTotal: 0,
          seedlingsGrownMatching: 0,
          seedlingsGrownGoalTotal: 0
        }
      ]);
    });

    it("only returns projects with matching nurseries, and counts only the matching nurseries", async () => {
      const { alpha, beta } = await createData();
      const approved = await getIndex({ status: ["approved"] });

      expect(approved.result.meta.indices?.[0].total).toBe(2);
      expect(approved.data.map(({ id }) => id)).toEqual([alpha.uuid, beta.uuid]);
      expect(approved.attributes[0]).toMatchObject({
        uuid: alpha.uuid,
        nurseriesTotal: 2,
        nurseriesMatching: 1,
        nurseriesRequiringAttention: 0,
        seedlingsGrownTotal: 180,
        seedlingsGrownMatching: 150
      });
    });

    it("counts the matching nurseries by effective status, ignoring draft change requests", async () => {
      const { alpha } = await createData();
      await NurseryFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Info Nursery",
        status: "approved",
        updateRequestStatus: "information-required"
      });
      await NurseryFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Pending Nursery",
        status: "approved",
        updateRequestStatus: "pending-approval"
      });
      await NurseryFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Submitted Nursery",
        status: "pending-approval",
        updateRequestStatus: "draft"
      });
      await NurseryFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Editing Nursery",
        status: "approved",
        updateRequestStatus: "draft"
      });

      const all = await getIndex({ projectUuid: alpha.uuid });
      expect(all.attributes[0]).toMatchObject({ nurseriesMatching: 6, nurseriesRequiringAttention: 2 });

      const filtered = await getIndex({ projectUuid: alpha.uuid, search: "Info" });
      expect(filtered.attributes[0]).toMatchObject({ nurseriesMatching: 1, nurseriesRequiringAttention: 1 });
    });

    it("lists only the nurseries that need action with needsAction", async () => {
      const { alpha, gamma } = await createData();
      const { data, attributes } = await getIndex({ needsAction: true });

      expect(data.map(({ id }) => id)).toEqual([alpha.uuid, gamma.uuid]);
      expect(attributes[0]).toMatchObject({ nurseriesTotal: 2, nurseriesMatching: 1, nurseriesRequiringAttention: 1 });
    });

    it("matches the search against the nursery, project and organisation names", async () => {
      const { alpha } = await createData();
      const byNursery = await getIndex({ search: "Draft Nursery" });
      expect(byNursery.data.map(({ id }) => id)).toEqual([alpha.uuid]);
      expect(byNursery.attributes[0]).toMatchObject({ nurseriesTotal: 2, nurseriesMatching: 1 });

      const byProject = await getIndex({ search: "Alpha Nurseries" });
      expect(byProject.attributes[0]).toMatchObject({ nurseriesTotal: 2, nurseriesMatching: 2 });
    });
  });

  describe("addSitesMetaIndex", () => {
    const frameworkKey = "ppc";
    let organisation: Organisation;
    let user: User;

    // Trees planted are summed from the approved site reports only, as the site detail page does.
    const createData = async () => {
      user = await UserFactory.create();
      organisation = await OrganisationFactory.create();
      const organisationId = organisation.id;

      const alpha = await ProjectFactory.create({ frameworkKey, organisationId, name: "Alpha Sites" });
      const approvedSite = await SiteFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Approved Site",
        status: "approved",
        updateRequestStatus: null
      });
      const approvedReport = await SiteReportFactory.create({
        siteId: approvedSite.id,
        frameworkKey,
        status: "approved"
      });
      await TreeSpeciesFactory.siteReportTreePlanted(approvedReport).create({ amount: 40 });
      await TreeSpeciesFactory.siteReportTreePlanted(approvedReport).create({ amount: 10 });
      const draftReport = await SiteReportFactory.create({ siteId: approvedSite.id, frameworkKey, status: "draft" });
      await TreeSpeciesFactory.siteReportTreePlanted(draftReport).create({ amount: 500 });

      const draftSite = await SiteFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Draft Site",
        status: "draft",
        updateRequestStatus: null
      });
      const draftSiteReport = await SiteReportFactory.create({
        siteId: draftSite.id,
        frameworkKey,
        status: "approved"
      });
      await TreeSpeciesFactory.siteReportTreePlanted(draftSiteReport).create({ amount: 20 });

      const beta = await ProjectFactory.create({ frameworkKey, organisationId, name: "Beta Sites" });
      await SiteFactory.create({
        projectId: beta.id,
        frameworkKey,
        name: "Beta Site",
        status: "approved",
        updateRequestStatus: null
      });

      for (const { id: projectId } of [alpha, beta]) {
        await ProjectUserFactory.create({ userId: user.id, projectId, isManaging: true });
      }

      return { alpha, beta };
    };

    const getIndex = async (query: SitesMetaQueryDto, permissions = ["projects-manage"]) => {
      mockContextForUser(user, ...permissions);
      const document = buildJsonApi(ProjectSitesMetaDto, { pagination: "number" });
      await processor.addSitesMetaIndex(document, query);
      const result = document.serialize();
      const data = (result.data ?? []) as Resource[];
      return { result, data, attributes: data.map(({ attributes }) => attributes) };
    };

    it("lists every project with sites, with site counts and trees planted", async () => {
      const { alpha, beta } = await createData();
      const { result, data, attributes } = await getIndex({});

      expect(result.meta.resourceType).toBe("projectSitesMetas");
      expect(result.meta.indices?.[0]).toMatchObject({
        resource: "projectSitesMetas",
        requestPath: "/entities/v3/projects/sitesMeta",
        total: 2
      });
      expect(data.map(({ id }) => id)).toEqual([alpha.uuid, beta.uuid]);
      expect(attributes[0]).toMatchObject({
        uuid: alpha.uuid,
        name: "Alpha Sites",
        sitesTotal: 2,
        sitesMatching: 2,
        sitesRequiringAttention: 1,
        treesPlantedTotal: 70,
        treesPlantedMatching: 50
      });
      expect(attributes[1]).toMatchObject({ uuid: beta.uuid, sitesTotal: 1, sitesMatching: 1, treesPlantedTotal: 0 });
    });

    it("counts only the sites matching the filters in the totals", async () => {
      const { alpha, beta } = await createData();
      const approved = await getIndex({ status: ["approved"] });

      expect(approved.data.map(({ id }) => id)).toEqual([alpha.uuid, beta.uuid]);
      expect(approved.attributes[0]).toMatchObject({
        uuid: alpha.uuid,
        sitesTotal: 2,
        sitesMatching: 1,
        sitesRequiringAttention: 0,
        treesPlantedTotal: 70,
        treesPlantedMatching: 50
      });
    });

    it("counts the matching sites by effective status, ignoring draft change requests", async () => {
      const { alpha } = await createData();
      await SiteFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Info Site",
        status: "approved",
        updateRequestStatus: "information-required"
      });
      await SiteFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Pending Site",
        status: "approved",
        updateRequestStatus: "pending-approval"
      });
      await SiteFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Submitted Site",
        status: "pending-approval",
        updateRequestStatus: "draft"
      });
      await SiteFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Editing Site",
        status: "approved",
        updateRequestStatus: "draft"
      });

      const all = await getIndex({ projectUuid: alpha.uuid });
      expect(all.attributes[0]).toMatchObject({ sitesMatching: 6, sitesRequiringAttention: 2 });

      const filtered = await getIndex({ projectUuid: alpha.uuid, search: "Info" });
      expect(filtered.attributes[0]).toMatchObject({ sitesMatching: 1, sitesRequiringAttention: 1 });
    });

    it("lists only the sites that need action with needsAction", async () => {
      const { alpha } = await createData();
      await SiteFactory.create({
        projectId: alpha.id,
        frameworkKey,
        name: "Info Site",
        status: "approved",
        updateRequestStatus: "information-required"
      });

      const { data, attributes } = await getIndex({ needsAction: true });
      expect(data.map(({ id }) => id)).toEqual([alpha.uuid]);
      expect(attributes[0]).toMatchObject({ sitesTotal: 3, sitesMatching: 2, sitesRequiringAttention: 2 });

      // The approved sites with an information required change request are their own group.
      const updateInfoRequired = await getIndex({
        needsAction: true,
        status: ["approved"],
        updateRequestStatus: ["information-required"]
      });
      expect(updateInfoRequired.attributes[0]).toMatchObject({ sitesMatching: 1 });
    });

    it("matches the search against the site and project names", async () => {
      const { alpha } = await createData();
      const bySite = await getIndex({ search: "Draft Site" });
      expect(bySite.data.map(({ id }) => id)).toEqual([alpha.uuid]);
      expect(bySite.attributes[0]).toMatchObject({ sitesTotal: 2, sitesMatching: 1 });

      const byProject = await getIndex({ search: "Alpha Sites" });
      expect(byProject.attributes[0]).toMatchObject({ sitesTotal: 2, sitesMatching: 2 });
    });
  });

  describe("addProjectsMetaIndex", () => {
    let user: User;

    beforeEach(async () => {
      user = await UserFactory.create();
    });

    const createProject = async (attributes: Partial<CreationAttributes<Project>>) => {
      const project = await ProjectFactory.create(attributes);
      await ProjectUserFactory.create({ userId: user.id, projectId: project.id, isManaging: true });
      return project;
    };

    const getIndex = async (query: ProjectsMetaQueryDto = {}, permissions = ["projects-manage"]) => {
      mockContextForUser(user, ...permissions);
      const document = buildJsonApi(ProjectMetaDto, { pagination: "number" });
      await processor.addProjectsMetaIndex(document, query);
      const result = document.serialize();
      const data = (result.data ?? []) as Resource[];
      return { index: result.meta.indices?.[0], data, ids: data.map(({ id }) => id) };
    };

    it("gives each project its card metrics, matching the full DTO", async () => {
      const projects = [
        await createProject({ frameworkKey: "ppc", jobsCreatedGoal: null }),
        await createProject({ frameworkKey: "hbf", jobsCreatedGoal: 250 }),
        await createProject({ frameworkKey: "terrafund-enterprises", jobsCreatedGoal: 80 })
      ];
      const empty = await createProject({ frameworkKey: "terrafund-enterprises" });
      for (const project of projects) {
        const { id: projectId } = project;
        const site = await SiteFactory.create({ projectId, status: "approved" });
        await SiteFactory.create({ projectId, status: "draft" });
        await NurseryFactory.createMany(2, { projectId, status: "approved" });
        await NurseryFactory.create({ projectId, status: "draft" });
        const dueAt = new Date();
        const siteReport = await SiteReportFactory.create({
          siteId: site.id,
          status: "approved",
          dueAt,
          numTreesRegenerating: 30
        });
        const draftReport = await SiteReportFactory.create({ siteId: site.id, status: "draft" });
        const projectReport = await ProjectReportFactory.create({
          projectId,
          status: "approved",
          dueAt,
          plantingStatus: "in-progress"
        });
        await ProjectReportFactory.create({ projectId, status: "due", plantingStatus: "completed" });
        await ProjectReportFactory.create({
          projectId,
          status: "approved",
          dueAt: new Date("2023-01-01"),
          plantingStatus: "not-started",
          workdaysPaid: 4,
          workdaysVolunteer: 2
        });

        await TreeSpeciesFactory.siteReportTreePlanted(siteReport).create({ amount: 100 });
        await TreeSpeciesFactory.siteReportTreePlanted(siteReport).create({ amount: 999, hidden: true });
        await TreeSpeciesFactory.siteReportTreePlanted(draftReport).create({ amount: 999 });
        await SeedingFactory.siteReport(siteReport).create({ amount: 20 });
        await SitePolygonFactory.create({ siteUuid: site.uuid, status: "approved", isActive: true, calcArea: 12.5 });

        const siteWorkdays = await TrackingFactory.siteReportWorkday(siteReport).create();
        await TrackingEntryFactory.gender(siteWorkdays).create({ amount: 7 });
        const directWorkdays = await TrackingFactory.projectReportWorkday(projectReport).create({ collection: DIRECT });
        await TrackingEntryFactory.gender(directWorkdays).create({ amount: 5 });
        await TrackingEntryFactory.age(directWorkdays).create({ amount: 999 });
        const hiddenWorkdays = await TrackingFactory.projectReportWorkday(projectReport).create({ hidden: true });
        await TrackingEntryFactory.gender(hiddenWorkdays).create({ amount: 999 });
        const jobs = await TrackingFactory.projectReportJobs(projectReport).create({ collection: FULL_TIME });
        await TrackingEntryFactory.gender(jobs).create({ amount: 3 });

        const hectaresGoal = await TrackingFactory.projectHectaresGoal(project).create();
        await TrackingEntryFactory.years(hectaresGoal, "1-year").create({ amount: 50 });
        const treesGoal = await TrackingFactory.projectTreesGoal(project).create();
        await TrackingEntryFactory.years(treesGoal, "1-year").create({ amount: 400 });
      }

      const shared = {
        plantingStatus: "in-progress",
        totalProjectReports: 3,
        treesPlantedCount: 100,
        seedsPlantedCount: 20,
        regeneratedTreesCount: 30,
        totalHectaresRestoredSum: 12.5,
        totalHectaresRestoredGoal: 50,
        treesGrownGoal: 400
      };
      const { data, index } = await getIndex();
      expect(index).toMatchObject({
        resource: "projectMetas",
        requestPath: "/entities/v3/projects/projectsMeta",
        total: 4
      });
      expect(data.map(({ id }) => id)).toEqual([...projects, empty].map(({ uuid }) => uuid));
      // Workdays are 7 on the site report, 5 on the project report and 6 self-reported before the cutoff.
      // Unlike the full DTO, the cards count the sites and nurseries in any status.
      for (const { attributes } of data.slice(0, 3))
        expect(attributes).toMatchObject({ totalSites: 2, totalNurseries: 3 });
      expect(data[0].attributes).toMatchObject({ ...shared, combinedWorkdayCount: 18, totalJobsCreated: 3 });
      // HBF counts the direct workdays as jobs.
      expect(data[1].attributes).toMatchObject({ ...shared, totalJobsCreated: 5, jobsCreatedGoal: 250 });
      expect(data[2].attributes).toMatchObject({ ...shared, totalJobsCreated: 3, jobsCreatedGoal: 80 });
      expect(data[3].attributes).toMatchObject({
        plantingStatus: null,
        totalSites: 0,
        totalNurseries: 0,
        totalProjectReports: 0,
        treesPlantedCount: 0,
        totalHectaresRestoredSum: 0,
        totalJobsCreated: 0,
        treesGrownGoal: 0
      });

      for (const [i, { uuid }] of projects.entries()) {
        const { dto } = await processor.getFullDto((await processor.findOne(uuid))!);
        expect(dto).toMatchObject(shared);
        expect(dto.combinedWorkdayCount).toBe(data[i].attributes.combinedWorkdayCount);
        expect(dto.totalJobsCreated).toBe(data[i].attributes.totalJobsCreated);
      }
    });

    it("runs the same number of queries for any number of projects", async () => {
      const countQueries = async () => {
        const querySpy = jest.spyOn(Project.sql, "query");
        await getIndex();
        const { length } = querySpy.mock.calls;
        querySpy.mockRestore();
        return length;
      };
      const addProject = async () => {
        const project = await createProject({ frameworkKey: "ppc" });
        const site = await SiteFactory.create({ projectId: project.id, status: "approved" });
        await SiteReportFactory.create({ siteId: site.id, status: "approved", dueAt: new Date() });
        const report = await ProjectReportFactory.create({
          projectId: project.id,
          status: "approved",
          dueAt: new Date()
        });
        await TrackingFactory.projectReportWorkday(report).create();
        await TrackingFactory.projectTreesGoal(project).create();
      };

      await addProject();
      const single = await countQueries();
      expect(single).toBeGreaterThan(0);
      for (let i = 0; i < 4; i++) await addProject();
      expect(await countQueries()).toBe(single);
    });

    it("matches the search against the project and organisation names", async () => {
      const organisation = await OrganisationFactory.create({ name: "Green Belt Org" });
      const byOrganisation = await createProject({ name: "Hillside", organisationId: organisation.id });
      const byName = await createProject({ name: "Green Valley" });
      await createProject({ name: "Riverside" });

      expect((await getIndex({ search: "Green" })).ids).toEqual([byOrganisation.uuid, byName.uuid]);
      expect((await getIndex({ search: "Belt Org" })).ids).toEqual([byOrganisation.uuid]);
    });

    it("filters, paginates and only lists the user's projects", async () => {
      const kenya = await createProject({
        name: "Alpha Forest",
        frameworkKey: "ppc",
        level0Project: ["KEN"],
        status: "approved"
      });
      const ghana = await createProject({
        name: "Beta Forest",
        frameworkKey: "hbf",
        level0Project: ["GHA"],
        status: "draft"
      });
      const peru = await createProject({
        name: "Gamma",
        frameworkKey: "terrafund-enterprises",
        level0Project: ["PER"],
        status: "approved"
      });
      await ProjectFactory.create({ name: "Other Forest" });
      await ProjectReportFactory.create({ projectId: kenya.id, status: "approved", plantingStatus: "completed" });
      await ProjectReportFactory.create({ projectId: ghana.id, status: "approved", plantingStatus: "in-progress" });

      expect((await getIndex()).ids).toEqual([kenya.uuid, ghana.uuid, peru.uuid]);
      expect((await getIndex({ search: "Forest" })).ids).toEqual([kenya.uuid, ghana.uuid]);
      expect((await getIndex({ status: ["approved"] })).ids).toEqual([kenya.uuid, peru.uuid]);
      expect((await getIndex({ frameworkKey: ["ppc", "hbf"] })).ids).toEqual([kenya.uuid, ghana.uuid]);
      expect((await getIndex({ country: ["KEN", "PER"] })).ids).toEqual([kenya.uuid, peru.uuid]);
      expect((await getIndex({ plantingStatus: ["completed", "not-available"] })).ids).toEqual([kenya.uuid, peru.uuid]);

      const page = await getIndex({ page: { size: 2, number: 2 } });
      expect(page.ids).toEqual([peru.uuid]);
      expect(page.index).toMatchObject({ total: 3, pageNumber: 2 });

      const none = await getIndex({ search: "Nothing" });
      expect(none.index).toMatchObject({ total: 0 });
      expect(none.ids).toEqual([]);
    });

    it("filters by organisation", async () => {
      const organisation = await OrganisationFactory.create();
      const mine = await createProject({ organisationId: organisation.id });
      await createProject({ organisationId: (await OrganisationFactory.create()).id });

      const { ids, index } = await getIndex({ organisationUuid: organisation.uuid });
      expect(ids).toEqual([mine.uuid]);
      expect(index).toMatchObject({ total: 1 });
      expect((await getIndex({ organisationUuid: "missing" })).ids).toEqual([]);
    });

    it("includes the projects of the user's own organisation when filtering by it", async () => {
      const organisation = await OrganisationFactory.create();
      await user.update({ organisationId: organisation.id });
      const notAdded = await ProjectFactory.create({ organisationId: organisation.id });
      const otherOrganisation = await OrganisationFactory.create();
      const added = await createProject({ organisationId: otherOrganisation.id });
      await ProjectFactory.create({ organisationId: otherOrganisation.id });

      expect((await getIndex({ organisationUuid: organisation.uuid }, ["manage-own"])).ids).toEqual([notAdded.uuid]);
      // Other organisations and the unfiltered index stay limited to the projects the user was added to.
      expect((await getIndex({ organisationUuid: otherOrganisation.uuid }, ["manage-own"])).ids).toEqual([added.uuid]);
      expect((await getIndex({}, ["manage-own"])).ids).toEqual([added.uuid]);
    });

    it("rejects users that can't read projects", async () => {
      await ProjectFactory.create();
      mockContextForUser(user);
      const document = buildJsonApi(ProjectMetaDto, { pagination: "number" });
      await expect(processor.addProjectsMetaIndex(document, {})).rejects.toThrow(UnauthorizedException);
    });
  });

  describe("getProjectsMetaFilterOptions", () => {
    it("lists the programmes and countries of the user's projects once each", async () => {
      const user = await UserFactory.create();
      const projects = [
        await ProjectFactory.create({ frameworkKey: "ppc", level0Project: ["KEN"] }),
        await ProjectFactory.create({ frameworkKey: "ppc", level0Project: ["KEN"] }),
        await ProjectFactory.create({ frameworkKey: "hbf", level0Project: ["GHA", "BRA"] }),
        await ProjectFactory.create({ frameworkKey: null, level0Project: null })
      ];
      for (const { id } of projects)
        await ProjectUserFactory.create({ userId: user.id, projectId: id, isManaging: true });
      await ProjectFactory.create({ frameworkKey: "terrafund-enterprises", level0Project: ["PER"] });

      mockContextForUser(user, "projects-manage");
      expect(await processor.getProjectsMetaFilterOptions()).toEqual({
        frameworkKeys: ["hbf", "ppc"],
        countries: ["BRA", "GHA", "KEN"]
      });
    });

    it("offers nothing to users without a project scope", async () => {
      await ProjectFactory.create({ frameworkKey: "ppc", level0Project: ["KEN"] });
      mockContextForUser(await UserFactory.create());
      expect(await processor.getProjectsMetaFilterOptions()).toEqual({ frameworkKeys: [], countries: [] });
    });
  });

  describe("findOne", () => {
    it("returns the requested project", async () => {
      const project = await ProjectFactory.create({});
      const result = await processor.findOne(project.uuid);
      expect(result!.id).toBe(project.id);
    });
  });

  describe("update", () => {
    it("can update the isTest flag", async () => {
      const project = await ProjectFactory.create({ isTest: false });
      setMockedPermissions("projects-read");
      await expect(processor.update(project, { isTest: false })).rejects.toThrow(UnauthorizedException);
      expect(project.isTest).toBe(false);
      await processor.update(project, {});
      expect(project.isTest).toBe(false);

      setMockedPermissions(`framework-${project.frameworkKey}`);
      await processor.update(project, { isTest: true });
      expect(project.isTest).toBe(true);
    });

    it("records polygon handoff audits when submission or baseline change", async () => {
      const project = await ProjectFactory.create({
        polygonDataSubmission: "no-polygons-submitted",
        readyForBaseline: false
      });
      await AuditStatus.destroy({
        where: { auditableId: project.id, auditableType: Project.LARAVEL_TYPE },
        force: true
      });

      await processor.update(project, {
        polygonDataSubmission: "all-polygons-received",
        readyForBaseline: true,
        polygonHandoffComment: "verified"
      });
      await project.reload();
      expect(project.polygonDataSubmission).toBe("all-polygons-received");
      expect(project.readyForBaseline).toBe(true);

      const audits = await AuditStatus.for(project).findAll({ order: [["id", "ASC"]] });
      const handoff = audits.filter(a => a.type === "polygon-data-submission" || a.type === "ready-for-baseline");
      expect(handoff.length).toBe(2);
      expect(handoff.map(a => a.comment)).toEqual(["verified", "verified"]);
      expect(handoff.map(({ oldStatus, newStatus }) => ({ oldStatus, newStatus }))).toEqual([
        { oldStatus: "no-polygons-submitted", newStatus: "all-polygons-received" },
        { oldStatus: "no", newStatus: "yes" }
      ]);
    });

    it("records audits when project QA status fields change", async () => {
      const project = await ProjectFactory.create({
        projectQaStatus1: null,
        projectQaStatus2: null
      });
      await AuditStatus.destroy({
        where: { auditableId: project.id, auditableType: Project.LARAVEL_TYPE },
        force: true
      });

      await processor.update(project, {
        projectQaStatus1: "qa-in-progress",
        projectQaStatus2: "qa-completed",
        polygonHandoffComment: "qa review"
      });
      await project.reload();
      expect(project.projectQaStatus1).toBe("qa-in-progress");
      expect(project.projectQaStatus2).toBe("qa-completed");

      const audits = await AuditStatus.for(project).findAll({ order: [["id", "ASC"]] });
      const qaAudits = audits.filter(a => a.type === "project-qa-status-1" || a.type === "project-qa-status-2");
      expect(qaAudits).toHaveLength(2);
      expect(qaAudits.map(a => ({ type: a.type, status: a.status, comment: a.comment }))).toEqual([
        { type: "project-qa-status-1", status: "qa-in-progress", comment: "qa review" },
        { type: "project-qa-status-2", status: "qa-completed", comment: "qa review" }
      ]);
    });

    it("should call super.update", async () => {
      const project = await ProjectFactory.create();
      const spy = jest.spyOn(EntityProcessor.prototype, "update");
      const update = { feedback: "foo" };
      await processor.update(project, update);
      expect(spy).toHaveBeenCalledWith(project, update);
    });
  });

  describe("DTOs", () => {
    it("includes calculated fields in ProjectLightDto", async () => {
      const org = await OrganisationFactory.create();
      const { uuid } = await ProjectFactory.create({
        organisationId: org.id,
        frameworkKey: "foofund" as FrameworkKey,
        level0Project: ["GHA"]
      });

      setMockedPermissions("projects-read");
      const { models } = await processor.findMany({});
      const { id, dto } = await processor.getLightDto(models[0]);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: true,
        organisationName: org.name,
        level0Project: ["GHA"]
      });
    });

    describe("plantingStatus", () => {
      it("uses plantingStatus from the most recent approved report with planting progress data (by dueAt)", async () => {
        const { id: projectId, uuid } = await ProjectFactory.create();

        await ProjectReportFactory.create({
          projectId,
          status: "approved",
          dueAt: DateTime.now().minus({ months: 3 }).toJSDate(),
          plantingStatus: "not-started"
        });
        await ProjectReportFactory.create({
          projectId,
          status: "approved",
          dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
          plantingStatus: "in-progress"
        });
        await ProjectReportFactory.create({
          projectId,
          status: "approved",
          dueAt: DateTime.now().minus({ months: 2 }).toJSDate(),
          plantingStatus: "completed"
        });
        await ProjectReportFactory.create({
          projectId,
          status: "draft",
          dueAt: DateTime.now().toJSDate(),
          plantingStatus: "replacement-planting"
        });

        const project = await processor.findOne(uuid);
        const { dto: fullDto } = await processor.getFullDto(project!);
        expect(fullDto.plantingStatus).toBe("in-progress");

        setMockedPermissions("projects-read");
        const { models } = await processor.findMany({});
        const { dto: lightDto } = await processor.getLightDto(models[0]);
        expect(lightDto.plantingStatus).toBe("in-progress");
      });

      it("ignores a newer approved report with null plantingStatus even if progress fields are filled", async () => {
        const { id: projectId, uuid } = await ProjectFactory.create();

        await ProjectReportFactory.create({
          projectId,
          status: "approved",
          dueAt: DateTime.now().minus({ months: 1 }).toJSDate(),
          plantingStatus: "in-progress"
        });
        await ProjectReportFactory.create({
          projectId,
          status: "approved",
          dueAt: DateTime.now().toJSDate(),
          plantingStatus: null,
          landscapeCommunityContribution: "community narrative",
          communityProgress: "Planting still in progress"
        });

        const project = await processor.findOne(uuid);
        const { dto: fullDto } = await processor.getFullDto(project!);
        expect(fullDto.plantingStatus).toBe("in-progress");

        setMockedPermissions("projects-read");
        const { models } = await processor.findMany({});
        const { dto: lightDto } = await processor.getLightDto(models[0]);
        expect(lightDto.plantingStatus).toBe("in-progress");
      });

      it("returns null when no approved reports and project has no plantingStatus", async () => {
        const { uuid } = await ProjectFactory.create();

        const project = await processor.findOne(uuid);
        const { dto: fullDto } = await processor.getFullDto(project!);
        expect(fullDto.plantingStatus).toBeNull();

        setMockedPermissions("projects-read");
        const { models } = await processor.findMany({});
        const { dto: lightDto } = await processor.getLightDto(models[0]);
        expect(lightDto.plantingStatus).toBeNull();
      });
    });

    it("includes calculated fields in ProjectFullDto", async () => {
      const org = await OrganisationFactory.create();
      const application = await ApplicationFactory.create({ organisationUuid: org.uuid });
      let project = await ProjectFactory.create({
        organisationId: org.id,
        frameworkKey: "barfund" as FrameworkKey,
        applicationId: application.id,
        level0Project: ["KEN"]
      });
      const { id: projectId, uuid } = project;
      const approvedSites = [await SiteFactory.create({ projectId, status: "approved" })];
      approvedSites.push(await SiteFactory.create({ projectId, status: "approved" }));
      await SiteFactory.create({ projectId, status: "draft" });
      const approvedNurseries = await NurseryFactory.createMany(3, { projectId, status: "approved" });
      const unapprovedNursery = await NurseryFactory.create({ projectId, status: "information-required" });

      const approvedProjectReports = [
        await ProjectReportFactory.create({ projectId, status: "approved", dueAt: new Date() })
      ];
      approvedProjectReports.push(
        await ProjectReportFactory.create({
          projectId,
          status: "approved",
          dueAt: DateTime.fromJSDate(new Date(Tracking.DEMOGRAPHIC_COUNT_CUTOFF)).minus({ months: 1 }).toJSDate()
        })
      );
      const approvedSiteReports = [
        await SiteReportFactory.create({ siteId: approvedSites[0].id, status: "approved", dueAt: new Date() })
      ];
      approvedSiteReports.push(
        await SiteReportFactory.create({ siteId: approvedSites[1].id, status: "approved", dueAt: new Date() })
      );
      approvedSiteReports.push(
        await SiteReportFactory.create({
          siteId: approvedSites[1].id,
          status: "approved",
          dueAt: DateTime.fromJSDate(new Date(Tracking.DEMOGRAPHIC_COUNT_CUTOFF)).minus({ months: 1 }).toJSDate()
        })
      );

      const treeCounts = approvedSiteReports.map(({ numTreesRegenerating }) => numTreesRegenerating);
      const treeSpecies = flatten(
        await Promise.all(
          approvedSiteReports.map(report =>
            TreeSpeciesFactory.siteReportTreePlanted(report).createMany(faker.number.int({ min: 1, max: 10 }))
          )
        )
      );
      await TreeSpeciesFactory.siteReportNonTree(approvedSiteReports[0]).createMany(5);
      await TreeSpeciesFactory.siteReportTreePlanted(approvedSiteReports[0]).createMany(2, { hidden: true });
      const seedings = flatten(
        await Promise.all(
          approvedSiteReports.map(report =>
            SeedingFactory.siteReport(report).createMany(faker.number.int({ min: 1, max: 10 }))
          )
        )
      );
      await SeedingFactory.siteReport(approvedSiteReports[0]).createMany(2, { hidden: true });
      const regeneratedTreesCount = sum(treeCounts);
      const treesPlantedCount = sumBy(treeSpecies, "amount");
      const seedsPlantedCount = sumBy(seedings, "amount");

      const approvedNurseryReports = await Promise.all(
        approvedNurseries
          .slice(0, 2)
          .map(({ id }) => NurseryReportFactory.create({ nurseryId: id, status: "approved" }))
      );
      const nurserySeedlings = flatten(
        await Promise.all(
          approvedNurseryReports.map(report =>
            TreeSpeciesFactory.nurseryReportSeedling(report).createMany(faker.number.int({ min: 1, max: 10 }))
          )
        )
      );
      await TreeSpeciesFactory.nurseryReportSeedling(approvedNurseryReports[0]).create({ hidden: true });
      const unapprovedNurseryReport = await NurseryReportFactory.create({
        nurseryId: unapprovedNursery.id,
        status: "approved"
      });
      await TreeSpeciesFactory.nurseryReportSeedling(unapprovedNurseryReport).create();
      const treesSeedlingsGrownCount = sumBy(nurserySeedlings, "amount");

      // incomplete reports
      await ProjectReportFactory.create({ projectId, status: "information-required" });
      await SiteReportFactory.create({ siteId: approvedSites[0].id, status: "due" });
      const draftNurseryReport = await NurseryReportFactory.create({
        nurseryId: approvedNurseries[1].id,
        status: "draft"
      });
      await TreeSpeciesFactory.nurseryReportSeedling(draftNurseryReport).create();

      const sitePolygons = flatten(
        await Promise.all(
          approvedSites.map(({ uuid }) =>
            SitePolygonFactory.create({ siteUuid: uuid, status: "approved", isActive: true })
          )
        )
      );

      // Because of the "demographics cutoff" logic, we have to carefully construct a set of
      // workdays that are on site and project reports, with some that are from before the cutoff,
      // and some that are after.
      const siteDemographicAfterCutoff = await TrackingFactory.siteReportWorkday(approvedSiteReports[0]).create();
      const siteDemographicBeforeCutoff = await TrackingFactory.siteReportWorkday(approvedSiteReports[2]).create();
      const projectDemographicAfterCutoff = await TrackingFactory.projectReportWorkday(
        approvedProjectReports[0]
      ).create();
      const projectDemographicBeforeCutoff = await TrackingFactory.projectReportWorkday(
        approvedProjectReports[1]
      ).create();
      let workdayCountAfterCutoff = (await TrackingEntryFactory.gender(siteDemographicAfterCutoff).create()).amount;
      workdayCountAfterCutoff += (await TrackingEntryFactory.gender(projectDemographicAfterCutoff).create()).amount;
      let workdayCountBeforeCutoff = (await TrackingEntryFactory.gender(siteDemographicBeforeCutoff).create()).amount;
      workdayCountBeforeCutoff += (await TrackingEntryFactory.gender(projectDemographicBeforeCutoff).create()).amount;
      await TrackingEntryFactory.age(siteDemographicAfterCutoff).create();
      await TrackingEntryFactory.age(projectDemographicBeforeCutoff).create();
      const selfReportedWorkdayCount = (reports: (SiteReport | ProjectReport)[]) =>
        sumBy(reports, "workdaysPaid") + sumBy(reports, "workdaysVolunteer");

      const totalJobsCreated = sum(
        await Promise.all(
          approvedProjectReports.map(async report => {
            const fullTime = await TrackingFactory.projectReportJobs(report).create({ collection: FULL_TIME });
            const partTime = await TrackingFactory.projectReportJobs(report).create({ collection: PART_TIME });
            const { amount: fullTimeAmount } = await TrackingEntryFactory.gender(fullTime).create();
            const { amount: partTimeAmount } = await TrackingEntryFactory.gender(partTime).create();
            return fullTimeAmount + partTimeAmount;
          })
        )
      );

      const hectaresGoal = await TrackingFactory.projectHectaresGoal(project).create();
      const hectaresEntries = await Promise.all([
        TrackingEntryFactory.years(hectaresGoal, "1-year").create(),
        TrackingEntryFactory.years(hectaresGoal, "2-year").create(),
        TrackingEntryFactory.strategy(hectaresGoal, "anr").create()
      ]);
      const totalHectaresRestoredGoal = sumBy(
        hectaresEntries.filter(({ type }) => type === "years"),
        "amount"
      );

      const treesGoal = await TrackingFactory.projectTreesGoal(project).create();
      const treeEntries = await Promise.all([
        TrackingEntryFactory.years(treesGoal, "1-year").create(),
        TrackingEntryFactory.years(treesGoal, "2-year").create(),
        TrackingEntryFactory.strategy(treesGoal, "anr").create(),
        TrackingEntryFactory.strategy(treesGoal, "direct-seeding").create(),
        TrackingEntryFactory.strategy(treesGoal, "tree-planting").create()
      ]);
      const treesGrownGoal = sumBy(
        treeEntries.filter(
          ({ type, subtype }) =>
            type === "years" || (type === "strategy" && ["anr", "direct-seeding"].includes(subtype ?? ""))
        ),
        "amount"
      );
      const treesPlantedGoalYears = sumBy(
        treeEntries.filter(({ type }) => type === "years"),
        "amount"
      );
      const goalTreesRestoredAnr = sumBy(
        treeEntries.filter(({ type, subtype }) => type === "strategy" && subtype === "anr"),
        "amount"
      );
      const seedsGrownGoal = sumBy(
        treeEntries.filter(({ type, subtype }) => type === "strategy" && subtype === "direct-seeding"),
        "amount"
      );
      const treesToBeRestoredGoal = Math.round(
        treesPlantedGoalYears * ((project.survivalRate ?? 0) / 100) + goalTreesRestoredAnr
      );

      await TreeSpeciesFactory.projectTreePlanted(project).create({ amount: 400 });
      await TreeSpeciesFactory.projectTreePlanted(project).create({ amount: 75 });
      await TreeSpeciesFactory.projectTreePlanted(project).create({ amount: 999, hidden: true });
      const treesToBePlantedSpeciesGoalTotal = 475;

      project = (await processor.findOne(uuid)) as Project;
      const { id, dto } = await processor.getFullDto(project);
      expect(id).toEqual(uuid);
      expect(dto).toMatchObject({
        uuid,
        lightResource: false,
        level0Project: ["KEN"],
        organisationName: org.name,
        totalSites: approvedSites.length,
        totalNurseries: approvedNurseries.length,
        totalOverdueReports: 3,
        totalProjectReports: 3,
        assistedNaturalRegenerationList: [
          {
            name: approvedSites[0].name,
            treeCount: treeCounts[0]
          },
          {
            name: approvedSites[1].name,
            treeCount: sum(treeCounts.slice(1))
          }
        ],
        regeneratedTreesCount,
        treesPlantedCount,
        seedsPlantedCount,
        treesSeedlingsGrownCount,
        treesRestoredPpc:
          regeneratedTreesCount +
          (treesPlantedCount * ((project?.survivalRate ?? 0) / 100) +
            (seedsPlantedCount * (project?.directSeedingSurvivalRate ?? 0)) / 100),
        totalHectaresRestoredSum: sumBy(sitePolygons, "calcArea"),
        workdayCount: workdayCountAfterCutoff + workdayCountBeforeCutoff,
        selfReportedWorkdayCount: selfReportedWorkdayCount([...approvedSiteReports, ...approvedProjectReports]),
        combinedWorkdayCount:
          workdayCountAfterCutoff + selfReportedWorkdayCount([approvedSiteReports[2], approvedProjectReports[1]]),
        totalJobsCreated,
        application: {
          uuid: application.uuid,
          fundingProgrammeName: (await application.$get("fundingProgramme"))?.name,
          projectPitchUuid: null
        },
        totalHectaresRestoredGoal,
        treesGrownGoal,
        goalTreesRestoredAnr,
        seedsGrownGoal,
        treesToBeRestoredGoal,
        treesToBePlantedSpeciesGoalTotal
      });
    });

    it("includes trees-planted-goal years in restoration goals", async () => {
      const survivalRate = 80;
      const { uuid } = await ProjectFactory.create({ survivalRate });
      const project = (await processor.findOne(uuid)) as Project;

      const treesGoal = await TrackingFactory.projectTreesGoal(project).create();
      const treesPlantedGoal = await TrackingFactory.projectTreesGoal(project).create({
        type: Tracking.TREES_PLANTED_GOAL_TYPE
      });
      const yearEntries = await Promise.all([
        TrackingEntryFactory.years(treesPlantedGoal, "1-year").create({ amount: 1000 }),
        TrackingEntryFactory.years(treesPlantedGoal, "2-year").create({ amount: 500 })
      ]);
      const anr = await TrackingEntryFactory.strategy(treesGoal, "anr").create({ amount: 200 });
      const directSeeding = await TrackingEntryFactory.strategy(treesGoal, "direct-seeding").create({ amount: 50 });
      const treesPlantedGoalYears = sumBy(yearEntries, "amount");

      const { dto } = await processor.getFullDto(project);
      expect(dto.treesGrownGoal).toEqual(treesPlantedGoalYears + anr.amount + directSeeding.amount);
      expect(dto.goalTreesRestoredAnr).toEqual(anr.amount);
      expect(dto.seedsGrownGoal).toEqual(directSeeding.amount);
      expect(dto.treesToBeRestoredGoal).toEqual(Math.round(treesPlantedGoalYears * (survivalRate / 100) + anr.amount));
    });

    it("includes the Fundo Flora indicator goals", async () => {
      const { uuid } = await ProjectFactory.create();
      const project = (await processor.findOne(uuid)) as Project;

      const treesGoal = await TrackingFactory.projectTreesGoal(project).create();
      const treesPlantedGoal = await TrackingFactory.projectTreesGoal(project).create({
        type: Tracking.TREES_PLANTED_GOAL_TYPE
      });
      await TrackingEntryFactory.years(treesPlantedGoal, "1-year").create({ amount: 1000 });
      await TrackingEntryFactory.years(treesPlantedGoal, "2-year").create({ amount: 500 });
      await TrackingEntryFactory.strategy(treesGoal, "anr").create({ amount: 200 });
      await TrackingEntryFactory.strategy(treesGoal, "direct-seeding").create({ amount: 50 });
      await TrackingEntryFactory.strategy(treesGoal, "tree-planting").create({ amount: 300 });

      const nurseries = await NurseryFactory.createMany(2, { projectId: project.id, status: "draft" });
      await TreeSpeciesFactory.nurserySeedling(nurseries[0]).create({ amount: 300 });
      await TreeSpeciesFactory.nurserySeedling(nurseries[1]).create({ amount: 120 });
      await TreeSpeciesFactory.nurserySeedling(nurseries[1]).create({ amount: 999, hidden: true });
      await TreeSpeciesFactory.nurserySeedling(await NurseryFactory.create()).create({ amount: 777 });

      const fullTime = await TrackingFactory.projectJobs(project).create({ collection: FULL_TIME });
      const partTime = await TrackingFactory.projectJobs(project).create({ collection: PART_TIME });
      const { amount: fullTimeAmount } = await TrackingEntryFactory.gender(fullTime).create({ amount: 40 });
      await TrackingEntryFactory.age(fullTime).create({ amount: 40 });
      await TrackingEntryFactory.gender(partTime).create({ amount: 15 });

      const { dto } = await processor.getFullDto(project);
      expect(dto.treesPlantedGoal).toEqual(300);
      expect(dto.treesSeedlingsGoal).toEqual(420);
      expect(dto.fullTimeJobsGoal).toEqual(fullTimeAmount);
      expect(dto.goalTreesRestoredAnr).toEqual(200);
    });

    it("loads association data", async () => {
      const project = await ProjectFactory.create();
      const sites = await SiteFactory.createMany(2, { status: "approved", projectId: project.id });
      const siteReports = [
        ...(await SiteReportFactory.createMany(2, { status: "approved", siteId: sites[0].id })),
        await SiteReportFactory.create({ status: "approved", siteId: sites[1].id })
      ];
      const dueReport = await SiteReportFactory.create({ status: "due" });
      const treesPlantedCount = sumBy(
        [
          ...(await TreeSpeciesFactory.siteReportTreePlanted(siteReports[0]).createMany(2)),
          await TreeSpeciesFactory.siteReportTreePlanted(siteReports[1]).create(),
          await TreeSpeciesFactory.siteReportTreePlanted(siteReports[2]).create()
        ],
        "amount"
      );
      // ignored
      await TreeSpeciesFactory.siteReportTreePlanted(dueReport).create();

      const result = await processor.getLightDtos([project]);
      expect(result[0].dto.treesPlantedCount).toEqual(treesPlantedCount);
    });
  });

  describe("create", () => {
    it("throws if a valid form is not provided", async () => {
      await expect(processor.create({ formUuid: "fake-uuid" })).rejects.toThrow(
        "Invalid form for project creation: fake-uuid"
      );

      let form = await EntityFormFactory.site().create({ frameworkKey: "terrafund-non-profits" });
      await expect(processor.create({ formUuid: form.uuid })).rejects.toThrow(
        `Invalid form for project creation: ${form.uuid}`
      );

      form = await EntityFormFactory.project().create({ frameworkKey: null });
      await expect(processor.create({ formUuid: form.uuid })).rejects.toThrow(
        `Invalid form for project creation: ${form.uuid}`
      );
    });

    it("throws if an invalid application UUID is provided", async () => {
      const form = await EntityFormFactory.project().create();
      await expect(processor.create({ formUuid: form.uuid, applicationUuid: "fake-uuid" })).rejects.toThrow(
        "Invalid application for project creation: fake-uuid"
      );
    });

    it("throws if the user doesn't have a valid org", async () => {
      const form = await EntityFormFactory.project().create();
      await expect(processor.create({ formUuid: form.uuid })).rejects.toThrow(
        "Current user does not have an organisation associated"
      );
    });

    it("throws if the application doesn't have a valid org", async () => {
      const form = await EntityFormFactory.project().create();
      const application = await ApplicationFactory.create({ organisationUuid: null });
      await expect(processor.create({ formUuid: form.uuid, applicationUuid: application.uuid })).rejects.toThrow(
        `Invalid application for project creation: ${application.uuid}`
      );
    });

    it("creates a test project if the org is a test org", async () => {
      const org = await OrganisationFactory.create({ isTest: true });
      const user = await UserFactory.create({ organisationId: org.id });
      mockContextForUser(user);
      const form = await EntityFormFactory.project().create();
      const project = await processor.create({ formUuid: form.uuid });
      expect(project.isTest).toBe(true);
    });

    it("creates blank project if there is no application", async () => {
      const org = await OrganisationFactory.create();
      const user = await UserFactory.create({ organisationId: org.id });
      mockContextForUser(user);
      const form = await EntityFormFactory.project().create();
      const project = await processor.create({ formUuid: form.uuid });
      expect(project.isTest).toBe(false);
      expect(project.frameworkKey).toBe(form.frameworkKey);
      expect(project.organisationId).toBe(org.id);
    });

    it("establishes a project user connection", async () => {
      const org = await OrganisationFactory.create();
      const user = await UserFactory.create({ organisationId: org.id });
      mockContextForUser(user);
      const form = await EntityFormFactory.project().create();
      const project = await processor.create({ formUuid: form.uuid });
      const projectUser = await ProjectUser.findOne({ where: { projectId: project.id, userId: user.id } });
      expect(projectUser).toBeDefined();
    });

    it("adds all org users when creating with an application", async () => {
      const org = await OrganisationFactory.create();
      const userIds = (await UserFactory.createMany(3, { organisationId: org.id })).map(({ id }) => id);
      const form = await EntityFormFactory.project().create();
      const application = await ApplicationFactory.create({ organisationUuid: org.uuid });
      const pitch = await ProjectPitchFactory.create();
      await FormSubmissionFactory.create({ applicationId: application.id, projectPitchUuid: pitch.uuid });
      const project = await processor.create({ formUuid: form.uuid, applicationUuid: application.uuid });
      const projectUserIds = (await ProjectUser.findAll({ where: { projectId: project.id } })).map(
        ({ userId }) => userId
      );
      expect(userIds.sort()).toEqual(projectUserIds.sort());
    });

    it("throws if the application doesn't have a pitch", async () => {
      const org = await OrganisationFactory.create();
      const form = await EntityFormFactory.project().create();
      const application = await ApplicationFactory.create({ organisationUuid: org.uuid });
      await expect(processor.create({ formUuid: form.uuid, applicationUuid: application.uuid })).rejects.toThrow(
        `No pitch found for application: ${application.uuid}`
      );
    });

    it("copies application attributes when creating the project", async () => {
      const org = await OrganisationFactory.create();
      const form = await EntityFormFactory.project().create();
      const application = await ApplicationFactory.create({ organisationUuid: org.uuid });
      const pitch = await ProjectPitchFactory.create({
        // Spot check a couple attributes
        projectName: "Test Pitch",
        descriptionOfProjectTimeline: faker.lorem.paragraph(),
        indirectEntities: faker.lorem.paragraph(),
        gliComponents: ["restoration-of-degraded-landscapes", "knowledge-management-and-monitoring-system"],
        incomeGeneratingActivities: ["cookstoves", "beekeeping"]
      });
      await FormSubmissionFactory.create({ applicationId: application.id, projectPitchUuid: pitch.uuid });

      const project = await processor.create({ formUuid: form.uuid, applicationUuid: application.uuid });
      expect(project.applicationId).toBe(application.id);
      expect(project.organisationId).toBe(org.id);
      expect(project.frameworkKey).toBe(form.frameworkKey);
      expect(project.name).toBe(pitch.projectName);
      expect(project.descriptionOfProjectTimeline).toBe(pitch.descriptionOfProjectTimeline);
      expect(project.indirectEntities).toBe(pitch.indirectEntities);
      expect(project.gliComponents).toEqual(pitch.gliComponents);
      expect(project.incomeGeneratingActivities).toEqual(pitch.incomeGeneratingActivities);
    });

    it("copies trees, demographics and media from the pitch when creating the project", async () => {
      const org = await OrganisationFactory.create();
      const form = await EntityFormFactory.project().create();
      const application = await ApplicationFactory.create({ organisationUuid: org.uuid });
      const pitch = await ProjectPitchFactory.create({});
      await FormSubmissionFactory.create({ applicationId: application.id, projectPitchUuid: pitch.uuid });

      const pitchTrees = await TreeSpeciesFactory.projectPitchTreePlanted(pitch).createMany(3);
      // hidden trees should be ignored
      await TreeSpeciesFactory.projectPitchTreePlanted(pitch).create({ hidden: true });

      const pitchDemographic = await TrackingFactory.projectPitch(pitch).create();
      const pitchEntries = await Promise.all([
        TrackingEntryFactory.gender(pitchDemographic).create({ amount: 10 }),
        TrackingEntryFactory.age(pitchDemographic).create({ amount: 10 })
      ]);

      const pitchMedia = await MediaFactory.projectPitch(pitch).create({ collectionName: "detailed_project_budget" });
      const engagementMedia = await MediaFactory.projectPitch(pitch).create({
        collectionName: "community_engagement_documentation"
      });
      await MediaFactory.projectPitch(pitch).create({ collectionName: "ignored_collection" });

      const project = await processor.create({ formUuid: form.uuid, applicationUuid: application.uuid });
      const projectTrees = await TreeSpecies.for(project).findAll();
      expect(projectTrees.length).toBe(pitchTrees.length);
      for (const { collection, name, taxonId, amount } of pitchTrees) {
        expect(projectTrees).toContainEqual(
          expect.objectContaining({
            collection,
            name,
            taxonId,
            amount
          })
        );
      }

      const projectDemographics = await Tracking.for(project).findAll();
      expect(projectDemographics.length).toBe(1);
      expect(projectDemographics[0].type).toBe(pitchDemographic.type);
      expect(projectDemographics[0].collection).toBe(pitchDemographic.collection);
      const projectEntries = await TrackingEntry.tracking(projectDemographics[0].id).findAll();
      expect(projectEntries.length).toBe(pitchEntries.length);
      for (const { type, subtype, amount } of pitchEntries) {
        expect(projectEntries).toContainEqual(
          expect.objectContaining({
            type,
            subtype,
            amount
          })
        );
      }

      expect(mediaService().duplicateMedia).toHaveBeenCalledTimes(2);
      for (const { uuid } of [pitchMedia, engagementMedia]) {
        expect(mediaService().duplicateMedia).toHaveBeenCalledWith(
          expect.objectContaining({ uuid }),
          expect.objectContaining({ uuid: project.uuid })
        );
      }
    });
  });

  describe("export", () => {
    it("should throw if the site is not found", async () => {
      await expect(processor.export("fake-uuid", {} as Response)).rejects.toThrow(NotFoundException);
    });

    it("should throw if the site is missing a framework", async () => {
      const { uuid } = await ProjectFactory.create({ frameworkKey: null });
      await expect(processor.export(uuid, {} as Response)).rejects.toThrow(InternalServerErrorException);
    });

    it("should fill the archive with site and report exports", async () => {
      const mockSubProcessor = {
        exportAll: jest.fn()
      } as unknown as ProjectReportProcessor;
      const authSpy = jest.spyOn(entitiesService(), "authorize").mockResolvedValue();
      const createSpy = jest.spyOn(entitiesService(), "createEntityProcessor").mockReturnValue(mockSubProcessor);
      const exportSpy = jest.spyOn(entitiesService(), "entityExport").mockResolvedValue();
      const { uuid, frameworkKey, name } = await ProjectFactory.create();
      const target = {} as Archiver;
      await processor.export(uuid, {} as Archiver);
      expect(authSpy).not.toHaveBeenCalled();
      expect(exportSpy).toHaveBeenCalledWith(
        "projects",
        expect.anything(),
        [expect.objectContaining({ uuid })],
        expect.anything()
      );
      expect(createSpy).toHaveBeenCalledTimes(CHILD_ENTITIES_FOR_EXPORT.length);
      expect(mockSubProcessor.exportAll).toHaveBeenCalledTimes(CHILD_ENTITIES_FOR_EXPORT.length);
      for (const child of CHILD_ENTITIES_FOR_EXPORT) {
        expect(createSpy).toHaveBeenCalledWith(child);
        expect(mockSubProcessor.exportAll).toHaveBeenCalledWith(
          expect.objectContaining({
            projectUuid: uuid,
            target,
            frameworkKey,
            fileNamePrefix: expect.stringContaining(`${name}`)
          })
        );
      }
    });
  });

  describe("exportAll", () => {
    it("throws if the framework key is missing", async () => {
      await expect(processor.exportAll({})).rejects.toThrow("Framework key not found");
    });

    it("writes all projects to the CSV", async () => {
      setMockedPermissions("framework-ppc");
      await Project.truncate();
      const orgs = [
        await OrganisationFactory.create({ type: "non-profit-organization" }),
        await OrganisationFactory.create({ type: "for-profit-organization" })
      ];
      const projects = [
        await ProjectFactory.create({ organisationId: orgs[0].id, frameworkKey: "ppc" }),
        await ProjectFactory.create({ organisationId: orgs[1].id, frameworkKey: "ppc" })
      ];
      // non-framework project should be ignored
      await ProjectFactory.create({ frameworkKey: "terrafund-non-profits" });
      await EntityFormFactory.project(projects[0]).create();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });
      await processor.exportAll({ frameworkKey: "ppc" });

      expect(addRow).toHaveBeenCalledTimes(2);
      const result1 = addRow.mock.calls[0][0] as Project;
      expect(result1).toMatchObject({
        uuid: projects[0].uuid,
        name: projects[0].name
      });
      expect(result1.organisationReadableType).toEqual("Non Profit Organization");
      expect(result1.organisationName).toEqual(orgs[0].name);
      const result2 = addRow.mock.calls[1][0] as Project;
      expect(result2).toMatchObject({
        uuid: projects[1].uuid,
        name: projects[1].name
      });
      expect(result2.organisationReadableType).toEqual("For Profit Organization");
      expect(result2.organisationName).toEqual(orgs[1].name);
    });

    it("filters for own projects", async () => {
      await expectExportAllFiltersOwn(entitiesService(), processor, projectIdResult => ({
        isTest: false,
        frameworkKey: "ppc",
        id: { [Op.in]: projectIdResult }
      }));
    });

    it("filters for managed projects", async () => {
      await expectExportAllFiltersManaged(entitiesService(), processor, projectIdResult => ({
        isTest: false,
        frameworkKey: "ppc",
        id: { [Op.in]: projectIdResult }
      }));
    });
  });

  describe("exportMedia", () => {
    it("returns early if no projects are found", async () => {
      const localizeSpy = jest.spyOn(entitiesService(), "localizeText");
      await processor.exportMedia(["fake-uuid"], archiver("zip"));
      expect(localizeSpy).not.toHaveBeenCalled();
    });

    it("calls the service with the project", async () => {
      const mockSubProcessor = {
        exportMedia: jest.fn()
      } as unknown as SiteReportProcessor;
      const createSpy = jest.spyOn(entitiesService(), "createEntityProcessor").mockReturnValue(mockSubProcessor);
      const project = await ProjectFactory.create();
      const exportSpy = jest.spyOn(entitiesService(), "exportMedia");
      const archive = archiver("zip");
      await processor.exportMedia([project.uuid], archive);
      expect(exportSpy).toHaveBeenCalledWith(
        [expect.objectContaining({ id: project.id })],
        archive,
        expect.any(Function),
        undefined
      );
      expect(createSpy).toHaveBeenCalledTimes(3);
      expect(mockSubProcessor.exportMedia).toHaveBeenCalledTimes(3);
    });
  });

  describe("fuzzySearchMatches", () => {
    it("returns the projects in the user's frameworks containing the search", async () => {
      setMockedPermissions("framework-hbf");
      await ProjectFactory.create({ frameworkKey: "hbf", name: "Zephyr Project" });
      await ProjectFactory.create({ frameworkKey: "ppc", name: "Zephyr Other" });

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Project"]);
    });

    it("returns only the projects the user belongs to for manage-own", async () => {
      const user = await UserFactory.create();
      const project = await ProjectFactory.create({ name: "Zephyr Mine" });
      await ProjectUserFactory.create({ userId: user.id, projectId: project.id });
      await ProjectFactory.create({ name: "Zephyr Theirs" });
      mockContextForUser(user, "manage-own");

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Mine"]);
    });

    it("returns only the projects the user manages for projects-manage", async () => {
      const user = await UserFactory.create();
      const project = await ProjectFactory.create({ name: "Zephyr Managed" });
      await ProjectUserFactory.create({ userId: user.id, projectId: project.id, isManaging: true });
      await ProjectFactory.create({ name: "Zephyr Unmanaged" });
      mockContextForUser(user, "projects-manage");

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches.map(({ name }) => name)).toEqual(["Zephyr Managed"]);
    });

    it("also returns the organisations of the user's projects whose name contains the search", async () => {
      const organisation = await OrganisationFactory.create({ name: "Zephyr Org" });
      await OrganisationFactory.create({ name: "Zephyr Stranger Org" });
      await ProjectFactory.create({ frameworkKey: "hbf", name: "Forest", organisationId: organisation.id });
      setMockedPermissions("framework-hbf");

      const matches = await processor.fuzzySearchMatches("zephyr");
      expect(matches).toEqual([{ uuid: organisation.uuid, name: "Zephyr Org" }]);
    });

    it("returns nothing when no permission scopes the search", async () => {
      await ProjectFactory.create({ name: "Zephyr Project" });
      setMockedPermissions();

      expect(await processor.fuzzySearchMatches("zephyr")).toEqual([]);
    });
  });
});
