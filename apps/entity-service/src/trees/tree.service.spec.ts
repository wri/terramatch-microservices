/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { Response } from "express";
import { ReportCountEntity, TreeService } from "./tree.service";
import { Test, TestingModule } from "@nestjs/testing";
import {
  ProjectReport,
  Seeding,
  Site,
  SiteReport,
  Task,
  TreeSpecies,
  TreeSpeciesResearch
} from "@terramatch-microservices/database/entities";
import { flatten, pick, sortBy, sumBy, uniqBy } from "lodash";
import {
  NurseryFactory,
  NurseryReportFactory,
  ProjectFactory,
  ProjectReportFactory,
  SeedingFactory,
  SiteFactory,
  SiteReportFactory,
  TaskFactory,
  TreeSpeciesFactory,
  TreeSpeciesResearchFactory
} from "@terramatch-microservices/database/factories";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { DateTime } from "luxon";

import { PlantingCountDto } from "./dto/planting-count.dto";
import { Op } from "sequelize";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { LocalizationService } from "@terramatch-microservices/common/localization/localization.service";

const sortedSpeciesDto = (species: TreeSpecies[] | Seeding[]) =>
  sortBy(
    species.map(({ name, taxonId }) => ({ name, taxonId })),
    "name"
  );

describe("TreeService", () => {
  let module: TestingModule;
  let service: TreeService;

  const csvExportService = (): DeepMocked<CsvExportService> => module.get(CsvExportService);

  beforeAll(async () => {
    await TreeSpeciesResearch.truncate({ force: true });
  });

  beforeEach(async () => {
    module = await Test.createTestingModule({
      providers: [
        TreeService,
        { provide: LocalizationService, useValue: createMock<LocalizationService>() },
        { provide: CsvExportService, useValue: createMock<CsvExportService>() }
      ]
    }).compile();

    service = module.get(TreeService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("searchScientificName", () => {
    it("should return an empty array with no matches", async () => {
      const result = await service.searchScientificNames("test");
      expect(result.length).toBe(0);
    });

    it("should return the matching entries", async () => {
      const tree1 = await TreeSpeciesResearchFactory.create({ scientificName: "Lorem asdfium" });
      const tree2 = await TreeSpeciesResearchFactory.create({ scientificName: "Lorem qasdium" });
      const tree3 = await TreeSpeciesResearchFactory.create({ scientificName: "Ipsum loremium" });
      await TreeSpeciesResearchFactory.create({ scientificName: "Alorem ipsium" });
      await TreeSpeciesResearchFactory.create({ scientificName: "Fakem ipslorem" });
      const result = await service.searchScientificNames("lore");
      expect(result.length).toBe(3);
      expect(result).toContainEqual(pick(tree1, ["taxonId", "scientificName"]));
      expect(result).toContainEqual(pick(tree2, ["taxonId", "scientificName"]));
      expect(result).toContainEqual(pick(tree3, ["taxonId", "scientificName"]));
    });

    it("should return 10 entries maximum", async () => {
      for (let ii = 0; ii < 12; ii++) {
        await TreeSpeciesResearchFactory.create({ scientificName: `Tree species ${ii}` });
      }

      const result = await service.searchScientificNames("tree");
      expect(result.length).toBe(10);
    });
  });

  describe("getEstablishmentTrees", () => {
    it("should return establishment trees", async () => {
      const tfProject = await ProjectFactory.create({ frameworkKey: "terrafund-non-profits" });
      const tfProjectReport = await ProjectReportFactory.create({
        projectId: tfProject.id,
        frameworkKey: "terrafund-non-profits"
      });
      const site = await SiteFactory.create({ projectId: tfProject.id });
      const siteReport = await SiteReportFactory.create({ siteId: site.id });
      const nursery = await NurseryFactory.create({ projectId: tfProject.id });
      const nurseryReport = await NurseryReportFactory.create({ nurseryId: nursery.id });

      const ppcProject = await ProjectFactory.create({ frameworkKey: "ppc" });
      const ppcProjectReport = await ProjectReportFactory.create({ projectId: ppcProject.id, frameworkKey: "ppc" });

      const tfProjectTrees = sortedSpeciesDto(await TreeSpeciesFactory.projectTreePlanted(tfProject).createMany(3));

      // hidden trees are ignored
      await TreeSpeciesFactory.projectTreePlanted(tfProject).create({ hidden: true });
      const ppcProjectTrees = sortedSpeciesDto(await TreeSpeciesFactory.projectTreePlanted(ppcProject).createMany(3));
      const siteTreesPlanted = sortedSpeciesDto(await TreeSpeciesFactory.siteTreePlanted(site).createMany(2));
      await TreeSpeciesFactory.siteTreePlanted(site).create({ hidden: true });
      const siteNonTrees = sortedSpeciesDto(await TreeSpeciesFactory.siteNonTree(site).createMany(3));
      const siteSeedings = sortedSpeciesDto(await SeedingFactory.site(site).createMany(3));
      await SeedingFactory.site(site).create({ hidden: true });
      const nurserySeedlings = sortedSpeciesDto(await TreeSpeciesFactory.nurserySeedling(nursery).createMany(4));
      await TreeSpeciesFactory.nurserySeedling(nursery).create({ hidden: true });

      let result = await service.getEstablishmentTrees("projectReports", tfProjectReport.uuid);
      expect(Object.keys(result).length).toBe(1);
      expect(sortBy(result["tree-planted"], "name")).toEqual(tfProjectTrees);
      result = await service.getEstablishmentTrees("projectReports", ppcProjectReport.uuid);
      expect(Object.keys(result).length).toBe(1);
      // for PPC Project Reports, we fake out the FE by changing the establishment collection from tree-planted to
      // nursery seedling. This is to support the strange situation where project report trees are only ever
      // nursery seedlings in PPC, but the establishment data is always tree-planted.
      expect(sortBy(result["nursery-seedling"], "name")).toEqual(ppcProjectTrees);
      result = await service.getEstablishmentTrees("sites", site.uuid);
      expect(Object.keys(result)).toEqual(["tree-planted", "seeds"]);
      expect(sortBy(result["tree-planted"], "name")).toEqual(tfProjectTrees);
      result = await service.getEstablishmentTrees("nurseries", nursery.uuid);
      expect(Object.keys(result).length).toBe(1);
      expect(sortBy(result["tree-planted"], "name")).toEqual(tfProjectTrees);

      result = await service.getEstablishmentTrees("siteReports", siteReport.uuid);
      expect(Object.keys(result).length).toBe(3);
      expect(sortBy(result["tree-planted"], "name")).toEqual(
        sortBy(uniqBy([...siteTreesPlanted, ...tfProjectTrees], "name"), "name")
      );
      expect(sortBy(result["non-tree"], "name")).toEqual(siteNonTrees);
      expect(sortBy(result["seeds"], "name")).toEqual(siteSeedings);

      result = await service.getEstablishmentTrees("nurseryReports", nurseryReport.uuid);
      expect(Object.keys(result).length).toBe(2);
      expect(sortBy(result["tree-planted"], "name")).toEqual(tfProjectTrees);
      expect(sortBy(result["nursery-seedling"], "name")).toEqual(nurserySeedlings);
    });

    it("includes established trees from the parent site on site reports", async () => {
      const site = await SiteFactory.create();
      const siteReport = await SiteReportFactory.create({ siteId: site.id });
      const establishedTrees = sortedSpeciesDto(await TreeSpeciesFactory.siteEstablished(site).createMany(2));

      const result = await service.getEstablishmentTrees("siteReports", siteReport.uuid);
      expect(sortBy(result["established"], "name")).toEqual(establishedTrees);
    });

    it("throws with bad inputs to establishment trees", async () => {
      await expect(service.getEstablishmentTrees("sites", "fakeuuid")).rejects.toThrow(NotFoundException);
      await expect(service.getEstablishmentTrees("siteReports", "fakeuuid")).rejects.toThrow(NotFoundException);
      // @ts-expect-error intentionally sneaking in a bad entity type
      await expect(service.getEstablishmentTrees("nothing-burgers", "fakeuuid")).rejects.toThrow(BadRequestException);
    });
  });

  describe("getPreviousPlanting", () => {
    it("returns previous planting data", async () => {
      const project = await ProjectFactory.create();
      const projectReport1 = await ProjectReportFactory.create({ projectId: project.id });
      const projectReport2 = await ProjectReportFactory.create({
        projectId: project.id,
        dueAt: DateTime.fromJSDate(projectReport1.dueAt!).plus({ months: 3 }).toJSDate()
      });
      const site = await SiteFactory.create({ projectId: project.id });
      const siteReport1 = await SiteReportFactory.create({ siteId: site.id });
      const siteReport2 = await SiteReportFactory.create({
        siteId: site.id,
        dueAt: DateTime.fromJSDate(siteReport1.dueAt!).plus({ months: 3 }).toJSDate()
      });
      const siteReport3 = await SiteReportFactory.create({
        siteId: site.id,
        dueAt: DateTime.fromJSDate(siteReport2.dueAt!).plus({ months: 3 }).toJSDate()
      });
      const nursery = await NurseryFactory.create({ projectId: project.id });
      const nurseryReport1 = await NurseryReportFactory.create({ nurseryId: nursery.id });
      const nurseryReport2 = await NurseryReportFactory.create({
        nurseryId: nursery.id,
        dueAt: DateTime.fromJSDate(nurseryReport1.dueAt!).plus({ months: 3 }).toJSDate()
      });

      const reduceTreeCounts = (counts: Record<string, PlantingCountDto>, tree: TreeSpecies | Seeding) => ({
        ...counts,
        [tree.name!]: {
          taxonId: counts[tree.name!]?.taxonId ?? tree.taxonId ?? undefined,
          amount: (counts[tree.name!]?.amount ?? 0) + (tree.amount ?? 0)
        }
      });
      const projectReportTreesPlanted =
        await TreeSpeciesFactory.projectReportNurserySeedling(projectReport1).createMany(3);
      projectReportTreesPlanted.push(
        await TreeSpeciesFactory.projectReportNurserySeedling(projectReport1).create({
          taxonId: "wfo-projectreporttree"
        })
      );
      // hidden trees should be ignored
      let hidden = await TreeSpeciesFactory.projectReportNurserySeedling(projectReport1).create({ hidden: true });

      let result = await service.getPreviousPlanting("projectReports", projectReport2.uuid);
      expect(Object.keys(result ?? {})).toMatchObject(["nursery-seedling"]);
      expect(result).toMatchObject({ "nursery-seedling": projectReportTreesPlanted.reduce(reduceTreeCounts, {}) });
      expect(Object.keys(result!["nursery-seedling"])).not.toContain(hidden.name);

      const siteReport1TreesPlanted = await TreeSpeciesFactory.siteReportTreePlanted(siteReport1).createMany(3);
      siteReport1TreesPlanted.push(
        await TreeSpeciesFactory.siteReportTreePlanted(siteReport1).create({ taxonId: "wfo-sitereporttree" })
      );
      // hidden trees should be ignored
      hidden = await TreeSpeciesFactory.siteReportTreePlanted(siteReport1).create({ hidden: true });
      const siteReport2TreesPlanted = await TreeSpeciesFactory.siteReportTreePlanted(siteReport1).createMany(3);
      const siteReport2NonTrees = await TreeSpeciesFactory.siteReportNonTree(siteReport2).createMany(2);
      const siteReport2Seedings = await SeedingFactory.siteReport(siteReport2).createMany(2);
      await SeedingFactory.siteReport(siteReport2).create({ hidden: true });

      result = await service.getPreviousPlanting("siteReports", siteReport1.uuid);
      expect(result).toMatchObject({});
      result = await service.getPreviousPlanting("siteReports", siteReport2.uuid);
      const siteReport1TreesPlantedReduced = siteReport1TreesPlanted.reduce(reduceTreeCounts, {});
      expect(Object.keys(result ?? {}).sort()).toMatchObject(["seeds", "tree-planted"]);
      expect(result).toMatchObject({ "tree-planted": siteReport1TreesPlantedReduced, seeds: {} });
      expect(Object.keys(result!["tree-planted"])).not.toContain(hidden.name);
      result = await service.getPreviousPlanting("siteReports", siteReport3.uuid);
      expect(Object.keys(result ?? {}).sort()).toMatchObject(["non-tree", "seeds", "tree-planted"]);
      expect(result).toMatchObject({
        "tree-planted": siteReport2TreesPlanted.reduce(reduceTreeCounts, siteReport1TreesPlantedReduced),
        "non-tree": siteReport2NonTrees.reduce(reduceTreeCounts, {}),
        seeds: siteReport2Seedings.reduce(reduceTreeCounts, {})
      });
      expect(Object.keys(result!["tree-planted"])).not.toContain(hidden.name);

      result = await service.getPreviousPlanting("nurseryReports", nurseryReport2.uuid);
      expect(result).toMatchObject({});
      const nurseryReportSeedlings = await TreeSpeciesFactory.nurseryReportSeedling(nurseryReport1).createMany(5);
      // hidden trees should be ignored
      hidden = await TreeSpeciesFactory.nurseryReportSeedling(nurseryReport1).create({ hidden: true });

      result = await service.getPreviousPlanting("nurseryReports", nurseryReport2.uuid);
      expect(Object.keys(result ?? {})).toMatchObject(["nursery-seedling"]);
      expect(result).toMatchObject({ "nursery-seedling": nurseryReportSeedlings.reduce(reduceTreeCounts, {}) });
      expect(Object.keys(result!["nursery-seedling"])).not.toContain(hidden.name);
    });

    it("handles bad input with undefined or an exception", async () => {
      expect(await service.getPreviousPlanting("sites", "fakeuuid")).toBeUndefined();
      await expect(service.getPreviousPlanting("projectReports", "fakeuuid")).rejects.toThrow(NotFoundException);
      await expect(service.getPreviousPlanting("siteReports", "fakeuuid")).rejects.toThrow(NotFoundException);
      await expect(service.getPreviousPlanting("nurseryReports", "fakeuuid")).rejects.toThrow(NotFoundException);
      // @ts-expect-error intentionally bad report type
      await expect(service.getPreviousPlanting("nothing-burgerReports", "fakeuuid")).rejects.toThrow(
        BadRequestException
      );
    });
  });

  describe("getAssociatedReportCounts", () => {
    it("throws if the entity type is invalid", async () => {
      await expect(service.getAssociatedReportCounts("siteReports" as ReportCountEntity, "fakeUuid")).rejects.toThrow(
        BadRequestException
      );
    });

    // Tests all entity types of getAssociationReportCounts in a single test because the data requirements
    // are so robust for each one that it makes sense to set them all up at once. Additionally, it helps
    // make sure that each entity type is only returning the data it's really supposed to.
    it("returns associated counts", async () => {
      const tasks = await TaskFactory.createMany(2);
      await ProjectReport.destroy({ where: { taskId: { [Op.in]: tasks.map(({ id }) => id) } } });
      await SiteReport.destroy({ where: { taskId: { [Op.in]: tasks.map(({ id }) => id) } } });

      const project = await ProjectFactory.create({ frameworkKey: "hbf" });
      const projectReport = await ProjectReportFactory.create({
        projectId: project.id,
        taskId: tasks[0].id,
        status: "approved"
      });

      const sites = await Promise.all(
        Site.APPROVED_STATUSES.map(status => SiteFactory.create({ status, projectId: project.id }))
      );
      const siteReports = await Promise.all(
        flatten(
          sites.map(({ id: siteId }) =>
            tasks.map(task => SiteReportFactory.create({ siteId, taskId: task.id, status: "approved" }))
          )
        )
      );
      const task1SiteReports = siteReports.filter(({ taskId }) => taskId === tasks[0].id);
      const task2SiteReports = siteReports.filter(({ taskId }) => taskId === tasks[1].id);
      const coffeeTrees = await Promise.all(
        [...task1SiteReports, ...task2SiteReports].map(report =>
          TreeSpeciesFactory.siteReportTreePlanted(report).create({ name: "Coffee" })
        )
      );
      const seeds = await Promise.all(
        [...task1SiteReports, ...task2SiteReports].map(report =>
          SeedingFactory.siteReport(report).create({ name: "Acacia" })
        )
      );
      await TreeSpeciesFactory.siteReportTreePlanted(
        await SiteReportFactory.create({
          siteId: sites[0].id,
          status: "information-required"
        })
      ).create({ name: "Coffee" });
      await TreeSpeciesFactory.siteReportTreePlanted(task1SiteReports[0]).create({ name: "Coffee", hidden: true });
      const polymorphicId = (plant: TreeSpecies | Seeding) =>
        plant instanceof TreeSpecies ? plant.speciesableId : plant.seedableId;
      const plantsInReports = <P extends TreeSpecies | Seeding>(reports: SiteReport[], plants: P[]) =>
        plants.filter(plant => reports.find(({ id }) => id === polymorphicId(plant)) != null);
      const task1SiteCoffee = sumBy(plantsInReports(task1SiteReports, coffeeTrees), "amount");
      const task2SiteCoffee = sumBy(plantsInReports(task2SiteReports, coffeeTrees), "amount");
      const task1SiteAcacia = sumBy(plantsInReports(task1SiteReports, seeds), "amount");
      const task2SiteAcacia = sumBy(plantsInReports(task2SiteReports, seeds), "amount");
      const site1Reports = [...task1SiteReports, ...task2SiteReports].filter(({ siteId }) => siteId === sites[0].id);
      const site1Coffee = sumBy(plantsInReports(site1Reports, coffeeTrees), "amount");
      const site1Acacia = sumBy(plantsInReports(site1Reports, seeds), "amount");

      const nursery = await NurseryFactory.create({ projectId: project.id });
      const nurseryReports = await NurseryReportFactory.createMany(2, { nurseryId: nursery.id, status: "approved" });
      const nurseryCoffee = sumBy(
        await Promise.all(
          nurseryReports.map((report, index) =>
            TreeSpeciesFactory.nurseryReportSeedling(report).create({
              name: "Coffee",
              taxonId: index === 1 ? "wfo-nurseryreporttree" : undefined
            })
          )
        ),
        "amount"
      );
      const { amount: nurseryAcacia } = await TreeSpeciesFactory.nurseryReportSeedling(nurseryReports[0]).create({
        name: "Acacia"
      });
      await TreeSpeciesFactory.nurseryReportSeedling(
        await NurseryReportFactory.create({
          nurseryId: nursery.id,
          status: "pending-approval"
        })
      ).create({ name: "Coffee" });

      let result = await service.getAssociatedReportCounts("nurseries", nursery.uuid);
      expect(Object.keys(result)).toEqual(["nursery-seedling"]);
      expect(result["nursery-seedling"]).toMatchObject({
        Coffee: { taxonId: "wfo-nurseryreporttree", amount: nurseryCoffee },
        Acacia: { amount: nurseryAcacia }
      });

      result = await service.getAssociatedReportCounts("sites", sites[0].uuid);
      expect(Object.keys(result).length).toBe(2);
      expect(result).toMatchObject({
        "tree-planted": { Coffee: { amount: site1Coffee } },
        seeds: { Acacia: { amount: site1Acacia } }
      });

      result = await service.getAssociatedReportCounts("projects", project.uuid);
      expect(Object.keys(result).length).toBe(2);
      expect(result).toMatchObject({
        "tree-planted": { Coffee: { amount: task1SiteCoffee + task2SiteCoffee } },
        seeds: { Acacia: { amount: task1SiteAcacia + task2SiteAcacia } }
      });

      result = await service.getAssociatedReportCounts("projectReports", projectReport.uuid);
      expect(Object.keys(result).length).toBe(2);
      expect(result).toMatchObject({
        "tree-planted": { Coffee: { amount: task1SiteCoffee } },
        seeds: { Acacia: { amount: task1SiteAcacia } }
      });
    });

    it("includes nursery-seedling counts on PPC and TerraFund projects", async () => {
      const ppcProject = await ProjectFactory.create({ frameworkKey: "ppc" });
      const ppcReport = await ProjectReportFactory.create({ projectId: ppcProject.id, status: "approved" });
      const ppcSeedlings = await TreeSpeciesFactory.projectReportNurserySeedling(ppcReport).createMany(2, {
        name: "Mango"
      });
      const ppcSeedlingSum = sumBy(ppcSeedlings, "amount");
      await TreeSpeciesFactory.projectReportNurserySeedling(ppcReport).create({ hidden: true });

      const tfProject = await ProjectFactory.create({ frameworkKey: "terrafund-non-profits" });
      const nursery = await NurseryFactory.create({ projectId: tfProject.id, status: "approved" });
      const nurseryReport = await NurseryReportFactory.create({ nurseryId: nursery.id, status: "approved" });
      const tfSeedlings = await TreeSpeciesFactory.nurseryReportSeedling(nurseryReport).createMany(2, { name: "Oak" });
      const tfSeedlingSum = sumBy(tfSeedlings, "amount");

      let result = await service.getAssociatedReportCounts("projects", ppcProject.uuid);
      expect(result["nursery-seedling"]).toMatchObject({
        Mango: { amount: ppcSeedlingSum }
      });

      result = await service.getAssociatedReportCounts("projects", tfProject.uuid);
      expect(result["nursery-seedling"]).toMatchObject({
        Oak: { amount: tfSeedlingSum }
      });
    });
  });

  describe("getBulkImportCsv", () => {
    it("throws if the task is missing a project", async () => {
      const task = await TaskFactory.create({ projectId: null });
      await expect(service.getBulkImportCsv(task, "anr", {} as Response)).rejects.toThrow("Task has no project");
    });

    it("generates a CSV", async () => {
      const project = await ProjectFactory.create();
      const projectTrees = await TreeSpeciesFactory.projectTreePlanted(project).createMany(2);
      const site = await SiteFactory.create({ projectId: project.id });
      const siteTrees = await TreeSpeciesFactory.siteTreePlanted(site).createMany(2);
      const task = await TaskFactory.create({ projectId: project.id });
      const siteReport = await SiteReportFactory.create({ status: "draft", siteId: site.id, taskId: task.id });
      const reportTree = await TreeSpeciesFactory.siteReportTreePlanted(siteReport).create({
        collection: "anr",
        amount: 10
      });
      const oldTask = await TaskFactory.create({ projectId: project.id });
      const oldReport = await SiteReportFactory.create({ status: "approved", siteId: site.id, taskId: oldTask.id });
      const oldReportTree = await TreeSpeciesFactory.siteReportTreePlanted(oldReport).create({
        collection: "anr",
        amount: 20
      });

      // These two should not be included. (wrong collection
      await TreeSpeciesFactory.siteReportNonTree(siteReport).create();
      await TreeSpeciesFactory.siteNonTree(site).create();

      const addRow = jest.fn();
      csvExportService().writeCsv.mockImplementation(async (fileName, response, columns, writeRows) => {
        await writeRows(addRow);
      });

      const response = {} as Response;
      await service.getBulkImportCsv(task, "anr", response);

      const expectedColumns = {
        treeSpecies: "Tree Species",
        [`report${siteReport.id}`]: site.name
      };

      expect(csvExportService().writeCsv).toHaveBeenCalledWith(
        expect.any(String),
        response,
        expect.objectContaining(expectedColumns),
        expect.any(Function)
      );
      expect(addRow).toHaveBeenCalledTimes(6);
      expect(addRow).toHaveBeenCalledWith(expect.objectContaining({ treeSpecies: projectTrees[0].name }));
      expect(addRow).toHaveBeenCalledWith(expect.objectContaining({ treeSpecies: projectTrees[1].name }));
      expect(addRow).toHaveBeenCalledWith(expect.objectContaining({ treeSpecies: siteTrees[0].name }));
      expect(addRow).toHaveBeenCalledWith(expect.objectContaining({ treeSpecies: siteTrees[1].name }));
      expect(addRow).toHaveBeenCalledWith(expect.objectContaining({ treeSpecies: oldReportTree.name }));
      expect(addRow).toHaveBeenCalledWith(
        expect.objectContaining({ treeSpecies: reportTree.name, [`report${siteReport.id}`]: 10 })
      );
    });
  });

  describe("bulkImportTreeCsv", () => {
    it("throws if it gets a non-CSV file", async () => {
      const file: Partial<Express.Multer.File> = {
        mimetype: "text/plain"
      };
      await expect(service.bulkImportTreeCsv({} as Task, "anr", file as Express.Multer.File)).rejects.toThrow(
        "Uploaded file must be a CSV"
      );
    });

    it("throws if the tree species column is missing in the upload", async () => {
      const file: Partial<Express.Multer.File> = {
        mimetype: "text/csv",
        buffer: Buffer.from("foo,bar\n1,2")
      };
      await expect(service.bulkImportTreeCsv({} as Task, "anr", file as Express.Multer.File)).rejects.toThrow(
        "Tree Species column missing"
      );
    });

    it("persists rows from CSV and reports errors", async () => {
      const project = await ProjectFactory.create();
      const projectTree = await TreeSpeciesFactory.projectTreePlanted(project).create();
      const site = await SiteFactory.create();
      const siteTree = await TreeSpeciesFactory.siteTreePlanted(site).create();
      const task = await TaskFactory.create({ projectId: project.id });
      const report = await SiteReportFactory.create({ taskId: task.id, siteId: site.id, status: "due" });
      const reportTree = await TreeSpeciesFactory.siteReportTreePlanted(report).create({
        collection: "anr",
        amount: 10,
        hidden: true
      });

      const csv = `Tree Species,${site.name},,Foo Site
${projectTree.name},1,,
${siteTree.name},-2,,
${reportTree.name},3,,
${projectTree.name},,4,
,5,,
${projectTree.name},,6,
${projectTree.name},,,7`;
      const file: Partial<Express.Multer.File> = {
        mimetype: "text/csv",
        buffer: Buffer.from(csv)
      };

      const warnings = await service.bulkImportTreeCsv(task, "anr", file as Express.Multer.File);
      expect((await report.reload()).status).toEqual("draft");
      await reportTree.reload();
      expect(reportTree.amount).toEqual(3);
      expect(reportTree.hidden).toEqual(false);
      const reportTrees = await TreeSpecies.for(report).visible().collection("anr").findAll();
      expect(reportTrees.length).toEqual(3);
      expect(reportTrees).toContainEqual(expect.objectContaining({ name: projectTree.name, amount: 1 }));
      expect(reportTrees).toContainEqual(expect.objectContaining({ name: reportTree.name, amount: 3 }));
      expect(reportTrees).toContainEqual(expect.objectContaining({ name: siteTree.name, amount: 0 }));
      expect(warnings.length).toBe(6);
      expect(warnings).toContainEqual(
        expect.objectContaining({
          location: { col: 4 },
          code: "SITE_NOT_FOUND",
          variables: { site: "Foo Site" },
          message: "Site not found or report not editable: Foo Site"
        })
      );
      expect(warnings).toContainEqual(
        expect.objectContaining({
          location: { row: 2 },
          code: "TAXON_ID_MISSING",
          variables: { treeName: projectTree.name },
          message: `Scientific name not found for tree species: ${projectTree.name}`
        })
      );
      expect(warnings).toContainEqual(
        expect.objectContaining({
          location: { row: 3, col: 2 },
          code: "AMOUNT_UNSUPPORTED",
          variables: { amountString: "-2" },
          message: "Amount value not supported: -2"
        })
      );
      expect(warnings).toContainEqual(
        expect.objectContaining({
          location: { col: 3 },
          message: "Site name missing",
          code: "SITE_NAME_MISSING",
          variables: undefined
        })
      );
      expect(warnings).toContainEqual(
        expect.objectContaining({
          location: { row: 6 },
          message: "Tree Species name missing",
          code: "TREE_NAME_MISSING",
          variables: undefined
        })
      );
    });

    it("only removes trees from the uploaded collection", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      const task = await TaskFactory.create({ projectId: project.id });
      const report = await SiteReportFactory.create({ taskId: task.id, siteId: site.id, status: "due" });
      const replanted = await TreeSpeciesFactory.siteReportTreePlanted(report).create({ collection: "replanting" });
      await TreeSpeciesFactory.siteReportTreePlanted(report).create({ name: "Removed Tree" });

      await service.bulkImportTreeCsv(task, "tree-planted", {
        mimetype: "text/csv",
        buffer: Buffer.from(`Tree Species,${site.name}\nNew Tree,1`)
      } as Express.Multer.File);

      const trees = await TreeSpecies.for(report).findAll();
      expect(trees.map(({ name, collection }) => ({ name, collection }))).toEqual(
        expect.arrayContaining([
          { name: replanted.name, collection: "replanting" },
          { name: "New Tree", collection: "tree-planted" }
        ])
      );
      expect(trees.length).toBe(2);
    });

    it("reports CSV positions, and ignores rows and columns without planting data", async () => {
      const project = await ProjectFactory.create();
      const site = await SiteFactory.create({ projectId: project.id });
      // Prepopulated on the report, but not in the CSV
      await TreeSpeciesFactory.siteTreePlanted(site).create();
      const task = await TaskFactory.create({ projectId: project.id });
      await SiteReportFactory.create({ taskId: task.id, siteId: site.id, status: "due" });
      const { scientificName } = await TreeSpeciesResearchFactory.create();

      // The numeric and repeated column names check that columns are counted as they appear in the file.
      const csv = `Tree Species,${site.name},Empty Site,,,Foo Site,2024
${scientificName},1,0,0,,,
Empty Tree,,,,,,

Zero Tree,0,0.0,0,,0,
Unknown Tree,5,,,,,
,0,,,,,
,,,,,,
Unknown Tree,6,,,,,
${scientificName},2,,,7,8,9`;
      const warnings = await service.bulkImportTreeCsv(task, "tree-planted", {
        mimetype: "text/csv",
        buffer: Buffer.from(csv)
      } as Express.Multer.File);

      expect(warnings.map(({ code, location }) => ({ code, location }))).toEqual([
        { code: "SITE_NAME_MISSING", location: { col: 5 } },
        { code: "SITE_NOT_FOUND", location: { col: 6 } },
        { code: "TAXON_ID_MISSING", location: { row: 6 } },
        { code: "SITE_NOT_FOUND", location: { col: 7 } }
      ]);
    });
  });
});
