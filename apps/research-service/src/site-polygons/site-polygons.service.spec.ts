/* eslint-disable @typescript-eslint/no-non-null-assertion */
import crypto from "crypto";
import { getPrimaryUuids, SitePolygonsService } from "./site-polygons.service";
import { Test, TestingModule } from "@nestjs/testing";
import {
  IndicatorOutputFieldMonitoringFactory,
  IndicatorOutputHectaresFactory,
  IndicatorOutputMsuCarbonFactory,
  IndicatorOutputTreeCountFactory,
  IndicatorOutputTreeCoverFactory,
  IndicatorOutputTreeCoverLossFactory,
  LandscapeGeometryFactory,
  PolygonGeometryFactory,
  ProjectFactory,
  SiteFactory,
  SitePolygonFactory,
  SiteReportFactory,
  TreeSpeciesFactory,
  UserFactory
} from "@terramatch-microservices/database/factories";
import {
  Indicator,
  IndicatorOutputHectares,
  PolygonGeometry,
  PointGeometry,
  Project,
  Site,
  SitePolygon,
  TreeSpecies,
  AuditStatus,
  User
} from "@terramatch-microservices/database/entities";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { IndicatorSlug } from "@terramatch-microservices/database/constants";
import { IndicatorHectaresDto, IndicatorTreeCountDto, IndicatorTreeCoverLossDto } from "./dto/indicators.dto";
import { IndicatorDto, SitePolygonFullDto, SitePolygonLightDto } from "./dto/site-polygon.dto";
import { LandscapeSlug } from "@terramatch-microservices/database/types/landscapeGeometry";
import { PolygonGeometryCreationService } from "./polygon-geometry-creation.service";
import { InferCreationAttributes, Op } from "sequelize";
import { getQueueToken } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { DelayedJob } from "@terramatch-microservices/database/entities";
import { BoundingBoxService } from "../bounding-boxes/bounding-box.service";
import { GwcTileInvalidationService } from "@terramatch-microservices/common/gwc/gwc-tile-invalidation.service";
import { PolygonAttributeValuesService } from "./polygon-attribute-values.service";
import { serialize } from "@terramatch-microservices/common/util/testing";

describe("SitePolygonsService", () => {
  let service: SitePolygonsService;
  let polygonGeometryService: jest.Mocked<PolygonGeometryCreationService>;
  let validationQueue: jest.Mocked<Queue>;
  let boundingBoxService: { getPolygonsBoundingBox: jest.Mock };
  let gwcTileInvalidationService: { truncate: jest.Mock };
  let polygonAttributeValuesService: { getMapsByPolygonUuids: jest.Mock };

  beforeEach(async () => {
    const mockPolygonGeometryService = {
      bulkUpdateProjectCentroids: jest.fn().mockResolvedValue(undefined)
    };

    const mockValidationQueue = {
      add: jest.fn().mockResolvedValue(undefined)
    };

    boundingBoxService = {
      getPolygonsBoundingBox: jest.fn().mockResolvedValue({ bbox: [0, 0, 1, 1] })
    };
    gwcTileInvalidationService = {
      truncate: jest.fn().mockResolvedValue(undefined)
    };
    polygonAttributeValuesService = {
      getMapsByPolygonUuids: jest.fn().mockResolvedValue(new Map())
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SitePolygonsService,
        {
          provide: PolygonGeometryCreationService,
          useValue: mockPolygonGeometryService
        },
        {
          provide: getQueueToken("validation"),
          useValue: mockValidationQueue
        },
        {
          provide: BoundingBoxService,
          useValue: boundingBoxService
        },
        {
          provide: GwcTileInvalidationService,
          useValue: gwcTileInvalidationService
        },
        {
          provide: PolygonAttributeValuesService,
          useValue: polygonAttributeValuesService
        }
      ]
    }).compile();

    service = module.get<SitePolygonsService>(SitePolygonsService);
    polygonGeometryService = module.get(PolygonGeometryCreationService);
    validationQueue = module.get(getQueueToken("validation"));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it("should throw with invalid page parameters", async () => {
    await expect(service.buildQuery({ size: 3, number: 5, after: "asdf" })).rejects.toThrow(BadRequestException);
  });

  it("should respect a number page", async () => {
    const result = await service.buildQuery({ size: 3, number: 5 });
    expect((result as unknown as { findOptions: { offset: number } }).findOptions.offset).toBe(12);
  });

  it("should omit PolygonGeometry when includeGeometry is false", async () => {
    const result = await service.buildQuery({ size: 3, number: 1 }, { includeGeometry: false });
    const includes = (result as unknown as { findOptions: { include: Array<{ model?: { name?: string } }> } })
      .findOptions.include;

    expect(includes.some(include => include.model?.name === "PolygonGeometry")).toBe(false);
  });

  it("should include PolygonGeometry by default for full resources", async () => {
    const result = await service.buildQuery({ size: 3, number: 1 });
    const includes = (result as unknown as { findOptions: { include: Array<{ model?: { name?: string } }> } })
      .findOptions.include;

    expect(includes.some(include => include.model?.name === "PolygonGeometry")).toBe(true);
  });

  it("should succeed when there are 0 polygons in the filtered request", async () => {
    const associations = await service.loadAssociationDtos([], false);
    expect(associations).toEqual({});
  });

  it("should return all indicators", async () => {
    const sitePolygon = await SitePolygonFactory.create();
    await IndicatorOutputFieldMonitoringFactory.create({ sitePolygonId: sitePolygon.id });
    await IndicatorOutputHectaresFactory.create({ sitePolygonId: sitePolygon.id });
    await IndicatorOutputMsuCarbonFactory.create({ sitePolygonId: sitePolygon.id });
    await IndicatorOutputTreeCountFactory.create({ sitePolygonId: sitePolygon.id });
    await IndicatorOutputTreeCoverFactory.create({ sitePolygonId: sitePolygon.id });
    await IndicatorOutputTreeCoverLossFactory.create({ sitePolygonId: sitePolygon.id });

    const indicators = await sitePolygon.getIndicators();
    const associations = await service.loadAssociationDtos([sitePolygon], true);
    const indicatorDtos = associations[sitePolygon.id]?.indicators;
    expect(indicatorDtos?.length).toBe(indicators.length);

    const findDto = ({ yearOfAnalysis, indicatorSlug }: Indicator) =>
      indicatorDtos?.find(dto => dto.yearOfAnalysis === yearOfAnalysis && dto.indicatorSlug === indicatorSlug);
    for (const indicator of indicators) {
      const dto = findDto(indicator);
      expect(dto).not.toBeNull();
      expect(indicator).toMatchObject(dto!);
    }
  });

  it("should return all establishment tree species", async () => {
    const sitePolygon = await SitePolygonFactory.create();
    const site = (await sitePolygon.loadSite()) as Site;
    await TreeSpeciesFactory.siteTreePlanted(site).createMany(3);

    const treeSpecies = await site.loadTreesPlanted();
    const associations = await service.loadAssociationDtos([sitePolygon], false);
    const treeSpeciesDtos = associations[sitePolygon.id]?.establishmentTreeSpecies;
    expect(treeSpeciesDtos?.length).toBe(treeSpecies.length);

    const findDto = ({ name }: TreeSpecies) => treeSpeciesDtos?.find(dto => dto.name === name);
    for (const tree of treeSpecies) {
      const dto = findDto(tree);
      expect(dto).not.toBeNull();
      expect(tree).toMatchObject(dto!);
    }
  });

  it("should return all reporting periods", async () => {
    const sitePolygon = await SitePolygonFactory.create();
    const site = (await sitePolygon.loadSite()) as Site;
    await SiteReportFactory.createMany(2, { siteId: site.id });
    const siteReports = await site.loadReports();
    await TreeSpeciesFactory.siteReportTreePlanted(siteReports[0]).createMany(3);
    await TreeSpeciesFactory.siteReportTreePlanted(siteReports[1]).createMany(5);

    await siteReports[0].loadTreesPlanted();
    await siteReports[1].loadTreesPlanted();
    const associations = await service.loadAssociationDtos([sitePolygon], false);
    const reportingPeriodsDtos = associations[sitePolygon.id]?.reportingPeriods;
    expect(reportingPeriodsDtos?.length).toBe(siteReports.length);
    expect({
      dueAt: siteReports[0].dueAt,
      submittedAt: siteReports[0].submittedAt,
      treeSpecies: siteReports[0].treesPlanted!.map(({ name, amount }) => ({ name: name ?? "", amount: amount ?? 0 }))
    }).toEqual(reportingPeriodsDtos![0]);
    expect({
      dueAt: siteReports[1].dueAt,
      submittedAt: siteReports[1].submittedAt,
      treeSpecies: siteReports[1].treesPlanted!.map(({ name, amount }) => ({ name: name ?? "", amount: amount ?? 0 }))
    }).toEqual(reportingPeriodsDtos![1]);
  });

  it("should skip site polygons when site is not found", async () => {
    const site = await SiteFactory.create();
    await site.destroy();
    const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid });
    const associations = await service.loadAssociationDtos([sitePolygon], false);
    expect(associations[sitePolygon.id]?.establishmentTreeSpecies).toBeUndefined();
    expect(associations[sitePolygon.id]?.reportingPeriods).toBeUndefined();
  });

  it("should filter tree cover loss data by plant start year range", async () => {
    const plantStart = new Date("2020-06-15");
    const sitePolygon = await SitePolygonFactory.create({ plantStart });
    await IndicatorOutputTreeCoverLossFactory.create({
      sitePolygonId: sitePolygon.id,
      indicatorSlug: "treeCoverLoss",
      value: { "2008": 0.1, "2015": 0.3, "2020": 0.5, "2025": 0.8 }
    });

    const associations = await service.loadAssociationDtos([sitePolygon], true);
    const indicators = associations[sitePolygon.id]?.indicators;
    const treeCoverLoss = indicators?.find(i => i.indicatorSlug === "treeCoverLoss") as IndicatorTreeCoverLossDto;

    expect(treeCoverLoss?.value).toEqual({ "2015": 0.3, "2020": 0.5 });
  });

  it("should filter tree cover loss fires data by plant start year range", async () => {
    const plantStart = new Date("2021-06-15");
    const sitePolygon = await SitePolygonFactory.create({ plantStart });
    await IndicatorOutputTreeCoverLossFactory.create({
      sitePolygonId: sitePolygon.id,
      indicatorSlug: "treeCoverLossFires",
      value: { "2010": 0.1, "2011": 0.2, "2021": 0.5, "2022": 0.8 }
    });

    const associations = await service.loadAssociationDtos([sitePolygon], true);
    const indicators = associations[sitePolygon.id]?.indicators;
    const treeCoverLossFires = indicators?.find(
      i => i.indicatorSlug === "treeCoverLossFires"
    ) as IndicatorTreeCoverLossDto;

    expect(treeCoverLossFires?.value).toEqual({ "2011": 0.2, "2021": 0.5 });
  });

  it("should group tree species by site and report correctly", async () => {
    const sitePolygon = await SitePolygonFactory.create();
    const site = (await sitePolygon.loadSite()) as Site;
    const siteReport = await SiteReportFactory.create({ siteId: site.id });
    await TreeSpeciesFactory.siteTreePlanted(site).createMany(2);
    await TreeSpeciesFactory.siteReportTreePlanted(siteReport).createMany(3);
    const associations = await service.loadAssociationDtos([sitePolygon], false);
    const siteTrees = associations[sitePolygon.id]?.establishmentTreeSpecies;
    expect(siteTrees?.length).toBe(2);
    const reportingPeriods = associations[sitePolygon.id]?.reportingPeriods;
    expect(reportingPeriods?.length).toBe(1);
    expect(reportingPeriods![0].treeSpecies?.length).toBe(3);
  });

  it("should return all polygons when there are fewer than the page size", async () => {
    await SitePolygon.truncate();
    await PolygonGeometry.truncate();
    await SitePolygonFactory.createMany(15);
    const query = await service.buildQuery({ size: 20 });
    const result = await query.execute();
    expect(result.length).toBe(15);
  });

  it("should return page size when there are more than the page size", async () => {
    await SitePolygon.truncate();
    await PolygonGeometry.truncate();
    await SitePolygonFactory.createMany(15);
    const query = await service.buildQuery({ size: 10 });
    const result = await query.execute();
    expect(result.length).toBe(10);
  });

  it("Should return only the entries after the given entry when pageAfter is provided", async () => {
    await SitePolygon.truncate();
    await PolygonGeometry.truncate();
    await SitePolygonFactory.createMany(15);
    const first = await SitePolygon.findOne();
    const query = await service.buildQuery({ size: 20, after: first!.uuid });
    const result = await query.execute();
    expect(result.length).toBe(14);
  });

  it("Should throw when pageAfter polygon not found", async () => {
    await expect(service.buildQuery({ size: 20, after: "asdfasdf" })).rejects.toThrow(BadRequestException);
  });

  it("Should filter out test projects", async () => {
    await SitePolygon.truncate();
    const project1 = await ProjectFactory.create({ isTest: true });
    const site1 = await SiteFactory.create({ projectId: project1.id });
    const project2 = await ProjectFactory.create();
    const site2 = await SiteFactory.create({ projectId: project2.id });
    const poly1 = await SitePolygonFactory.create({ siteUuid: site1.uuid });
    const poly2 = await SitePolygonFactory.create({ siteUuid: site2.uuid });

    let query = await service.buildQuery({ size: 20 });
    await query.excludeTestProjects();
    let result = await query.execute();
    expect(result.length).toBe(1);
    expect(result[0].id).toBe(poly2.id);

    query = await service.buildQuery({ size: 20 });
    result = await query.execute();
    expect(result.length).toBe(2);
    expect(result.map(({ id }) => id).sort()).toEqual([poly1.id, poly2.id].sort());
  });
  it("Should only include polygons belonging to the given siteId", async () => {
    await SitePolygon.truncate();

    const site1 = await SiteFactory.create();
    const site2 = await SiteFactory.create();

    const poly1 = await SitePolygonFactory.create({ siteUuid: site1.uuid });
    const poly2 = await SitePolygonFactory.create({ siteUuid: site2.uuid });

    const queryWithSite1 = {
      page: { size: 20 },
      siteId: [site1.uuid]
    };

    const queryWithSite2 = {
      page: { size: 20 },
      siteId: [site2.uuid]
    };

    const queryBuilder1 = await service.buildQuery({ size: queryWithSite1.page.size });
    await queryBuilder1.filterSiteUuids(queryWithSite1.siteId);
    const result1 = await queryBuilder1.execute();

    expect(result1.length).toBe(1);
    expect(result1[0].id).toBe(poly1.id);

    const queryBuilder2 = await service.buildQuery({ size: queryWithSite2.page.size });
    await queryBuilder2.filterSiteUuids(queryWithSite2.siteId);
    const result2 = await queryBuilder2.execute();

    expect(result2.length).toBe(1);
    expect(result2[0].id).toBe(poly2.id);
  });

  it("Should only include given projects", async () => {
    await SitePolygon.truncate();
    const project = await ProjectFactory.create();
    const site = await SiteFactory.create({ projectId: project.id });
    const poly1 = await SitePolygonFactory.create({ siteUuid: site.uuid });
    const poly2 = await SitePolygonFactory.create();

    let query = await service.buildQuery({ size: 20 });
    await query.filterProjectUuids([project.uuid]);
    let result = await query.execute();
    expect(result.length).toBe(1);
    expect(result[0].id).toBe(poly1.id);

    query = await service.buildQuery({ size: 20 });
    result = await query.execute();
    expect(result.length).toBe(2);
    expect(result.map(({ id }) => id).sort()).toEqual([poly1.id, poly2.id].sort());
  });

  it("should only include projects in the cohort given", async () => {
    await SitePolygon.truncate();
    await Project.truncate();
    const tf = await ProjectFactory.create({ cohort: "terrafund" });
    const ppc = await ProjectFactory.create({ cohort: "ppc" });
    const tfSite = await SiteFactory.create({ projectId: tf.id });
    const ppcSite = await SiteFactory.create({ projectId: ppc.id });
    const tfPoly = await SitePolygonFactory.create({ siteUuid: tfSite.uuid });
    const ppcPoly = await SitePolygonFactory.create({ siteUuid: ppcSite.uuid });

    let query = await (await service.buildQuery({ size: 20 })).filterProjectAttributes(["terrafund"]);
    let result = await query.execute();
    expect(result.length).toBe(1);
    expect(result[0].id).toBe(tfPoly.id);

    query = await (await service.buildQuery({ size: 20 })).filterProjectAttributes(["ppc"]);
    result = await query.execute();
    expect(result.length).toBe(1);
    expect(result[0].id).toBe(ppcPoly.id);
  });

  it("should only include projects in the landscape given", async () => {
    const landscapes = await LandscapeGeometryFactory.createMany(2);
    const inLandscape1 = await ProjectFactory.createMany(2, { landscape: landscapes[0].landscape });
    const inLandscape2 = await ProjectFactory.createMany(2, { landscape: landscapes[1].landscape });
    const noLandscape = await ProjectFactory.createMany(2, { landscape: null });

    const landscape1Sites = await Promise.all(inLandscape1.map(({ id }) => SiteFactory.create({ projectId: id })));
    const landscape2Sites = await Promise.all(inLandscape2.map(({ id }) => SiteFactory.create({ projectId: id })));
    const noLandscapeSites = await Promise.all(noLandscape.map(({ id }) => SiteFactory.create({ projectId: id })));

    const landscape1Polys = await Promise.all(
      landscape1Sites.map(({ uuid }) => SitePolygonFactory.create({ siteUuid: uuid }))
    );
    const landscape2Polys = await Promise.all(
      landscape2Sites.map(({ uuid }) => SitePolygonFactory.create({ siteUuid: uuid }))
    );
    await Promise.all(noLandscapeSites.map(({ uuid }) => SitePolygonFactory.create({ siteUuid: uuid })));

    let query = await (
      await service.buildQuery({ size: 20 })
    ).filterProjectAttributes(undefined, landscapes[0].slug as LandscapeSlug);
    let result = await query.execute();
    expect(result.length).toBe(2);
    expect(result.map(({ id }) => id).sort()).toEqual(landscape1Polys.map(({ id }) => id).sort());

    query = await (
      await service.buildQuery({ size: 20 })
    ).filterProjectAttributes(undefined, landscapes[1].slug as LandscapeSlug);
    result = await query.execute();
    expect(result.length).toBe(2);
    expect(result.map(({ id }) => id).sort()).toEqual(landscape2Polys.map(({ id }) => id).sort());
  });

  it("should filter based on landscape and cohort", async () => {
    const landscapes = await LandscapeGeometryFactory.createMany(2);
    const inLandscape1 = await Promise.all([
      ProjectFactory.create({ landscape: landscapes[0].landscape, cohort: "ppc" }),
      ProjectFactory.create({ landscape: landscapes[0].landscape, cohort: "terrafund" })
    ]);
    const inLandscape2 = await Promise.all([
      ProjectFactory.create({ landscape: landscapes[1].landscape, cohort: "ppc" }),
      ProjectFactory.create({ landscape: landscapes[1].landscape, cohort: "terrafund" })
    ]);

    const landscape1Sites = await Promise.all(inLandscape1.map(({ id }) => SiteFactory.create({ projectId: id })));
    const landscape2Sites = await Promise.all(inLandscape2.map(({ id }) => SiteFactory.create({ projectId: id })));

    const landscape1Polys = await Promise.all(
      landscape1Sites.map(({ uuid }) => SitePolygonFactory.create({ siteUuid: uuid }))
    );
    const landscape2Polys = await Promise.all(
      landscape2Sites.map(({ uuid }) => SitePolygonFactory.create({ siteUuid: uuid }))
    );

    const cases = [
      { polyId: landscape1Polys[0].id, cohort: ["ppc"], landscape: landscapes[0].slug as LandscapeSlug },
      { polyId: landscape1Polys[1].id, cohort: ["terrafund"], landscape: landscapes[0].slug as LandscapeSlug },
      { polyId: landscape2Polys[0].id, cohort: ["ppc"], landscape: landscapes[1].slug as LandscapeSlug },
      { polyId: landscape2Polys[1].id, cohort: ["terrafund"], landscape: landscapes[1].slug as LandscapeSlug }
    ];
    for (const { polyId, cohort, landscape } of cases) {
      const query = await (await service.buildQuery({ size: 20 })).filterProjectAttributes(cohort, landscape);
      const result = await query.execute();
      expect(result.length).toBe(1);
      expect(result[0].id).toBe(polyId);
    }
  });

  it("should only include polys with the given statuses", async () => {
    await SitePolygon.truncate();
    const draftPoly = await SitePolygonFactory.create({ status: "draft" });
    const submittedPoly = await SitePolygonFactory.create({ status: "pending-approval" });
    const approvedPoly = await SitePolygonFactory.create({ status: "approved" });

    let query = (await service.buildQuery({ size: 20 })).hasStatuses(["draft"]);
    let result = await query.execute();
    expect(result.length).toBe(1);
    expect(result[0].id).toBe(draftPoly.id);

    query = (await service.buildQuery({ size: 20 })).hasStatuses(["draft", "approved"]);
    result = await query.execute();
    expect(result.length).toBe(2);
    expect(result.map(({ id }) => id).sort()).toEqual([draftPoly.id, approvedPoly.id].sort());

    query = await service.buildQuery({ size: 20 });
    result = await query.execute();
    expect(result.length).toBe(3);
    expect(result.map(({ id }) => id).sort()).toEqual([draftPoly.id, submittedPoly.id, approvedPoly.id].sort());
  });

  it("should only return polys missing the given indicators", async () => {
    await SitePolygon.truncate();
    await PolygonGeometry.truncate();
    const poly1 = await SitePolygonFactory.create();
    await IndicatorOutputFieldMonitoringFactory.create({ sitePolygonId: poly1.id });
    await IndicatorOutputHectaresFactory.create({ sitePolygonId: poly1.id, indicatorSlug: "restorationByLandUse" });
    const poly2 = await SitePolygonFactory.create();
    await IndicatorOutputMsuCarbonFactory.create({ sitePolygonId: poly2.id });
    await IndicatorOutputHectaresFactory.create({ sitePolygonId: poly2.id, indicatorSlug: "restorationByLandUse" });
    const poly3 = await SitePolygonFactory.create();
    await IndicatorOutputHectaresFactory.create({ sitePolygonId: poly3.id, indicatorSlug: "restorationByStrategy" });

    let query = (await service.buildQuery({ size: 20 })).isMissingIndicators(["fieldMonitoring"]);
    let result = await query.execute();
    expect(result.map(({ id }) => id)).toEqual(expect.arrayContaining([poly2.id, poly3.id]));

    query = (await service.buildQuery({ size: 20 })).isMissingIndicators(["restorationByLandUse"]);
    result = await query.execute();
    expect(result.map(({ id }) => id)).toContain(poly3.id);

    query = (await service.buildQuery({ size: 20 })).isMissingIndicators(["restorationByStrategy", "msuCarbon"]);
    result = await query.execute();
    expect(result.map(({ id }) => id)).toContain(poly1.id);

    query = (await service.buildQuery({ size: 20 })).isMissingIndicators(["restorationByEcoRegion"]);
    result = await query.execute();
    expect(result.map(({ id }) => id)).toEqual(expect.arrayContaining([poly1.id, poly2.id, poly3.id]));

    query = await service.buildQuery({ size: 20 });
    result = await query.execute();
    expect(result.map(({ id }) => id)).toEqual(expect.arrayContaining([poly1.id, poly2.id, poly3.id]));
  });

  it("should only return polys with all specified indicators present", async () => {
    await SitePolygon.truncate();
    await PolygonGeometry.truncate();
    const poly1 = await SitePolygonFactory.create();
    await IndicatorOutputFieldMonitoringFactory.create({ sitePolygonId: poly1.id });
    await IndicatorOutputHectaresFactory.create({ sitePolygonId: poly1.id, indicatorSlug: "restorationByStrategy" });

    const poly2 = await SitePolygonFactory.create();
    await IndicatorOutputMsuCarbonFactory.create({ sitePolygonId: poly2.id });
    await IndicatorOutputHectaresFactory.create({ sitePolygonId: poly2.id, indicatorSlug: "restorationByLandUse" });

    const poly3 = await SitePolygonFactory.create();
    await IndicatorOutputHectaresFactory.create({ sitePolygonId: poly3.id, indicatorSlug: "treeCover" });

    let query = (await service.buildQuery({ size: 20 })).hasPresentIndicators(["restorationByStrategy"]);
    let result = await query.execute();

    expect(result.length).toBe(1);
    expect(result[0].id).toBe(poly1.id);

    query = (await service.buildQuery({ size: 20 })).hasPresentIndicators(["msuCarbon", "restorationByLandUse"]);
    result = await query.execute();
    expect(result.length).toBe(1);
    expect(result[0].id).toBe(poly2.id);

    query = (await service.buildQuery({ size: 20 })).hasPresentIndicators(["restorationByEcoRegion"]);
    result = await query.execute();
    expect(result.length).toBe(0);

    query = await service.buildQuery({ size: 20 });
    result = await query.execute();
    expect(result.map(({ id }) => id)).toEqual(expect.arrayContaining([poly1.id, poly2.id, poly3.id]));
  });

  it("throws when an indicator slug is invalid", async () => {
    const query = await service.buildQuery({ size: 20 });
    expect(() => query.isMissingIndicators(["foo" as IndicatorSlug])).toThrow(BadRequestException);
    expect(() => query.hasPresentIndicators(["foo" as IndicatorSlug])).toThrow(BadRequestException);
  });

  it("Can apply multiple filter types at once", async () => {
    await SitePolygon.truncate();
    const project1 = await ProjectFactory.create({ isTest: true });
    const site1 = await SiteFactory.create({ projectId: project1.id });
    const project2 = await ProjectFactory.create();
    const site2 = await SiteFactory.create({ projectId: project2.id });
    const draftPoly1 = await SitePolygonFactory.create({ siteUuid: site1.uuid, status: "draft" });
    await IndicatorOutputHectaresFactory.create({
      sitePolygonId: draftPoly1.id,
      indicatorSlug: "restorationByStrategy"
    });
    const draftPoly2 = await SitePolygonFactory.create({ siteUuid: site2.uuid, status: "draft" });
    await SitePolygonFactory.create({ siteUuid: site1.uuid, status: "approved" });
    const approvedPoly2 = await SitePolygonFactory.create({ siteUuid: site2.uuid, status: "approved" });
    await IndicatorOutputHectaresFactory.create({
      sitePolygonId: approvedPoly2.id,
      indicatorSlug: "restorationByStrategy"
    });

    const query = (await service.buildQuery({ size: 20 }))
      .isMissingIndicators(["restorationByStrategy"])
      .hasStatuses(["draft", "approved"]);
    await query.filterProjectUuids([project2.uuid]);
    const result = await query.execute();
    expect(result.length).toBe(1);
    expect(result[0].id).toBe(draftPoly2.id);
  });

  it("should commit a transaction", async () => {
    const commit = jest.fn();
    // @ts-expect-error incomplete mock.
    jest.spyOn(SitePolygon.sequelize, "transaction").mockResolvedValue({ commit });

    const result = await service.transaction(async () => "result");
    expect(result).toBe("result");
    expect(commit).toHaveBeenCalled();
  });

  it("should roll back a transaction", async () => {
    const rollback = jest.fn();
    // @ts-expect-error incomplete mock
    jest.spyOn(SitePolygon.sequelize, "transaction").mockResolvedValue({ rollback });

    await expect(
      service.transaction(async () => {
        throw new Error("Test Exception");
      })
    ).rejects.toThrow("Test Exception");
    expect(rollback).toHaveBeenCalled();
  });

  it("should throw if the site polygon is not found", async () => {
    await expect(service.updateIndicator("asdfasdf", {} as IndicatorDto)).rejects.toThrow(NotFoundException);
  });

  it("should throw if the indicator slug is invalid", async () => {
    const { uuid } = await SitePolygonFactory.create();
    // @ts-expect-error incomplete DTO object
    await expect(service.updateIndicator(uuid, { indicatorSlug: "foobar" as IndicatorSlug })).rejects.toThrow(
      BadRequestException
    );
  });

  it("should create a new indicator row if none exists", async () => {
    const sitePolygon = await SitePolygonFactory.create();
    const dto = {
      indicatorSlug: "treeCoverLoss",
      yearOfAnalysis: 2025,
      value: {
        "2023": 0.45,
        "2024": 0.6,
        "2025": 0.8
      }
    } as IndicatorTreeCoverLossDto;
    await service.updateIndicator(sitePolygon.uuid, dto);
    const treeCoverLoss = await sitePolygon.$get("indicatorsTreeCoverLoss");
    expect(treeCoverLoss.length).toBe(1);
    expect(treeCoverLoss[0]).toMatchObject(dto);
  });

  it("should create a new indicator row if the yearOfAnalysis does not match", async () => {
    const sitePolygon = await SitePolygonFactory.create();
    const dto = {
      indicatorSlug: "restorationByLandUse",
      yearOfAnalysis: 2025,
      value: {
        "Northern Acacia-Commiphora bushlands and thickets": 0.114
      }
    } as IndicatorHectaresDto;
    await IndicatorOutputHectaresFactory.create({
      ...dto,
      yearOfAnalysis: 2024,
      sitePolygonId: sitePolygon.id
    });
    await service.updateIndicator(sitePolygon.uuid, dto);
    const hectares = await sitePolygon.$get("indicatorsHectares");
    expect(hectares.length).toBe(2);
    expect(hectares[0]).toMatchObject({ ...dto, yearOfAnalysis: 2024 });
    expect(hectares[1]).toMatchObject(dto);
  });

  it("should update an indicator if it already exists", async () => {
    const sitePolygon = await SitePolygonFactory.create();
    const dto = {
      indicatorSlug: "treeCount",
      yearOfAnalysis: 2024,
      surveyType: "string",
      surveyId: 1000,
      treeCount: 5432,
      uncertaintyType: "types TBD",
      imagerySource: "maxar",
      imageryId: "https://foo.bar/image",
      projectPhase: "establishment",
      confidence: 70
    } as IndicatorTreeCountDto;
    await IndicatorOutputTreeCountFactory.create({
      ...dto,
      sitePolygonId: sitePolygon.id,
      confidence: 20
    });
    await service.updateIndicator(sitePolygon.uuid, dto);
    const treeCount = await sitePolygon.$get("indicatorsTreeCount");
    expect(treeCount.length).toBe(1);
    expect(treeCount[0]).toMatchObject(dto);
  });

  it("should build LightDto correctly when lightResource is true", async () => {
    await SitePolygon.truncate();
    const project = await ProjectFactory.create();
    const site = await SiteFactory.create({ projectId: project.id });
    const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid, status: "draft" });
    await IndicatorOutputHectaresFactory.create({
      sitePolygonId: sitePolygon.id,
      indicatorSlug: "restorationByStrategy"
    });

    const associations = await service.loadAssociationDtos([sitePolygon], true);
    const lightDto = await service.buildLightDto(sitePolygon, associations[sitePolygon.id]);

    expect(lightDto).toBeInstanceOf(SitePolygonLightDto);
    expect(lightDto.name).toBe(sitePolygon.polyName);
  });

  it("should build FullDto correctly when lightResource is false", async () => {
    await SitePolygon.truncate();
    const project = await ProjectFactory.create();
    const site = await SiteFactory.create({ projectId: project.id });
    const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid, status: "draft" });
    await IndicatorOutputHectaresFactory.create({
      sitePolygonId: sitePolygon.id,
      indicatorSlug: "restorationByStrategy"
    });

    const associations = await service.loadAssociationDtos([sitePolygon], false);
    const fullDto = await service.buildFullDto(sitePolygon, associations[sitePolygon.id]);

    expect(fullDto).toBeInstanceOf(SitePolygonFullDto);
    expect(fullDto.name).toBe(sitePolygon.polyName);
  });

  it("should give light and full DTOs the site and project of polygons loaded without their site", async () => {
    const project = await ProjectFactory.create();
    const site = await SiteFactory.create({ projectId: project.id });
    const created = await SitePolygonFactory.create({ siteUuid: site.uuid });
    const sitePolygon = (await SitePolygon.findByPk(created.id)) as SitePolygon;
    expect(sitePolygon.site).toBeUndefined();

    const lightAssociations = await service.loadAssociationDtos([sitePolygon], true);
    const lightDto = await service.buildLightDto(sitePolygon, lightAssociations[sitePolygon.id]);
    const fullAssociations = await service.loadAssociationDtos([sitePolygon], false);
    const fullDto = await service.buildFullDto(sitePolygon, fullAssociations[sitePolygon.id]);

    for (const dto of [lightDto, fullDto]) {
      expect(dto.siteName).toBe(site.name);
      expect(dto.projectName).toBe(project.name);
      expect(dto.projectId).toBe(project.uuid);
      expect(dto.ppcExternalId).toBe(site.ppcExternalId);
    }
  });

  it("should build a light DTO document whose data is an array, even for one polygon", async () => {
    const project = await ProjectFactory.create();
    const site = await SiteFactory.create({ projectId: project.id });
    const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid });

    const { data } = serialize(await service.buildLightDocument([sitePolygon]));

    expect(data).toEqual([
      expect.objectContaining({
        type: "sitePolygons",
        id: sitePolygon.uuid,
        attributes: expect.objectContaining({ siteName: site.name, projectName: project.name })
      })
    ]);
  });

  it("should load the sites of many polygons in one query and reuse sites that are already loaded", async () => {
    const project = await ProjectFactory.create();
    const [siteA, siteB, joinedSite] = await SiteFactory.createMany(3, { projectId: project.id });
    const polygons = await Promise.all([
      SitePolygonFactory.create({ siteUuid: siteA.uuid }),
      SitePolygonFactory.create({ siteUuid: siteA.uuid }),
      SitePolygonFactory.create({ siteUuid: siteB.uuid })
    ]);
    const joinedPolygon = (await SitePolygon.findOne({
      where: { id: (await SitePolygonFactory.create({ siteUuid: joinedSite.uuid })).id },
      include: [{ association: "site", include: [{ association: "project" }] }]
    })) as SitePolygon;
    const siteFindAll = jest.spyOn(Site, "findAll");

    const associations = await service.loadAssociationDtos([...polygons, joinedPolygon], true);

    expect(siteFindAll).toHaveBeenCalledTimes(1);
    expect(siteFindAll.mock.calls[0][0]?.where).toEqual({ uuid: { [Op.in]: [siteA.uuid, siteB.uuid] } });
    expect(associations[polygons[0].id].site?.name).toBe(siteA.name);
    expect(associations[polygons[2].id].site?.name).toBe(siteB.name);
    expect(associations[joinedPolygon.id].site?.name).toBe(joinedSite.name);
  });

  it("should add search filters for site name and polygon name when search is provided in query parameters", async () => {
    await SitePolygon.truncate();
    await PolygonGeometry.truncate();

    const project = await ProjectFactory.create();
    const site1 = await SiteFactory.create({
      projectId: project.id,
      name: "Alpha Site"
    });
    const site2 = await SiteFactory.create({
      projectId: project.id,
      name: "Beta Location"
    });
    const site3 = await SiteFactory.create({
      projectId: project.id,
      name: "Gamma Zone"
    });

    await SitePolygonFactory.create({
      siteUuid: site1.uuid,
      polyName: "First Polygon"
    });
    await SitePolygonFactory.create({
      siteUuid: site2.uuid,
      polyName: "Alphabetical Order"
    });
    await SitePolygonFactory.create({
      siteUuid: site3.uuid,
      polyName: "Zone Polygon"
    });

    let query = await service.buildQuery({ size: 10 });
    await query.addSearch("Alpha");
    let results = await query.execute();
    expect(results.length).toBe(2);
    expect(results[0].siteUuid).toBe(site1.uuid);

    query = await service.buildQuery({ size: 10 });
    await query.addSearch("Zone");
    results = await query.execute();
    expect(results.length).toBe(1);
    expect(results[0].siteUuid).toBe(site3.uuid);
    expect(results[0].polyName).toBe("Zone Polygon");

    query = await service.buildQuery({ size: 10 });
    await query.addSearch("Alpha", ["polyName"]);
    results = await query.execute();
    expect(results.length).toBe(1);
    expect(results[0].siteUuid).toBe(site2.uuid);
    expect(results[0].polyName).toBe("Alphabetical Order");
  });

  it("should search polygon uuid when search field includes polygonUuid", async () => {
    await SitePolygon.truncate();
    await PolygonGeometry.truncate();

    const project = await ProjectFactory.create();
    const site = await SiteFactory.create({
      projectId: project.id,
      name: "Any Site"
    });

    const firstPolygon = await SitePolygonFactory.create({
      siteUuid: site.uuid,
      polyName: "First Polygon"
    });
    const firstPolygonSearchToken = firstPolygon.polygonUuid?.slice(0, 8) ?? "";
    await SitePolygonFactory.create({
      siteUuid: site.uuid,
      polyName: "Second Polygon"
    });

    const query = await service.buildQuery({ size: 10 });
    await query.addSearch(firstPolygonSearchToken, ["polygonUuid"]);
    const results = await query.execute();

    expect(results.length).toBe(1);
    expect(results[0].uuid).toBe(firstPolygon.uuid);
  });

  it("should map establishment tree species and reporting periods correctly", async () => {
    const sitePolygon = await SitePolygonFactory.create();
    const site = (await sitePolygon.loadSite()) as Site;
    const siteReport = await SiteReportFactory.create({ siteId: site.id });
    await TreeSpeciesFactory.siteTreePlanted(site).createMany(2, { name: "Oak", amount: 100 });

    await TreeSpeciesFactory.siteReportTreePlanted(siteReport).createMany(1, { name: "Pine", amount: 50 });

    const associations = await service.loadAssociationDtos([sitePolygon], false);

    expect(associations[sitePolygon.id]?.establishmentTreeSpecies).toHaveLength(2);
    expect(associations[sitePolygon.id]?.establishmentTreeSpecies?.[0]).toEqual({
      name: "Oak",
      amount: 100
    });

    expect(associations[sitePolygon.id]?.reportingPeriods).toHaveLength(1);
    expect(associations[sitePolygon.id]?.reportingPeriods?.[0]).toEqual({
      dueAt: siteReport.dueAt,
      submittedAt:
        siteReport.submittedAt !== null
          ? new Date(siteReport.submittedAt.getTime() - (siteReport.submittedAt.getTime() % 1000))
          : null,
      treeSpecies: [{ name: "Pine", amount: 50 }]
    });
  });

  it("should debug site mapping for lines 94-102", async () => {
    const sitePolygon = await SitePolygonFactory.create();
    const site = (await sitePolygon.loadSite()) as Site;
    expect(sitePolygon.siteUuid).toBe(site.uuid);
    expect(site.id).toBeDefined();
    await TreeSpeciesFactory.siteTreePlanted(site).create();
    await SiteReportFactory.create({ siteId: site.id });

    const associations = await service.loadAssociationDtos([sitePolygon], false);

    expect(associations[sitePolygon.id]?.establishmentTreeSpecies).toBeDefined();
    expect(associations[sitePolygon.id]?.reportingPeriods).toBeDefined();
  });
  it("should execute getTreeSpecies with both site and report trees", async () => {
    await SitePolygon.truncate();
    const sitePolygon1 = await SitePolygonFactory.create();
    const site1 = (await sitePolygon1.loadSite()) as Site;

    const sitePolygon2 = await SitePolygonFactory.create();
    const site2 = (await sitePolygon2.loadSite()) as Site;

    const siteReport1 = await SiteReportFactory.create({ siteId: site1.id });
    const siteReport2 = await SiteReportFactory.create({ siteId: site2.id });

    await TreeSpeciesFactory.siteTreePlanted(site1).create({ name: "Site1Tree", amount: 100 });
    await TreeSpeciesFactory.siteTreePlanted(site2).create({ name: "Site2Tree", amount: 200 });

    await TreeSpeciesFactory.siteReportTreePlanted(siteReport1).create({ name: "Report1Tree", amount: 50 });
    await TreeSpeciesFactory.siteReportTreePlanted(siteReport2).create({ name: "Report2Tree", amount: 75 });

    const associations = await service.loadAssociationDtos([sitePolygon1, sitePolygon2], false);

    expect(associations[sitePolygon1.id]?.establishmentTreeSpecies).toHaveLength(1);
    expect(associations[sitePolygon1.id]?.establishmentTreeSpecies?.[0].name).toBe("Site1Tree");

    expect(associations[sitePolygon1.id]?.reportingPeriods).toHaveLength(1);
    expect(associations[sitePolygon1.id]?.reportingPeriods?.[0].treeSpecies).toHaveLength(1);
    expect(associations[sitePolygon1.id]?.reportingPeriods?.[0].treeSpecies?.[0].name).toBe("Report1Tree");

    expect(associations[sitePolygon2.id]?.establishmentTreeSpecies).toHaveLength(1);
    expect(associations[sitePolygon2.id]?.establishmentTreeSpecies?.[0].name).toBe("Site2Tree");

    expect(associations[sitePolygon2.id]?.reportingPeriods).toHaveLength(1);
    expect(associations[sitePolygon2.id]?.reportingPeriods?.[0].treeSpecies).toHaveLength(1);
    expect(associations[sitePolygon2.id]?.reportingPeriods?.[0].treeSpecies?.[0].name).toBe("Report2Tree");
  });

  it("should call buildFullDto with complete association data", async () => {
    const project = await ProjectFactory.create();
    const site = await SiteFactory.create({ projectId: project.id });
    const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid });

    await IndicatorOutputHectaresFactory.create({
      sitePolygonId: sitePolygon.id,
      indicatorSlug: "restorationByStrategy"
    });

    await TreeSpeciesFactory.siteTreePlanted(site).create({ name: "TestTree", amount: 150 });

    const siteReport = await SiteReportFactory.create({ siteId: site.id });
    await TreeSpeciesFactory.siteReportTreePlanted(siteReport).create({ name: "ReportTree", amount: 75 });

    const associations = await service.loadAssociationDtos([sitePolygon], false);

    const fullDto = await service.buildFullDto(sitePolygon, associations[sitePolygon.id]);

    expect(fullDto).toBeInstanceOf(SitePolygonFullDto);
    expect(fullDto.indicators).toBeDefined();
    expect(fullDto.establishmentTreeSpecies).toHaveLength(1);
    expect(fullDto.reportingPeriods).toHaveLength(1);
    expect(fullDto.establishmentTreeSpecies[0].name).toBe("TestTree");
    expect(fullDto.reportingPeriods[0].treeSpecies[0].name).toBe("ReportTree");
  });

  it("should properly map associations when siteId exists (lines 92-102)", async () => {
    await SitePolygon.truncate();

    const project = await ProjectFactory.create();
    const site = await SiteFactory.create({ projectId: project.id });
    const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid });

    await TreeSpeciesFactory.siteTreePlanted(site).create({ name: "EstablishmentOak", amount: 200 });

    const siteReport = await SiteReportFactory.create({
      siteId: site.id,
      dueAt: new Date("2024-06-15"),
      submittedAt: new Date("2024-06-20")
    });

    await TreeSpeciesFactory.siteReportTreePlanted(siteReport).create({ name: "ReportMaple", amount: 100 });

    const associations = await service.loadAssociationDtos([sitePolygon], false);

    const polyAssociations = associations[sitePolygon.id];
    expect(polyAssociations).toBeDefined();
    expect(polyAssociations.establishmentTreeSpecies).toHaveLength(1);
    expect(polyAssociations.establishmentTreeSpecies![0]).toEqual({
      name: "EstablishmentOak",
      amount: 200
    });

    expect(polyAssociations.reportingPeriods).toHaveLength(1);
    expect(polyAssociations.reportingPeriods![0]).toEqual({
      dueAt: siteReport.dueAt,
      submittedAt:
        siteReport.submittedAt !== null
          ? new Date(siteReport.submittedAt.getTime() - (siteReport.submittedAt.getTime() % 1000))
          : null,
      treeSpecies: [{ name: "ReportMaple", amount: 100 }]
    });
  });

  describe("deleteSitePolygon", () => {
    it("should successfully delete a site polygon with all associated records", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry = await PolygonGeometryFactory.create();

      const sitePolygon = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        isActive: true
      });

      const relatedSitePolygon = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        primaryUuid: sitePolygon.primaryUuid,
        polygonUuid: polygonGeometry.uuid,
        isActive: false
      });

      const indicator = await IndicatorOutputHectaresFactory.create({
        sitePolygonId: sitePolygon.id
      });

      await service.deleteSitePolygon(sitePolygon.uuid);

      await sitePolygon.reload({ paranoid: false });
      expect(sitePolygon.deletedAt).not.toBeNull();

      await relatedSitePolygon.reload({ paranoid: false });
      expect(relatedSitePolygon.deletedAt).not.toBeNull();

      const deletedIndicator = await IndicatorOutputHectares.findByPk(indicator.id, { paranoid: false });
      expect(deletedIndicator?.deletedAt).not.toBeNull();

      const deletedPolygonGeometry = await PolygonGeometry.findByPk(polygonGeometry.id, { paranoid: false });
      expect(deletedPolygonGeometry?.deletedAt).not.toBeNull();

      expect(polygonGeometryService.bulkUpdateProjectCentroids).toHaveBeenCalledWith(
        expect.arrayContaining([polygonGeometry.uuid]),
        expect.anything()
      );
      expect(boundingBoxService.getPolygonsBoundingBox).toHaveBeenCalledWith([polygonGeometry.uuid]);
      expect(gwcTileInvalidationService.truncate).toHaveBeenCalledWith([0, 0, 1, 1], ["active", "deleted"]);
    });

    it("should not invalidate GWC when the deleted polygon was not active", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry = await PolygonGeometryFactory.create();

      const sitePolygon = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        isActive: false
      });

      await service.deleteSitePolygon(sitePolygon.uuid);

      expect(boundingBoxService.getPolygonsBoundingBox).not.toHaveBeenCalled();
      expect(gwcTileInvalidationService.truncate).not.toHaveBeenCalled();
    });

    it("should successfully delete a site polygon with minimal associations", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry = await PolygonGeometryFactory.create();

      const sitePolygon = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        isActive: true
      });

      await service.deleteSitePolygon(sitePolygon.uuid);

      await sitePolygon.reload({ paranoid: false });
      expect(sitePolygon.deletedAt).not.toBeNull();

      const deletedPolygonGeometry = await PolygonGeometry.findByPk(polygonGeometry.id, { paranoid: false });
      expect(deletedPolygonGeometry?.deletedAt).not.toBeNull();

      expect(polygonGeometryService.bulkUpdateProjectCentroids).toHaveBeenCalledWith(
        expect.arrayContaining([polygonGeometry.uuid]),
        expect.anything()
      );
    });
  });

  describe("bulkDeleteSitePolygons", () => {
    it("should return empty array when no site polygons provided", async () => {
      const result = await service.bulkDeleteSitePolygons([]);
      expect(result).toEqual([]);
    });

    it("should successfully delete multiple site polygons", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry1 = await PolygonGeometryFactory.create();
      const polygonGeometry2 = await PolygonGeometryFactory.create();

      const sitePolygon1 = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry1.uuid
      });

      const sitePolygon2 = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry2.uuid
      });

      // Reload to ensure we have the required attributes
      await sitePolygon1.reload({ attributes: ["id", "uuid", "primaryUuid"] });
      await sitePolygon2.reload({ attributes: ["id", "uuid", "primaryUuid"] });

      const deletedUuids = await service.bulkDeleteSitePolygons([sitePolygon1, sitePolygon2]);

      expect(deletedUuids).toContain(sitePolygon1.uuid);
      expect(deletedUuids).toContain(sitePolygon2.uuid);

      await sitePolygon1.reload({ paranoid: false });
      await sitePolygon2.reload({ paranoid: false });
      expect(sitePolygon1.deletedAt).not.toBeNull();
      expect(sitePolygon2.deletedAt).not.toBeNull();

      expect(boundingBoxService.getPolygonsBoundingBox).toHaveBeenCalledWith(
        expect.arrayContaining([polygonGeometry1.uuid, polygonGeometry2.uuid])
      );
      expect(gwcTileInvalidationService.truncate).toHaveBeenCalledWith([0, 0, 1, 1], ["active", "deleted"]);
    });

    it("should delete all versions when deleting by primaryUuid", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry = await PolygonGeometryFactory.create();

      const sitePolygon1 = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        isActive: true
      });

      const sitePolygon2 = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        primaryUuid: sitePolygon1.primaryUuid,
        polygonUuid: polygonGeometry.uuid,
        isActive: false
      });

      // Reload to ensure we have the required attributes
      await sitePolygon1.reload({ attributes: ["id", "uuid", "primaryUuid"] });

      const deletedUuids = await service.bulkDeleteSitePolygons([sitePolygon1]);

      expect(deletedUuids).toContain(sitePolygon1.uuid);
      expect(deletedUuids).toContain(sitePolygon2.uuid);

      await sitePolygon1.reload({ paranoid: false });
      await sitePolygon2.reload({ paranoid: false });
      expect(sitePolygon1.deletedAt).not.toBeNull();
      expect(sitePolygon2.deletedAt).not.toBeNull();
    });
  });

  describe("bulkDeleteSitePolygonsInBatches", () => {
    it("should delete every version in batches and refresh centroids and tiles once", async () => {
      const site = await SiteFactory.create();
      const user = await UserFactory.create();
      const polygonGeometry = await PolygonGeometryFactory.create();
      const sitePolygon = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        createdBy: user.id
      });
      const oldVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        primaryUuid: sitePolygon.primaryUuid,
        polygonUuid: polygonGeometry.uuid,
        createdBy: user.id,
        isActive: false
      });
      const others = await SitePolygonFactory.createMany(100, {
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        createdBy: user.id
      });
      const onProgress = jest.fn().mockResolvedValue(undefined);

      const deletedUuids = await service.bulkDeleteSitePolygonsInBatches(
        getPrimaryUuids([sitePolygon, ...others]),
        onProgress
      );

      expect(deletedUuids.sort()).toEqual([sitePolygon, oldVersion, ...others].map(({ uuid }) => uuid).sort());
      expect(onProgress.mock.calls).toEqual([[100], [101]]);
      expect(await SitePolygon.count({ where: { siteUuid: site.uuid } })).toBe(0);
      await oldVersion.reload({ paranoid: false });
      expect(oldVersion.deletedAt).not.toBeNull();
      const deletedGeometry = await PolygonGeometry.findByPk(polygonGeometry.id, { paranoid: false });
      expect(deletedGeometry?.deletedAt).not.toBeNull();
      expect(polygonGeometryService.bulkUpdateProjectCentroids).toHaveBeenCalledTimes(1);
      expect(polygonGeometryService.bulkUpdateProjectCentroids).toHaveBeenCalledWith(
        expect.arrayContaining([polygonGeometry.uuid])
      );
      expect(boundingBoxService.getPolygonsBoundingBox).toHaveBeenCalledTimes(1);
      expect(gwcTileInvalidationService.truncate).toHaveBeenCalledTimes(1);
    });

    it("should still refresh centroids and tiles for committed batches when the job fails", async () => {
      const sitePolygon = await SitePolygonFactory.create();
      const onProgress = jest.fn().mockRejectedValue(new Error("Redis unavailable"));

      await expect(service.bulkDeleteSitePolygonsInBatches([sitePolygon.primaryUuid], onProgress)).rejects.toThrow(
        "Redis unavailable"
      );

      await sitePolygon.reload({ paranoid: false });
      expect(sitePolygon.deletedAt).not.toBeNull();
      expect(polygonGeometryService.bulkUpdateProjectCentroids).toHaveBeenCalledWith([sitePolygon.polygonUuid]);
      expect(gwcTileInvalidationService.truncate).toHaveBeenCalledTimes(1);
    });

    it("should skip polygons that are already deleted", async () => {
      const sitePolygon = await SitePolygonFactory.create();
      await sitePolygon.destroy();
      const onProgress = jest.fn().mockResolvedValue(undefined);

      await service.bulkDeleteSitePolygonsInBatches([sitePolygon.primaryUuid], onProgress);

      expect(onProgress).toHaveBeenCalledWith(1);
      expect(polygonGeometryService.bulkUpdateProjectCentroids).not.toHaveBeenCalled();
      expect(gwcTileInvalidationService.truncate).not.toHaveBeenCalled();
    });
  });

  describe("deleteSingleVersion", () => {
    it("should throw NotFoundException when polygon is not found", async () => {
      await expect(service.deleteSingleVersion("non-existent-uuid")).rejects.toThrow(NotFoundException);
    });

    it("should throw BadRequestException when trying to delete the last version", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry = await PolygonGeometryFactory.create();
      const sitePolygon = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        primaryUuid: "primary-uuid-123",
        isActive: false
      });

      await expect(service.deleteSingleVersion(sitePolygon.uuid)).rejects.toThrow(BadRequestException);
    });

    it("should throw BadRequestException when trying to delete the active version", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry = await PolygonGeometryFactory.create();
      const primaryUuid = "primary-uuid-456";

      const version1 = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        primaryUuid,
        isActive: true
      });

      await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        primaryUuid,
        isActive: false
      });

      await expect(service.deleteSingleVersion(version1.uuid)).rejects.toThrow(BadRequestException);
    });

    it("should successfully delete a non-active version", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry1 = await PolygonGeometryFactory.create();
      const polygonGeometry2 = await PolygonGeometryFactory.create();
      const primaryUuid = "primary-uuid-789";

      const activeVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry1.uuid,
        primaryUuid,
        isActive: true
      });

      const oldVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry2.uuid,
        primaryUuid,
        isActive: false
      });

      await IndicatorOutputHectaresFactory.create({ sitePolygonId: oldVersion.id });

      await service.deleteSingleVersion(oldVersion.uuid);

      await oldVersion.reload({ paranoid: false });
      expect(oldVersion.deletedAt).not.toBeNull();

      const reloadedActive = await SitePolygon.findOne({ where: { uuid: activeVersion.uuid } });
      expect(reloadedActive).not.toBeNull();
      expect(reloadedActive?.isActive).toBe(true);

      await polygonGeometry2.reload({ paranoid: false });
      expect(polygonGeometry2.deletedAt).not.toBeNull();

      await polygonGeometry1.reload({ paranoid: false });
      expect(polygonGeometry1.deletedAt).toBeNull();

      expect(polygonGeometryService.bulkUpdateProjectCentroids).toHaveBeenCalledWith(
        expect.arrayContaining([polygonGeometry2.uuid]),
        expect.anything()
      );
    });

    it("reassigns comments to the oldest remaining version when the base is deleted", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const baseGeometry = await PolygonGeometryFactory.create();
      const middleGeometry = await PolygonGeometryFactory.create();
      const activeGeometry = await PolygonGeometryFactory.create();
      const primaryUuid = crypto.randomUUID();

      const baseVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: baseGeometry.uuid,
        uuid: primaryUuid,
        primaryUuid,
        isActive: false,
        createdAt: new Date("2024-01-01")
      });
      const middleVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: middleGeometry.uuid,
        primaryUuid,
        isActive: false,
        createdAt: new Date("2024-03-01")
      });
      const activeVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: activeGeometry.uuid,
        primaryUuid,
        isActive: true,
        createdAt: new Date("2024-06-01")
      });

      const comment = await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: baseVersion.id,
        type: "comment",
        comment: "Keep after deleting the base"
      } as InferCreationAttributes<AuditStatus>);
      const statusAudit = await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: baseVersion.id,
        type: "status",
        status: "draft"
      } as InferCreationAttributes<AuditStatus>);

      const statusComment = await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: baseVersion.id,
        type: "status",
        status: "approved",
        oldStatus: "pending-approval",
        newStatus: "approved",
        comment: "Written with the status change"
      } as InferCreationAttributes<AuditStatus>);

      await service.deleteSingleVersion(baseVersion.uuid);

      await statusComment.reload();
      expect(statusComment).toMatchObject({
        auditableId: middleVersion.id,
        type: "comment",
        comment: "Written with the status change",
        oldStatus: null,
        newStatus: null,
        deletedAt: null
      });

      await comment.reload();
      expect(comment.auditableId).toBe(middleVersion.id);
      expect(comment.deletedAt).toBeNull();

      await statusAudit.reload({ paranoid: false });
      expect(statusAudit.deletedAt).not.toBeNull();

      const reloadedActive = await SitePolygon.findOne({ where: { uuid: activeVersion.uuid } });
      expect(reloadedActive).not.toBeNull();
    });

    it("should not delete shared geometry when other versions use it", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const sharedGeometry = await PolygonGeometryFactory.create();
      const primaryUuid = "primary-uuid-shared";

      const version1 = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: sharedGeometry.uuid,
        primaryUuid,
        isActive: true
      });

      const version2 = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: sharedGeometry.uuid,
        primaryUuid,
        isActive: false
      });

      await service.deleteSingleVersion(version2.uuid);

      await version2.reload({ paranoid: false });
      expect(version2.deletedAt).not.toBeNull();

      const reloadedGeometry = await PolygonGeometry.findOne({
        where: { uuid: sharedGeometry.uuid },
        paranoid: false
      });
      expect(reloadedGeometry).not.toBeNull();
      expect(reloadedGeometry?.deletedAt).toBeNull();

      const reloadedVersion1 = await SitePolygon.findOne({ where: { uuid: version1.uuid } });
      expect(reloadedVersion1).not.toBeNull();
    });

    it("should delete associated indicators and criteria records", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry = await PolygonGeometryFactory.create();
      const primaryUuid = "primary-uuid-indicators";

      const activeVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        primaryUuid,
        isActive: true
      });

      const oldVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        primaryUuid,
        isActive: false
      });

      const indicator = await IndicatorOutputHectaresFactory.create({ sitePolygonId: oldVersion.id });

      await service.deleteSingleVersion(oldVersion.uuid);

      const deletedIndicator = await IndicatorOutputHectares.findByPk(indicator.id, {
        paranoid: false
      });
      expect(deletedIndicator).not.toBeNull();
      expect(deletedIndicator?.deletedAt).not.toBeNull();

      const reloadedActiveVersion = await SitePolygon.findOne({ where: { uuid: activeVersion.uuid } });
      expect(reloadedActiveVersion).not.toBeNull();

      expect(polygonGeometryService.bulkUpdateProjectCentroids).toHaveBeenCalledWith(
        expect.arrayContaining([polygonGeometry.uuid]),
        expect.anything()
      );
    });

    it("should delete point geometry when no other version references it", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const polygonGeometry = await PolygonGeometryFactory.create();
      const pointUuid = crypto.randomUUID();
      await PointGeometry.create({
        uuid: pointUuid,
        point: { type: "Point", coordinates: [0, 0] },
        estimatedArea: 0,
        createdBy: null,
        lastModifiedBy: null
      } as never);
      const primaryUuid = "primary-uuid-point-unique";
      const pointDestroySpy = jest.spyOn(PointGeometry, "destroy");

      await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        primaryUuid,
        isActive: true
      });

      const oldVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: polygonGeometry.uuid,
        pointUuid,
        primaryUuid,
        isActive: false
      });

      await service.deleteSingleVersion(oldVersion.uuid);

      expect(pointDestroySpy).toHaveBeenCalledWith({
        where: { uuid: pointUuid },
        transaction: expect.anything()
      });
    });

    it("should keep point geometry when another version references it", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const sharedPolygonGeometry = await PolygonGeometryFactory.create();
      const sharedPointUuid = crypto.randomUUID();
      await PointGeometry.create({
        uuid: sharedPointUuid,
        point: { type: "Point", coordinates: [0, 0] },
        estimatedArea: 0,
        createdBy: null,
        lastModifiedBy: null
      } as never);
      const primaryUuid = "primary-uuid-point-shared";
      const pointDestroySpy = jest.spyOn(PointGeometry, "destroy");

      await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: sharedPolygonGeometry.uuid,
        pointUuid: sharedPointUuid,
        primaryUuid,
        isActive: true
      });

      const versionToDelete = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        polygonUuid: sharedPolygonGeometry.uuid,
        pointUuid: sharedPointUuid,
        primaryUuid,
        isActive: false
      });

      await service.deleteSingleVersion(versionToDelete.uuid);

      expect(pointDestroySpy).not.toHaveBeenCalledWith({
        where: { uuid: sharedPointUuid },
        transaction: expect.anything()
      });
    });
  });

  describe("assertStatusUpdateAllowed", () => {
    it("should not check eligibility for other statuses", async () => {
      const findAll = jest.spyOn(SitePolygon, "findAll");

      await service.assertStatusUpdateAllowed("draft", ["uuid-1"]);

      expect(findAll).not.toHaveBeenCalled();
    });

    it.each([null, "failed"] as const)(
      "should reject approving a polygon with %s validation",
      async validationStatus => {
        const sitePolygon = await SitePolygonFactory.create({ status: "pending-approval", validationStatus });

        await expect(service.assertStatusUpdateAllowed("approved", [sitePolygon.uuid])).rejects.toThrow(
          BadRequestException
        );
      }
    );

    it("should reject approving a missing polygon", async () => {
      await expect(service.assertStatusUpdateAllowed("approved", ["missing-uuid"])).rejects.toThrow(
        BadRequestException
      );
    });

    it.each(["passed", "partial"] as const)(
      "should allow approving a polygon with %s validation",
      async validationStatus => {
        const sitePolygon = await SitePolygonFactory.create({ status: "pending-approval", validationStatus });

        await expect(service.assertStatusUpdateAllowed("approved", [sitePolygon.uuid])).resolves.toBeUndefined();
      }
    );

    it.each(["passed", "partial", "failed"] as const)(
      "should allow submitting a polygon with %s validation",
      async validationStatus => {
        const sitePolygon = await SitePolygonFactory.create({ status: "draft", validationStatus });

        await expect(
          service.assertStatusUpdateAllowed("pending-approval", [sitePolygon.uuid])
        ).resolves.toBeUndefined();
      }
    );

    it("should reject submitting a polygon that was never validated", async () => {
      const sitePolygon = await SitePolygonFactory.create({ status: "draft", validationStatus: null });

      await expect(service.assertStatusUpdateAllowed("pending-approval", [sitePolygon.uuid])).rejects.toThrow(
        BadRequestException
      );
    });

    it("should reject a submission for an ineligible polygon", async () => {
      const sitePolygon = await SitePolygonFactory.create({ status: "approved" });

      await expect(service.assertStatusUpdateAllowed("pending-approval", [sitePolygon.uuid])).rejects.toThrow(
        BadRequestException
      );
    });
  });

  describe("filterEligibleForStatus", () => {
    it("keeps only Pending Approval polygons with a passing validation for approval", async () => {
      const [passed, partial, failed, notChecked, draft, informationRequired, approved] = await Promise.all([
        SitePolygonFactory.build({ status: "pending-approval", validationStatus: "passed" }),
        SitePolygonFactory.build({ status: "pending-approval", validationStatus: "partial" }),
        SitePolygonFactory.build({ status: "pending-approval", validationStatus: "failed" }),
        SitePolygonFactory.build({ status: "pending-approval", validationStatus: null }),
        SitePolygonFactory.build({ status: "draft", validationStatus: "passed" }),
        SitePolygonFactory.build({ status: "information-required", validationStatus: "passed" }),
        SitePolygonFactory.build({ status: "approved", validationStatus: "passed" })
      ]);

      expect(
        service.filterEligibleForStatus("approved", [
          passed,
          partial,
          failed,
          notChecked,
          draft,
          informationRequired,
          approved
        ])
      ).toEqual([passed, partial]);
    });

    it("keeps only validated Draft or Information Required polygons for submission", async () => {
      const [draft, informationRequired, approved, failedDraft, notCheckedDraft] = await Promise.all([
        SitePolygonFactory.build({ status: "draft", validationStatus: "passed" }),
        SitePolygonFactory.build({ status: "information-required", validationStatus: "partial" }),
        SitePolygonFactory.build({ status: "approved", validationStatus: "passed" }),
        SitePolygonFactory.build({ status: "draft", validationStatus: "failed" }),
        SitePolygonFactory.build({ status: "draft", validationStatus: null })
      ]);

      expect(
        service.filterEligibleForStatus("pending-approval", [
          draft,
          informationRequired,
          approved,
          failedDraft,
          notCheckedDraft
        ])
      ).toEqual([draft, informationRequired, failedDraft]);
    });

    it("keeps every polygon for statuses without eligibility rules", async () => {
      const sitePolygons = await Promise.all([
        SitePolygonFactory.build({ validationStatus: "failed" }),
        SitePolygonFactory.build({ validationStatus: null })
      ]);

      expect(service.filterEligibleForStatus("information-required", sitePolygons)).toEqual(sitePolygons);
    });
  });

  describe("updateBulkStatus", () => {
    it("should create audit status records with null user fields", async () => {
      const data = [{ type: "sitePolygons", id: "polygon-a" }];
      const status = "draft";
      const sitePolygon = { id: 10, uuid: "polygon-a", siteUuid: "site-a" } as SitePolygon;
      const bulkCreateSpy = jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);

      await service.updateBulkStatus(status, data, null, null);

      expect(bulkCreateSpy).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            auditableType: SitePolygon.LARAVEL_TYPE,
            auditableId: 10,
            createdBy: null,
            firstName: null,
            lastName: null,
            comment: null,
            status,
            type: "status"
          })
        ],
        { transaction: expect.anything() }
      );
    });

    it("should keep the comment on the same audit row as the status change", async () => {
      const user = await UserFactory.create();
      const sitePolygon = await SitePolygonFactory.create({ status: "pending-approval", validationStatus: "passed" });
      await AuditStatus.destroy({ where: { auditableId: sitePolygon.id }, force: true });

      await service.updateBulkStatus(
        "information-required",
        [{ type: "sitePolygons", id: sitePolygon.uuid }],
        "Please fix the overlap",
        user
      );

      const audits = await AuditStatus.for(sitePolygon).findAll();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        type: "status",
        comment: "Please fix the overlap",
        status: "information-required",
        oldStatus: "pending-approval",
        newStatus: "information-required",
        userId: user.id,
        createdBy: user.emailAddress
      });
    });

    it("should roll back the status change when the audit records cannot be written", async () => {
      const sitePolygon = await SitePolygonFactory.create({ status: "pending-approval", validationStatus: "passed" });
      jest.spyOn(AuditStatus, "bulkCreate").mockRejectedValue(new Error("Audit insert failed"));

      await expect(
        service.updateBulkStatus("approved", [{ type: "sitePolygons", id: sitePolygon.uuid }], null, null)
      ).rejects.toThrow("Audit insert failed");

      await sitePolygon.reload();
      expect(sitePolygon.status).toBe("pending-approval");
    });

    it("should skip audit status bulkCreate when no polygons were returned", async () => {
      const data = [{ type: "sitePolygons", id: "missing-polygon" }];
      const status = "draft";
      const user = { id: 1 } as User;
      const bulkCreateSpy = jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);

      jest.spyOn(SitePolygon, "update").mockResolvedValue([0]);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([]);
      jest.spyOn(Site, "findAll").mockResolvedValue([]);

      await service.updateBulkStatus(status, data, null, user);

      expect(bulkCreateSpy).not.toHaveBeenCalled();
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("should update the status of multiple site polygons", async () => {
      const data = [{ type: "sitePolygons", id: "1234" }];
      const status = "pending-approval";
      const comment = "comment";
      const user = await UserFactory.create();
      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);
      jest
        .spyOn(SitePolygon, "findAll")
        .mockResolvedValue([
          { id: 1, uuid: "1234", siteUuid: "site-1", status: "draft", validationStatus: "passed" } as SitePolygon
        ]);
      jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);
      await service.updateBulkStatus(status, data, comment, user);
      expect(SitePolygon.update).toHaveBeenCalledWith(
        { status },
        { where: { uuid: { [Op.in]: data.map(d => d.id) } }, transaction: expect.anything() }
      );
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("should reject submission when a requested site polygon is missing", async () => {
      const data = [{ type: "sitePolygons", id: "missing-polygon" }];
      const status = "pending-approval";
      const user = { id: 1 } as User;

      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([]);
      const updateSpy = jest.spyOn(SitePolygon, "update").mockResolvedValue([0]);

      await expect(service.updateBulkStatus(status, data, null, user)).rejects.toThrow(BadRequestException);
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it("should reject submission for a Draft polygon whose validation has not started", async () => {
      const data = [{ type: "sitePolygons", id: "polygon-1" }];
      const status = "pending-approval";
      const user = { id: 1 } as User;

      jest
        .spyOn(SitePolygon, "findAll")
        .mockResolvedValue([{ id: 1, uuid: "polygon-1", status: "draft", validationStatus: null } as SitePolygon]);
      const updateSpy = jest.spyOn(SitePolygon, "update").mockResolvedValue([0]);

      await expect(service.updateBulkStatus(status, data, null, user)).rejects.toThrow(BadRequestException);
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it("should submit a polygon that failed validation and audit the status change", async () => {
      const sitePolygon = await SitePolygonFactory.create({ status: "draft", validationStatus: "failed" });

      await service.updateBulkStatus(
        "pending-approval",
        [{ type: "sitePolygons", id: sitePolygon.uuid }],
        "please review",
        null
      );

      await sitePolygon.reload();
      expect(sitePolygon.status).toBe("pending-approval");
      expect(sitePolygon.validationStatus).toBe("failed");
      const audit = await AuditStatus.findOne({
        where: { auditableId: sitePolygon.id, auditableType: SitePolygon.LARAVEL_TYPE, type: "status" }
      });
      expect(audit).toMatchObject({ oldStatus: "draft", newStatus: "pending-approval", comment: "please review" });
    });

    it("should reject submission for a polygon that is already approved even if validation passed", async () => {
      const data = [{ type: "sitePolygons", id: "polygon-1" }];
      const status = "pending-approval";
      const user = { id: 1 } as User;

      jest
        .spyOn(SitePolygon, "findAll")
        .mockResolvedValue([
          { id: 1, uuid: "polygon-1", status: "approved", validationStatus: "passed" } as SitePolygon
        ]);
      const updateSpy = jest.spyOn(SitePolygon, "update").mockResolvedValue([0]);

      await expect(service.updateBulkStatus(status, data, null, user)).rejects.toThrow(BadRequestException);
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it("should reject the entire batch when only one of several polygons is ineligible", async () => {
      const data = [
        { type: "sitePolygons", id: "polygon-1" },
        { type: "sitePolygons", id: "polygon-2" }
      ];
      const status = "pending-approval";
      const user = { id: 1 } as User;

      jest
        .spyOn(SitePolygon, "findAll")
        .mockResolvedValue([
          { id: 1, uuid: "polygon-1", status: "draft", validationStatus: "passed" } as SitePolygon,
          { id: 2, uuid: "polygon-2", status: "draft", validationStatus: null } as SitePolygon
        ]);
      const updateSpy = jest.spyOn(SitePolygon, "update").mockResolvedValue([0]);

      await expect(service.updateBulkStatus(status, data, null, user)).rejects.toThrow(BadRequestException);
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it.each(["draft", "information-required"] as const)(
      "should allow submission for %s status with partially passed validation",
      async submittableStatus => {
        const data = [{ type: "sitePolygons", id: "polygon-1" }];
        const status = "pending-approval";
        const user = { id: 1 } as User;

        jest
          .spyOn(SitePolygon, "findAll")
          .mockResolvedValue([
            { id: 1, uuid: "polygon-1", status: submittableStatus, validationStatus: "partial" } as SitePolygon
          ]);
        const updateSpy = jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);
        jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);

        await service.updateBulkStatus(status, data, null, user);

        expect(updateSpy).toHaveBeenCalledWith(
          { status },
          { where: { uuid: { [Op.in]: data.map(d => d.id) } }, transaction: expect.anything() }
        );
        expect(validationQueue.add).not.toHaveBeenCalled();
      }
    );

    it("should trigger project validation when approving polygons", async () => {
      const data = [{ type: "sitePolygons", id: "polygon-1" }];
      const status = "approved";
      const comment = "comment";
      const user = { id: 1 } as User;
      const project = { id: 100, name: "Test Project" } as Project;
      const site = { id: 10, uuid: "site-1", projectId: 100, name: "Test Site" } as Site;
      const sitePolygon = { id: 1, uuid: "polygon-1", siteUuid: "site-1", validationStatus: "passed" } as SitePolygon;

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);
      jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);
      jest.spyOn(Site, "findAll").mockResolvedValue([site]);
      jest.spyOn(Project, "findByPk").mockResolvedValue(project);
      jest.spyOn(DelayedJob, "create").mockResolvedValue({
        id: 1,
        uuid: "job-uuid",
        name: "Project Area Validation Refresh",
        totalContent: 0,
        processedContent: 0,
        progressMessage: "Starting project-wide validation...",
        createdBy: user.id,
        metadata: {
          entity_id: project.id,
          entity_type: Project.LARAVEL_TYPE,
          entity_name: project.name
        }
      } as unknown as DelayedJob);

      await service.updateBulkStatus(status, data, comment, user);

      expect(SitePolygon.update).toHaveBeenCalled();
      expect(Site.findAll).toHaveBeenCalledWith({
        where: { uuid: { [Op.in]: [site.uuid] } },
        attributes: ["id", "projectId", "name"]
      });
      expect(Project.findByPk).toHaveBeenCalledWith(project.id, { attributes: ["id", "name"] });
      expect(DelayedJob.create).toHaveBeenCalled();
      expect(validationQueue.add).toHaveBeenCalledWith("projectValidation", {
        projectId: project.id,
        validationTypes: ["ESTIMATED_AREA"],
        delayedJobId: 1
      });
    });

    it("should not enqueue polygon validation on submit", async () => {
      const data = [{ type: "sitePolygons", id: "polygon-1" }];
      const status = "pending-approval";
      const comment = "comment";
      const user = { id: 42 } as User;
      const sitePolygon = {
        id: 1,
        uuid: "polygon-1",
        siteUuid: "site-uuid-1",
        polygonUuid: "geom-uuid-1",
        status: "draft",
        validationStatus: "passed"
      } as SitePolygon;

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);
      jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);
      const findOneSpy = jest.spyOn(Site, "findOne");
      const delayedJobCreateSpy = jest.spyOn(DelayedJob, "create");

      await service.updateBulkStatus(status, data, comment, user);
      await new Promise<void>(resolve => setImmediate(resolve));

      expect(SitePolygon.update).toHaveBeenCalledWith(
        { status },
        { where: { uuid: { [Op.in]: data.map(d => d.id) } }, transaction: expect.anything() }
      );
      expect(validationQueue.add).not.toHaveBeenCalled();
      expect(findOneSpy).not.toHaveBeenCalled();
      expect(delayedJobCreateSpy).not.toHaveBeenCalled();
    });

    it("should handle missing project gracefully", async () => {
      const data = [{ type: "sitePolygons", id: "polygon-1" }];
      const status = "approved";
      const comment = "comment";
      const user = { id: 1 } as User;
      const site = { id: 10, uuid: "site-1", projectId: 999, name: "Test Site" } as Site;
      const sitePolygon = { id: 1, uuid: "polygon-1", siteUuid: "site-1", validationStatus: "passed" } as SitePolygon;

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);
      jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);
      jest.spyOn(Site, "findAll").mockResolvedValue([site]);
      jest.spyOn(Project, "findByPk").mockResolvedValue(null);

      await service.updateBulkStatus(status, data, comment, user);

      expect(SitePolygon.update).toHaveBeenCalled();
      expect(Project.findByPk).toHaveBeenCalledWith(999, { attributes: ["id", "name"] });
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("should handle polygons without site UUIDs", async () => {
      const data = [{ type: "sitePolygons", id: "polygon-1" }];
      const status = "approved";
      const comment = "comment";
      const user = { id: 1 } as User;
      const sitePolygon = {
        id: 1,
        uuid: "polygon-1",
        siteUuid: undefined,
        validationStatus: "passed"
      } as unknown as SitePolygon;

      jest.spyOn(SitePolygon, "update").mockResolvedValue([1]);
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([sitePolygon]);
      jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);

      await service.updateBulkStatus(status, data, comment, user);

      expect(SitePolygon.update).toHaveBeenCalled();
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("should continue when project job enqueue fails for one project", async () => {
      const data = [
        { type: "sitePolygons", id: "polygon-1" },
        { type: "sitePolygons", id: "polygon-2" }
      ];
      const status = "approved";
      const user = { id: 1 } as User;
      const firstSite = { id: 10, uuid: "site-1", projectId: 100, name: "Site One" } as Site;
      const secondSite = { id: 11, uuid: "site-2", projectId: 101, name: "Site Two" } as Site;
      const firstProject = { id: 100, name: "Project One" } as Project;
      const secondProject = { id: 101, name: "Project Two" } as Project;

      jest.spyOn(SitePolygon, "update").mockResolvedValue([2]);
      jest
        .spyOn(SitePolygon, "findAll")
        .mockResolvedValue([
          { id: 1, uuid: "polygon-1", siteUuid: "site-1", validationStatus: "passed" } as SitePolygon,
          { id: 2, uuid: "polygon-2", siteUuid: "site-2", validationStatus: "passed" } as SitePolygon
        ]);
      jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);
      jest.spyOn(Site, "findAll").mockResolvedValue([firstSite, secondSite]);
      jest.spyOn(Project, "findByPk").mockImplementation(async projectId => {
        if (projectId === 100) return firstProject;
        return secondProject;
      });
      jest
        .spyOn(DelayedJob, "create")
        .mockResolvedValueOnce({ id: 1 } as DelayedJob)
        .mockResolvedValueOnce({ id: 2 } as DelayedJob);
      validationQueue.add
        .mockImplementationOnce(async () => {
          throw new Error("queue down");
        })
        .mockImplementationOnce(async () => ({ id: "job-2" }) as never);

      await service.updateBulkStatus(status, data, null, user);

      expect(Project.findByPk).toHaveBeenCalledTimes(2);
      expect(validationQueue.add).toHaveBeenCalledTimes(2);
    });
  });

  describe("enqueuePolygonValidation", () => {
    it("no-ops when polygon UUID list is empty after filtering", async () => {
      jest.spyOn(DelayedJob, "create").mockClear();
      validationQueue.add.mockClear();

      await service.enqueuePolygonValidation([], 1, { triggerType: "upload" });

      expect(DelayedJob.create).not.toHaveBeenCalled();
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("dedupes UUIDs and skips Site lookup when siteUuid is not provided", async () => {
      jest.spyOn(DelayedJob, "create").mockResolvedValue({
        id: 55,
        uuid: "dj-55"
      } as unknown as DelayedJob);
      const findOneSpy = jest.spyOn(Site, "findOne");

      await service.enqueuePolygonValidation(["dup", "dup", "b"], 9, { triggerType: "gh_push" });

      expect(findOneSpy).not.toHaveBeenCalled();
      expect(DelayedJob.create).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            entity_name: null
          })
        })
      );
      expect(validationQueue.add).toHaveBeenCalledWith(
        "polygonValidation",
        expect.objectContaining({
          polygonUuids: ["dup", "b"],
          delayedJobId: 55,
          triggerType: "gh_push"
        })
      );
    });

    it("filters empty UUIDs and no-ops when no valid values remain", async () => {
      const delayedJobSpy = jest.spyOn(DelayedJob, "create");
      validationQueue.add.mockClear();

      await service.enqueuePolygonValidation(["", ""], 7, { triggerType: "upload", siteUuid: "site-1" });

      expect(delayedJobSpy).not.toHaveBeenCalled();
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("uses provided siteUuid as fallback name when site lookup returns null", async () => {
      jest.spyOn(Site, "findOne").mockResolvedValue(null);
      jest.spyOn(DelayedJob, "create").mockResolvedValue({
        id: 77,
        uuid: "dj-77"
      } as unknown as DelayedJob);

      await service.enqueuePolygonValidation(["geom-a"], 3, { triggerType: "upload", siteUuid: "missing-site-uuid" });

      expect(DelayedJob.create).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            entity_name: "missing-site-uuid"
          })
        })
      );
      expect(validationQueue.add).toHaveBeenCalledWith(
        "polygonValidation",
        expect.objectContaining({
          polygonUuids: ["geom-a"],
          delayedJobId: 77,
          triggerType: "upload"
        })
      );
    });

    it("uses site name when siteUuid is provided and site is found", async () => {
      jest.spyOn(Site, "findOne").mockResolvedValue({ id: 11, name: "Named Site" } as Site);
      jest.spyOn(DelayedJob, "create").mockResolvedValue({ id: 88, uuid: "dj-88" } as unknown as DelayedJob);

      await service.enqueuePolygonValidation(["geom-x"], 4, { triggerType: "upload", siteUuid: "site-11" });

      expect(DelayedJob.create).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            entity_name: "Named Site",
            trigger_type: "upload"
          })
        })
      );
      expect(validationQueue.add).toHaveBeenCalledWith(
        "polygonValidation",
        expect.objectContaining({
          polygonUuids: ["geom-x"],
          delayedJobId: 88,
          siteUuid: "site-11",
          triggerType: "upload"
        })
      );
    });
  });

  describe("promoteEligibleGhPolygons", () => {
    it("returns 0 when polygon UUID list is empty after filtering", async () => {
      const findAllSpy = jest.spyOn(SitePolygon, "findAll");

      const promoted = await service.promoteEligibleGhPolygons(["", ""]);

      expect(promoted).toBe(0);
      expect(findAllSpy).not.toHaveBeenCalled();
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("returns 0 when no validated draft polygons are found", async () => {
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue([]);
      const updateSpy = jest.spyOn(SitePolygon, "update");

      const promoted = await service.promoteEligibleGhPolygons(["geom-1"]);

      expect(promoted).toBe(0);
      expect(updateSpy).not.toHaveBeenCalled();
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("promotes validated draft polygons and writes audits", async () => {
      const eligible = [
        { id: 1, uuid: "sp-1", polygonUuid: "geom-1", status: "draft", validationStatus: "passed" },
        { id: 2, uuid: "sp-2", polygonUuid: "geom-2", status: "draft", validationStatus: "partial" }
      ] as SitePolygon[];
      jest.spyOn(SitePolygon, "findAll").mockResolvedValue(eligible);
      jest.spyOn(SitePolygon, "update").mockResolvedValue([2]);
      const bulkCreateSpy = jest.spyOn(AuditStatus, "bulkCreate").mockResolvedValue([]);

      const promoted = await service.promoteEligibleGhPolygons(["geom-1", "geom-2", "geom-1"]);

      expect(SitePolygon.findAll).toHaveBeenCalledWith({
        where: {
          polygonUuid: { [Op.in]: ["geom-1", "geom-2"] },
          isActive: true,
          status: "draft",
          validationStatus: { [Op.ne]: null }
        }
      });
      expect(SitePolygon.update).toHaveBeenCalledWith(
        { status: "pending-approval" },
        { where: { id: { [Op.in]: [1, 2] } } }
      );
      expect(bulkCreateSpy).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            auditableId: 1,
            status: "pending-approval",
            type: "status",
            comment: "Automatically submitted after GreenHouse push validation"
          }),
          expect.objectContaining({
            auditableId: 2,
            status: "pending-approval",
            type: "status"
          })
        ])
      );
      expect(validationQueue.add).not.toHaveBeenCalled();
      expect(promoted).toBe(2);
    });

    it("promotes every validated draft, including failed ones, and leaves unvalidated drafts alone", async () => {
      const [passed, partial, failed, notChecked, approved] = await Promise.all([
        SitePolygonFactory.create({ status: "draft", validationStatus: "passed" }),
        SitePolygonFactory.create({ status: "draft", validationStatus: "partial" }),
        SitePolygonFactory.create({ status: "draft", validationStatus: "failed" }),
        SitePolygonFactory.create({ status: "draft", validationStatus: null }),
        SitePolygonFactory.create({ status: "approved", validationStatus: "failed" })
      ]);
      const all = [passed, partial, failed, notChecked, approved];

      expect(await service.promoteEligibleGhPolygons(all.map(({ polygonUuid }) => polygonUuid as string))).toBe(3);

      await Promise.all(all.map(sitePolygon => sitePolygon.reload()));
      expect(all.map(({ status }) => status)).toEqual([
        "pending-approval",
        "pending-approval",
        "pending-approval",
        "draft",
        "approved"
      ]);
    });
  });

  describe("triggerProjectValidationJobs", () => {
    it("returns early when polygons do not contain valid site UUIDs", async () => {
      const findAllSpy = jest.spyOn(Site, "findAll");

      await service.triggerProjectValidationJobs([{ siteUuid: "" } as SitePolygon], 1);

      expect(findAllSpy).not.toHaveBeenCalled();
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("returns early when sites have no valid project IDs", async () => {
      jest.spyOn(Site, "findAll").mockResolvedValue([{ id: 10, projectId: null } as unknown as Site]);
      const findProjectSpy = jest.spyOn(Project, "findByPk");

      await service.triggerProjectValidationJobs([{ siteUuid: "site-uuid-10" } as SitePolygon], 1);

      expect(findProjectSpy).not.toHaveBeenCalled();
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("catches errors when project lookup throws and continues without throwing", async () => {
      jest.spyOn(Site, "findAll").mockResolvedValue([{ id: 12, projectId: 300, name: "Site Twelve" } as Site]);
      jest.spyOn(Project, "findByPk").mockRejectedValue(new Error("project lookup failed"));

      await expect(service.triggerProjectValidationJobs([{ siteUuid: "site-12" } as SitePolygon], 5)).resolves.toBe(
        undefined
      );

      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("skips validation job creation when project lookup returns null", async () => {
      jest.spyOn(Site, "findAll").mockResolvedValue([{ id: 15, projectId: 400, name: "Site Fifteen" } as Site]);
      jest.spyOn(Project, "findByPk").mockResolvedValue(null);
      const delayedJobSpy = jest.spyOn(DelayedJob, "create");

      await service.triggerProjectValidationJobs([{ siteUuid: "site-15" } as SitePolygon], 6);

      expect(delayedJobSpy).not.toHaveBeenCalled();
      expect(validationQueue.add).not.toHaveBeenCalled();
    });

    it("creates one project validation job per unique project", async () => {
      jest
        .spyOn(Site, "findAll")
        .mockResolvedValue([
          { id: 21, projectId: 500, name: "Site Twenty One" } as Site,
          { id: 22, projectId: 500, name: "Site Twenty Two" } as Site
        ]);
      jest.spyOn(Project, "findByPk").mockResolvedValue({ id: 500, name: "Project Five Hundred" } as Project);
      jest.spyOn(DelayedJob, "create").mockResolvedValue({ id: 123 } as DelayedJob);

      await service.triggerProjectValidationJobs(
        [{ siteUuid: "site-21" } as SitePolygon, { siteUuid: "site-22" } as SitePolygon],
        7
      );

      expect(Project.findByPk).toHaveBeenCalledTimes(1);
      expect(Project.findByPk).toHaveBeenCalledWith(500, { attributes: ["id", "name"] });
      expect(DelayedJob.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Project Area Validation Refresh",
          createdBy: 7,
          metadata: {
            entity_id: 500,
            entity_type: Project.LARAVEL_TYPE,
            entity_name: "Project Five Hundred"
          }
        })
      );
      expect(validationQueue.add).toHaveBeenCalledWith("projectValidation", {
        projectId: 500,
        validationTypes: ["ESTIMATED_AREA"],
        delayedJobId: 123
      });
    });
  });
});
