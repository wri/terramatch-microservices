import { OrganisationsService } from "./organisations.service";
import { Test } from "@nestjs/testing";
import { getQueueToken } from "@nestjs/bullmq";
import { OrganisationShowQueryDto } from "./dto/organisation-show-query.dto";
import { faker } from "@faker-js/faker";
import {
  OrganisationFactory,
  UserFactory,
  ProjectFactory,
  FinancialIndicatorFactory,
  FinancialReportFactory,
  MediaFactory,
  LeadershipFactory,
  OwnershipStakeFactory,
  FundingTypeFactory
} from "@terramatch-microservices/database/factories";
import { Organisation, Media, TreeSpecies } from "@terramatch-microservices/database/entities";
import { mockUserContext } from "@terramatch-microservices/common/util/testing";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { PolicyService } from "@terramatch-microservices/common";
import { MediaService } from "@terramatch-microservices/common/media/media.service";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { buildJsonApi } from "@terramatch-microservices/common/util";
import { OrganisationFullDto } from "@terramatch-microservices/common/dto";
import { EmbeddedMediaDto } from "@terramatch-microservices/common/dto/media.dto";
import { Response } from "express";

describe("OrganisationsService", () => {
  let service: OrganisationsService;
  let mediaService: DeepMocked<MediaService>;
  let csvExportService: DeepMocked<CsvExportService>;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        OrganisationsService,
        PolicyService,
        { provide: MediaService, useValue: (mediaService = createMock<MediaService>()) },
        { provide: CsvExportService, useValue: (csvExportService = createMock<CsvExportService>()) },
        { provide: getQueueToken("email"), useValue: {} }
      ]
    }).compile();

    service = module.get(OrganisationsService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("getFullDto", () => {
    it("counts only the organisation's own projects", async () => {
      const [organisation, withoutProjects, other] = await OrganisationFactory.createMany(3);
      await ProjectFactory.createMany(2, { organisationId: organisation.id });
      await ProjectFactory.create({ organisationId: other.id });

      const dto = await service.getFullDto(organisation);
      expect(dto).toMatchObject({ uuid: organisation.uuid, lightResource: false, totalProjects: 2 });
      expect((await service.getFullDto(withoutProjects)).totalProjects).toBe(0);
    });

    it("includes the organisation's logo", async () => {
      const [organisation, withoutLogo] = await OrganisationFactory.createMany(2);
      const logo = { uuid: "logo-uuid" } as EmbeddedMediaDto;
      mediaService.getLatestEmbeddedMedia.mockResolvedValue(new Map([[organisation.id, logo]]));

      expect((await service.getFullDto(organisation)).logo).toBe(logo);
      expect((await service.getFullDto(withoutLogo)).logo).toBeNull();
    });
  });

  describe("getLogos", () => {
    it("loads the latest media in the logo collection", async () => {
      const organisations = await OrganisationFactory.createMany(2);
      const logos = new Map([[organisations[0].id, { uuid: "logo-uuid" } as EmbeddedMediaDto]]);
      mediaService.getLatestEmbeddedMedia.mockResolvedValue(logos);

      expect(await service.getLogos(organisations)).toBe(logos);
      expect(mediaService.getLatestEmbeddedMedia).toHaveBeenCalledWith(organisations, "logo");
    });
  });

  describe("exportCsv", () => {
    it("should write the organisation profile CSV to the response", async () => {
      const org = await OrganisationFactory.create({ name: "Green Growers" });
      const response = {} as Response;
      const addRow = jest.fn();
      csvExportService.writeCsv.mockImplementation(async (_fileName, _target, _columns, writeRows) => {
        await writeRows(addRow);
      });

      await service.exportCsv(org, response);

      expect(csvExportService.writeCsv).toHaveBeenCalledWith(
        "green-growers-profile.csv",
        response,
        expect.objectContaining({ name: "Name" }),
        expect.any(Function)
      );
      expect(addRow).toHaveBeenCalledWith(org, {});
    });

    it("should use a fallback file name when the organisation has no name", async () => {
      const org = await OrganisationFactory.create({ name: null });
      csvExportService.writeCsv.mockResolvedValue(undefined);

      await service.exportCsv(org, {} as Response);

      expect(csvExportService.writeCsv).toHaveBeenCalledWith(
        "organisation-profile.csv",
        expect.anything(),
        expect.anything(),
        expect.any(Function)
      );
    });

    it("should include media URLs keyed by collection name", async () => {
      const org = await OrganisationFactory.create();
      const logo = await MediaFactory.org(org).create({ collectionName: "logo" });
      mediaService.getUrl.mockReturnValue("https://example.com/logo.png");
      const addRow = jest.fn();
      csvExportService.writeCsv.mockImplementation(async (_fileName, _target, _columns, writeRows) => {
        await writeRows(addRow);
      });

      await service.exportCsv(org, {} as Response);

      expect(mediaService.getUrl).toHaveBeenCalledWith(expect.objectContaining({ id: logo.id }));
      expect(addRow).toHaveBeenCalledWith(org, { logo: "https://example.com/logo.png" });
    });
  });

  describe("findMany", () => {
    it("should return organisations for admin user", async () => {
      await OrganisationFactory.createMany(2);
      mockUserContext({ permissions: ["framework-test"] });

      const result = await service.findMany({});

      expect(result.organisations.length).toBeGreaterThanOrEqual(2);
      expect(result.paginationTotal).toBeGreaterThanOrEqual(2);
    });

    it("should throw error if non-admin user is not authenticated", async () => {
      mockUserContext();
      await expect(service.findMany({})).rejects.toThrow(BadRequestException);
    });

    it("should filter organisations by user's orgs and projects for non-admin", async () => {
      const user = await UserFactory.create();
      const org1 = await OrganisationFactory.create();
      const org2 = await OrganisationFactory.create();
      await user.update({ organisationId: org1.id });
      const project = await ProjectFactory.create({ organisationId: org2.id });
      await user.$add("projects", project);

      mockUserContext({ userId: user.id });
      const result = await service.findMany({});

      expect(result.organisations.length).toBeGreaterThanOrEqual(1);
    });

    it("should filter by funding programme UUID", async () => {
      const programmeUuid = faker.string.uuid();
      mockUserContext({ permissions: ["framework-test"] });
      await service.findMany({ fundingProgrammeUuid: programmeUuid });
    });

    it("should filter by search query", async () => {
      await OrganisationFactory.create({ name: "Test Organisation" });
      mockUserContext({ permissions: ["framework-test"] });
      const result = await service.findMany({ search: "Test" });
      expect(result.organisations.length).toBeGreaterThanOrEqual(1);
    });

    it("should filter by status", async () => {
      await OrganisationFactory.create({ status: "pending-approval" });
      mockUserContext({ permissions: ["framework-test"] });
      const result = await service.findMany({ status: "pending-approval" });
      expect(result.organisations.length).toBeGreaterThanOrEqual(1);
    });

    it("should filter by type", async () => {
      await OrganisationFactory.create({ type: "non-profit-organization" });
      mockUserContext({ permissions: ["framework-test"] });
      const result = await service.findMany({ type: "non-profit-organization" });
      expect(result.organisations.length).toBeGreaterThanOrEqual(1);
    });

    it("should filter by hqCountry", async () => {
      const country = faker.location.countryCode("alpha-3");
      await OrganisationFactory.create({ hqCountry: country });
      mockUserContext({ permissions: ["framework-test"] });
      const result = await service.findMany({ hqCountry: country });
      expect(result.organisations.length).toBeGreaterThanOrEqual(1);
    });

    it("should return public organisations when view=public", async () => {
      await OrganisationFactory.create({
        status: "approved",
        private: false,
        isTest: false,
        name: "Public Org"
      });
      mockUserContext({ userId: 999 });
      const result = await service.findMany({ view: "public" });
      expect(result.organisations.length).toBeGreaterThanOrEqual(1);
      expect(result.organisations.every(o => o.status === "approved" && !o.private && !o.isTest)).toBe(true);
    });

    it("should sort by valid field", async () => {
      mockUserContext({ permissions: ["framework-test"] });
      await service.findMany({ sort: { field: "name", direction: "ASC" } });
    });

    it("should sort by mapped field", async () => {
      mockUserContext({ permissions: ["framework-test"] });
      await service.findMany({ sort: { field: "created_at", direction: "ASC" } });
    });

    it("should handle descending sort", async () => {
      mockUserContext({ permissions: ["framework-test"] });
      await service.findMany({ sort: { field: "-name" } });
    });

    it("should throw error for invalid sort field", async () => {
      mockUserContext({ permissions: ["framework-test"] });
      await expect(service.findMany({ sort: { field: "invalidField" } })).rejects.toThrow(BadRequestException);
    });

    it("should allow sorting by id field", async () => {
      mockUserContext({ permissions: ["framework-test"] });
      await service.findMany({ sort: { field: "id" } });
    });
  });

  describe("findOne", () => {
    it("should return organisation by UUID", async () => {
      const org = await OrganisationFactory.create();
      const result = await service.findOne(org.uuid);

      expect(result.uuid).toBe(org.uuid);
      expect(result.id).toBe(org.id);
    });

    it("should throw NotFoundException if organisation does not exist", async () => {
      const nonExistentUuid = faker.string.uuid();
      await expect(service.findOne(nonExistentUuid)).rejects.toThrow(NotFoundException);
    });
  });

  describe("update", () => {
    it("should update organisation attributes", async () => {
      const org = await OrganisationFactory.create({ isTest: false });
      const updated = await service.update(org, { status: "pending-approval", isTest: true });

      expect(updated.status).toBe("pending-approval");
      expect(updated.isTest).toBe(true);
    });

    it("should ignore undefined values", async () => {
      const org = await OrganisationFactory.create({ status: "draft", isTest: true });
      const updated = await service.update(org, { status: "pending-approval", isTest: undefined });

      expect(updated.status).toBe("pending-approval");
      expect(updated.isTest).toBe(true);
    });
  });

  describe("delete", () => {
    it("should delete organisation", async () => {
      const org = await OrganisationFactory.create();
      const orgId = org.id;

      await service.delete(org);

      const deleted = await Organisation.findByPk(orgId);
      expect(deleted).toBeNull();
    });
  });

  describe("processSideloads", () => {
    it("should return early if no sideloads provided", async () => {
      const org = await OrganisationFactory.create();
      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = {};

      await service.processSideloads(document, org, query);

      expect(document.included).toHaveLength(0);
    });

    it("should process financialCollection sideload", async () => {
      const org = await OrganisationFactory.create();
      const indicator = await FinancialIndicatorFactory.org(org).create();
      await MediaFactory.financialIndicator(indicator).create({
        collectionName: "documentation"
      });

      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = { sideloads: ["financialCollection"] };

      mediaService.getUrl.mockImplementation((m: Media, variant?: string) => {
        const suffix = variant != null && variant !== "" ? `-${variant}` : "";
        return `https://example.com/media/${m.id}${suffix}`;
      });

      await service.processSideloads(document, org, query);

      expect(document.included.length).toBeGreaterThan(0);
      const indicatorResource = document.included.find(r => r.id === indicator.uuid);
      expect(indicatorResource).toBeDefined();
    });

    it("should process financialReport sideload", async () => {
      const org = await OrganisationFactory.create();
      const report = await FinancialReportFactory.org(org).create();

      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = { sideloads: ["financialReport"] };

      await service.processSideloads(document, org, query);

      expect(document.included.length).toBeGreaterThan(0);
      const reportResource = document.included.find(r => r.id === report.uuid);
      expect(reportResource).toBeDefined();
    });

    it("should process media sideload", async () => {
      const org = await OrganisationFactory.create();
      const media = await MediaFactory.org(org).create({ collectionName: "cover" });

      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = { sideloads: ["media"] };

      mediaService.getUrl.mockImplementation((m: Media, variant?: string) => {
        const suffix = variant != null && variant !== "" ? `-${variant}` : "";
        return `https://example.com/media/${m.id}${suffix}`;
      });

      await service.processSideloads(document, org, query);

      expect(document.included.length).toBeGreaterThan(0);
      const mediaResource = document.included.find(r => r.id === media.uuid);
      expect(mediaResource).toBeDefined();
    });

    it("should process fundingTypes sideload", async () => {
      const org = await OrganisationFactory.create();
      const fundingType = await FundingTypeFactory.org(org).create();

      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = { sideloads: ["fundingTypes"] };

      await service.processSideloads(document, org, query);

      expect(document.included.length).toBeGreaterThan(0);
      const fundingTypeResource = document.included.find(r => r.id === fundingType.uuid);
      expect(fundingTypeResource).toBeDefined();
    });

    it("should process leadership sideload", async () => {
      const org = await OrganisationFactory.create();
      const leadership = await LeadershipFactory.org(org).create({
        collection: "leadership-team"
      });

      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = { sideloads: ["leadership"] };

      await service.processSideloads(document, org, query);

      expect(document.included.length).toBeGreaterThan(0);
      const leadershipResource = document.included.find(r => r.id === leadership.uuid);
      expect(leadershipResource).toBeDefined();
    });

    it("should process ownershipStakes sideload", async () => {
      const org = await OrganisationFactory.create();
      const stake = await OwnershipStakeFactory.org(org).create();

      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = { sideloads: ["ownershipStakes"] };

      await service.processSideloads(document, org, query);

      expect(document.included.length).toBeGreaterThan(0);
      const stakeResource = document.included.find(r => r.id === stake.uuid);
      expect(stakeResource).toBeDefined();
    });

    it("should process treeSpeciesHistorical sideload", async () => {
      const org = await OrganisationFactory.create();
      const species = await TreeSpecies.create({
        speciesableType: Organisation.LARAVEL_TYPE,
        speciesableId: org.id,
        collection: "historical-tree-species",
        name: "Oak",
        hidden: false
      });

      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = { sideloads: ["treeSpeciesHistorical"] };

      await service.processSideloads(document, org, query);

      expect(document.included.length).toBeGreaterThan(0);
      const speciesResource = document.included.find(r => r.id === species.uuid);
      expect(speciesResource).toBeDefined();
    });

    it("should handle empty sideloads gracefully", async () => {
      const org = await OrganisationFactory.create();
      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = { sideloads: ["financialCollection", "media"] };

      await service.processSideloads(document, org, query);

      expect(document.included).toHaveLength(0);
    });

    it("should process multiple sideloads together", async () => {
      const org = await OrganisationFactory.create();
      const indicator = await FinancialIndicatorFactory.org(org).create();
      const report = await FinancialReportFactory.org(org).create();
      const media = await MediaFactory.org(org).create({ collectionName: "cover" });

      const document = buildJsonApi(OrganisationFullDto);
      const query: OrganisationShowQueryDto = {
        sideloads: ["financialCollection", "financialReport", "media"]
      };

      mediaService.getUrl.mockImplementation((m: Media, variant?: string) => {
        const suffix = variant != null && variant !== "" ? `-${variant}` : "";
        return `https://example.com/media/${m.id}${suffix}`;
      });

      await service.processSideloads(document, org, query);

      expect(document.included.length).toBeGreaterThan(0);
      expect(document.included.find(r => r.id === indicator.uuid)).toBeDefined();
      expect(document.included.find(r => r.id === report.uuid)).toBeDefined();
      expect(document.included.find(r => r.id === media.uuid)).toBeDefined();
    });
  });
});
