import { Response } from "express";
import {
  Form,
  FormQuestion,
  Nursery,
  NurseryReport,
  Project,
  ProjectReport,
  Seeding,
  Site,
  SiteReport,
  Task,
  TreeSpecies,
  TreeSpeciesResearch
} from "@terramatch-microservices/database/entities";
import { Attributes, col, CreationAttributes, fn, Includeable, Op, ProjectionAlias, WhereOptions } from "sequelize";
import { BadRequestException, Injectable, InternalServerErrorException, NotFoundException } from "@nestjs/common";
import {
  Dictionary,
  filter,
  flatten,
  flattenDeep,
  groupBy,
  isEmpty,
  isString,
  omit,
  orderBy,
  uniq,
  uniqBy
} from "lodash";
import { EntityType, REPORT_TYPES, ReportType } from "@terramatch-microservices/database/constants/entities";
import { FRAMEWORK_KEYS_TF, FrameworkKeyTF, PPC } from "@terramatch-microservices/database/constants/framework";
import { PlantingCountDto, PlantingCountMap } from "./dto/planting-count.dto";
import { SpeciesDto } from "./dto/species.dto";
import { isoForFilename, normalizedFileName } from "@terramatch-microservices/common/util/fileNames";
import { LocalizationService } from "@terramatch-microservices/common/localization/localization.service";
import { UserContext } from "@terramatch-microservices/common/contexts/user.context";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { isNotEmpty, isNotNull } from "@terramatch-microservices/database/types/array";
import { COMPLETE_REPORT_STATUSES, DRAFT, DUE } from "@terramatch-microservices/database/constants/status";
import { BulkTreeCollection, BulkUploadWarning } from "./dto/tree-bulk-upload.dto";
import { parseCsvStream } from "@terramatch-microservices/common/file/file.service";
import { Readable } from "stream";
import { TranslatableException } from "@terramatch-microservices/common/exceptions/translatable.exception";
import { LinkedFieldsConfiguration } from "@terramatch-microservices/common/linkedFields";
import { FuzzySearchQueryBuilder } from "@terramatch-microservices/common/util/fuzzy-search-query.builder";

export const ESTABLISHMENT_ENTITIES = ["sites", "nurseries", ...REPORT_TYPES] as const;
export type EstablishmentEntity = (typeof ESTABLISHMENT_ENTITIES)[number];

export const REPORT_COUNT_ENTITIES = ["projects", "projectReports", "sites", "nurseries"] as const;
export type ReportCountEntity = (typeof REPORT_COUNT_ENTITIES)[number];

export const isEstablishmentEntity = (entity: EntityType): entity is EstablishmentEntity =>
  ESTABLISHMENT_ENTITIES.includes(entity as EstablishmentEntity);
export const isReportCountEntity = (entity: EntityType): entity is ReportCountEntity =>
  REPORT_COUNT_ENTITIES.includes(entity as ReportCountEntity);

type TreeReportModelType = typeof ProjectReport | typeof SiteReport | typeof NurseryReport;
type TreeModelType = TreeReportModelType | typeof Project | typeof Site | typeof Nursery;

const isReport = (type: EstablishmentEntity): type is ReportType => type.endsWith("Reports");

const treeAssociations = (model: TreeModelType, attributes: string[], where?: WhereOptions) =>
  model.TREE_ASSOCIATIONS.map(association => ({
    required: false,
    association,
    attributes,
    where: { ...where, hidden: false }
  }));

const uniqueTreeNames = (trees: Dictionary<TreeSpecies[] | Seeding[]>): Dictionary<SpeciesDto[]> =>
  Object.keys(trees).reduce(
    (dict, collection) => ({
      ...dict,
      [collection]: uniqBy(
        filter(
          trees[collection].map(({ name, taxonId }) => (isEmpty(name) ? null : { name, taxonId }))
        ) as SpeciesDto[],
        "name"
      )
    }),
    {} as Dictionary<SpeciesDto[]>
  );

const countPlants = (trees: TreeSpecies[] | Seeding[]): Dictionary<PlantingCountDto> =>
  trees.reduce(
    (counts, { name, taxonId, amount }) => ({
      ...counts,
      ...(name == null
        ? {}
        : {
            [name]: {
              taxonId: counts[name]?.taxonId ?? taxonId ?? undefined,
              amount: (counts[name]?.amount ?? 0) + (amount ?? 0)
            }
          })
    }),
    {} as Dictionary<PlantingCountDto>
  );

const countTreeCollection = (trees: Dictionary<TreeSpecies[]>) =>
  Object.keys(trees).reduce(
    (map, collection) => ({ ...map, [collection]: countPlants(trees[collection]) }),
    {} as PlantingCountMap
  );

// Blank and 0 cells both count as no data. Number("") is 0.
const hasPlantingData = (amount: string) => Number(amount) !== 0;

const taxonIdsByName = async (trees: string[], rowsByTreeName: Map<string, number>, warnings: BulkUploadWarning[]) => {
  // map of tree name to taxon ID.
  const taxonIds = (
    await TreeSpeciesResearch.findAll({
      where: { scientificName: { [Op.in]: trees } },
      attributes: ["taxonId", "scientificName"]
    })
  ).reduce(
    (acc, { taxonId, scientificName }) => ({
      ...acc,
      [scientificName]: taxonId
    }),
    {} as Dictionary<string>
  );

  // Check for any missing taxon IDs, and add a warning for the CSV rows that are missing it. Trees that
  // have no planting data in the CSV are not in rowsByTreeName, and don't get a warning.
  for (const [treeName, row] of rowsByTreeName) {
    if (taxonIds[treeName] == null) {
      warnings.push(
        new BulkUploadWarning(`Scientific name not found for tree species: ${treeName}`, "TAXON_ID_MISSING", {
          variables: { treeName },
          location: { row }
        })
      );
    }
  }

  return taxonIds;
};

const siteReportNamesById = async (
  task: Task,
  sites: string[],
  columnsBySiteName: Map<string, number>,
  warnings: BulkUploadWarning[]
) => {
  // map of site report id to site name.
  const siteIds = (
    await task.$get("siteReports", {
      attributes: ["id"],
      where: { "$site.name$": { [Op.in]: sites }, status: { [Op.notIn]: COMPLETE_REPORT_STATUSES } },
      include: [{ association: "site", attributes: ["name"], required: true }]
    })
  ).reduce(
    (acc, { id, site }) => ({
      ...acc,
      [id]: site?.name as string
    }),
    {} as Dictionary<string>
  );

  // check for any missing sites and add a warning. Sites that have no planting data in the CSV are not
  // in columnsBySiteName, and don't get a warning.
  for (const [site, col] of columnsBySiteName) {
    if (Object.values(siteIds).find(name => site === name) == null) {
      warnings.push(
        new BulkUploadWarning(`Site not found or report not editable: ${site}`, "SITE_NOT_FOUND", {
          variables: { site },
          location: { col }
        })
      );
    }
  }

  return siteIds;
};

const establishmentCollectionFromBulkCollection = (collection: BulkTreeCollection) =>
  ["anr", "replanting", "established"].includes(collection) ? "tree-planted" : collection;

@Injectable()
export class TreeService {
  constructor(
    private readonly localizationService: LocalizationService,
    private readonly csvExportService: CsvExportService
  ) {}

  async searchScientificNames(search: string) {
    const builder = new FuzzySearchQueryBuilder(TreeSpeciesResearch, "scientificName").attributes([
      "taxonId",
      "scientificName"
    ]);
    return (await builder.execute(search)).map(({ taxonId, scientificName }) => ({ taxonId, scientificName }));
  }

  async getEstablishmentTrees(
    entity: EstablishmentEntity,
    uuidOrId: string | number,
    collection?: BulkTreeCollection
  ): Promise<Dictionary<SpeciesDto[]>> {
    if (entity === "siteReports" || entity === "nurseryReports") {
      // For site and nursery reports, we fetch both the establishment species on the parent entity
      // and on the Project
      const parentModel = entity === "siteReports" ? Site : Nursery;
      const include = {
        model: parentModel,
        // This id isn't necessary for the data we want to fetch, but sequelize requires it for
        // the nested includes
        attributes: ["id"],
        include: [
          ...treeAssociations(
            parentModel,
            ["name", "collection", "taxonId"],
            collection == null ? undefined : { collection }
          ),
          {
            model: Project,
            // This id isn't necessary for the data we want to fetch, but sequelize requires it for
            // the nested includes
            attributes: ["id"],
            include: treeAssociations(
              Project,
              ["name", "collection", "taxonId"],
              collection == null ? undefined : { collection }
            )
          }
        ]
      };

      if (entity === "siteReports" && collection == null) {
        include.include.push({
          required: false,
          association: "seedsPlanted",
          attributes: ["name", "taxonId"],
          where: { hidden: false }
        });
      }

      const whereOptions = {
        where: isString(uuidOrId) ? { uuid: uuidOrId } : { id: uuidOrId },
        attributes: [],
        include: [include]
      };

      const report = await (entity === "siteReports"
        ? SiteReport.findOne(whereOptions)
        : NurseryReport.findOne(whereOptions));
      if (report == null) throw new NotFoundException();

      const parent = report instanceof SiteReport ? report.site : report.nursery;
      const trees = groupBy(
        flattenDeep([
          parentModel.TREE_ASSOCIATIONS.map(
            association =>
              (parent as unknown as undefined | { [association]: TreeSpecies[] | null })?.[association] ?? []
          ),
          Project.TREE_ASSOCIATIONS.map(
            association =>
              (parent?.project as unknown as undefined | { [association]: TreeSpecies[] | null })?.[association] ?? []
          )
        ]),
        "collection"
      ) as Dictionary<TreeSpecies[]>;

      const treeNames = uniqueTreeNames(trees);
      if (entity === "siteReports" && collection == null) {
        treeNames["seeds"] = uniq(
          ((parent as Site).seedsPlanted ?? []).map(({ name, taxonId }) => ({ name: name ?? "", taxonId }))
        );
      }
      return treeNames;
    } else if (["sites", "nurseries", "projectReports"].includes(entity)) {
      const include = [
        {
          model: Project,
          // This id isn't necessary for the data we want to fetch, but sequelize requires it for
          // the nested includes
          attributes: ["id"],
          include: treeAssociations(Project, ["name", "taxonId", "collection"])
        }
      ] as Includeable[];

      if (entity === "sites") {
        include.push({
          required: false,
          association: "seedsPlanted",
          attributes: ["name", "taxonId"],
          where: { hidden: false }
        });
      }

      const whereOptions = {
        where: isString(uuidOrId) ? { uuid: uuidOrId } : { id: uuidOrId },
        attributes: ["frameworkKey"],
        include
      };

      const entityModel = await (entity === "sites"
        ? Site.findOne(whereOptions)
        : entity === "nurseries"
          ? Nursery.findOne(whereOptions)
          : ProjectReport.findOne(whereOptions));
      if (entityModel == null) throw new NotFoundException();

      const uniqueTrees = uniqueTreeNames(
        groupBy(
          flatten(
            Project.TREE_ASSOCIATIONS.map(
              association =>
                (entityModel.project as unknown as undefined | { [association]: TreeSpecies[] | null })?.[
                  association
                ] ?? []
            )
          ),
          "collection"
        )
      );
      if (entity === "projectReports" && entityModel.frameworkKey === "ppc") {
        // For PPC Project reports, we have to pretend the establishment species are "nursery-seedling" because
        // that's the collection used at the report level, but "tree-planted" is used at the establishment level.
        // The FE depends on the collection returned here to match what's being used in the tree species input
        // or view table.
        return {
          ...omit(uniqueTrees, ["tree-planted"]),
          ["nursery-seedling"]: uniqueTrees["tree-planted"]
        };
      }

      if (entity === "sites") {
        uniqueTrees["seeds"] = uniq(
          ((entityModel as Site).seedsPlanted ?? []).map(({ name, taxonId }) => ({ name: name ?? "", taxonId }))
        );
      }

      return uniqueTrees;
    } else {
      throw new BadRequestException(`Entity type not supported: [${entity}]`);
    }
  }

  async getPreviousPlanting(
    entity: EstablishmentEntity,
    uuidOrId: string | number,
    collection?: BulkTreeCollection
  ): Promise<PlantingCountMap | undefined> {
    if (!isReport(entity)) return undefined;

    let model: TreeReportModelType;
    switch (entity) {
      case "projectReports":
        model = ProjectReport;
        break;

      case "siteReports":
        model = SiteReport;
        break;

      case "nurseryReports":
        model = NurseryReport;
        break;

      default:
        throw new BadRequestException();
    }

    // @ts-expect-error Can't narrow the union TreeReportModelType automatically
    const report: InstanceType<TreeReportModelType> = await model.findOne({
      where: isString(uuidOrId) ? { uuid: uuidOrId } : { id: uuidOrId },
      attributes: ["dueAt", model.PARENT_ID]
    });
    if (report == null) throw new NotFoundException();

    const treeAssociationWhere: WhereOptions = {
      amount: { [Op.gt]: 0 }
    };
    if (collection != null) treeAssociationWhere.collection = collection;
    const modelIncludes: Includeable[] = treeAssociations(
      model,
      ["taxonId", "name", "collection", "amount"],
      treeAssociationWhere
    );
    if (entity === "siteReports" && collection == null) {
      modelIncludes.push({
        required: false,
        association: "seedsPlanted",
        attributes: ["name", "taxonId", "amount"],
        where: { hidden: false, amount: { [Op.gt]: 0 } }
      });
    }

    // @ts-expect-error Can't narrow the union TreeReportModelType automatically
    const records: InstanceType<TreeReportModelType>[] = await model.findAll({
      attributes: [],
      where: {
        [model.PARENT_ID]: report[model.PARENT_ID as keyof Attributes<typeof report>],
        dueAt: { [Op.lt]: report.dueAt }
      },
      include: modelIncludes
    });

    const trees = groupBy(
      flattenDeep(
        records.map(record =>
          model.TREE_ASSOCIATIONS.map(
            association => (record as unknown as { [association]: TreeSpecies[] })[association]
          )
        )
      ),
      "collection"
    );

    const planting = countTreeCollection(trees);
    if (entity === "siteReports" && collection == null) {
      planting["seeds"] = countPlants(
        filter(flatten((records as SiteReport[]).map(({ seedsPlanted }) => seedsPlanted))) as Seeding[]
      );
    }

    return planting;
  }

  async getAssociatedReportCounts(entity: ReportCountEntity, uuid: string): Promise<PlantingCountMap> {
    const { TS, reportIds } = await this.getAssociatedReportTreeSpecies(entity, uuid);
    if (TS == null) return {};

    const planting = countTreeCollection(
      groupBy(
        await TS.findAll({
          raw: true,
          attributes: ["uuid", "name", "taxonId", "collection", [fn("SUM", col("amount")), "amount"]],
          group: ["taxonId", "name", "collection"]
        }),
        "collection"
      )
    );

    if (entity !== "nurseries") {
      planting["seeds"] = countPlants(await Seeding.visible().siteReports(reportIds).findAll());
    }

    if (entity === "projects") {
      const nurserySeedlings = await this.getProjectNurserySeedlingPlanting(uuid);
      if (!isEmpty(nurserySeedlings)) {
        planting["nursery-seedling"] = nurserySeedlings;
      }
    }

    return planting;
  }

  async getBulkImportCsv(task: Task, collection: BulkTreeCollection, response: Response) {
    const project = await task.$get("project", { attributes: ["id", "name"] });
    if (project == null) throw new BadRequestException("Task has no project");

    const fileName = normalizedFileName(
      await this.localizationService.localizeText(
        `Bulk Tree Import for {project} - {collection} - reporting task due {dueAt}`,
        UserContext.userLocale ?? "en-US",
        { project: project.name, collection, dueAt: task.dueAt == null ? null : isoForFilename(task.dueAt, true) }
      )
    );

    // map from site report id to site name so that if we have existing data to prefill, it's
    // mapped by a report ID.
    const siteReports = await task.$get("siteReports", {
      where: { status: { [Op.in]: [DRAFT, DUE] } },
      attributes: ["id"],
      include: [{ association: "site", attributes: ["id", "name"], required: true }]
    });
    const columns = siteReports.reduce(
      (columns, report) =>
        report.site?.name == null
          ? columns
          : {
              ...columns,
              [`report${report.id}`]: report.site.name
            },
      { treeSpecies: "Tree Species" } as Dictionary<string>
    );

    // Get all tree names from project establishment, site establishment and all reporting periods
    const distinctNameAlias: ProjectionAlias = [fn("DISTINCT", col("name")), "name"];
    const allReportingPeriodTrees = await TreeSpecies.visible()
      .siteReports(SiteReport.idsSubquery(Site.idsSubquery(project.id)))
      .collection(collection)
      .findAll({ attributes: [distinctNameAlias] });
    const establishmentCollection = establishmentCollectionFromBulkCollection(collection);
    const projectEstablishmentTrees = await TreeSpecies.visible()
      .for(project)
      .collection(establishmentCollection)
      .findAll({ attributes: ["name"] });
    const siteEstablishmentTrees = await TreeSpecies.visible()
      .for(siteReports.map(({ site }) => site).filter(isNotNull))
      .collection(establishmentCollection)
      .findAll({ attributes: [distinctNameAlias] });
    const treeNames = uniqBy(
      [...projectEstablishmentTrees, ...siteEstablishmentTrees, ...allReportingPeriodTrees],
      "name"
    )
      .map(({ name }) => name)
      .filter(isNotEmpty)
      .sort((first, second) => first.localeCompare(second, undefined, { caseFirst: "upper" }));

    const existingReportTrees = groupBy(
      await TreeSpecies.visible()
        .for(siteReports)
        .collection(collection)
        .findAll({ attributes: ["speciesableId", "name", "amount"] }),
      "speciesableId"
    );
    await this.csvExportService.writeCsv(fileName, response, columns, async addRow => {
      for (const name of treeNames) {
        const row: Dictionary<string | number | null> = { treeSpecies: name };
        for (const { id } of siteReports) {
          row[`report${id}`] = existingReportTrees[id]?.find(tree => tree.name === name)?.amount ?? null;
        }
        addRow(row);
      }
    });
  }

  async bulkImportTreeCsv(task: Task, collection: BulkTreeCollection, csv: Express.Multer.File) {
    const warnings: BulkUploadWarning[] = [];

    if (csv.mimetype !== "text/csv") {
      throw new TranslatableException("Uploaded file must be a CSV", "CSV_REQUIRED");
    }

    const treesToSync: Dictionary<{ name: string; amount: number }[]> = {};
    // The CSV position of the trees and sites that have planting data, for use in warnings.
    const rowsByTreeName = new Map<string, number>();
    const columnsBySiteName = new Map<string, number>();
    await parseCsvStream(Readable.from(csv.buffer), async (row, { rowNumber, columnNames }) => {
      const treeSpeciesName = row["Tree Species"];
      if (treeSpeciesName == null) {
        throw new TranslatableException("Tree Species column missing", "MISSING_CSV_COLUMN", {
          column: "Tree Species"
        });
      }

      if (treeSpeciesName === "") {
        if (!Object.values(row).some(hasPlantingData)) return;

        warnings.push(
          new BulkUploadWarning("Tree Species name missing", "TREE_NAME_MISSING", {
            location: { row: rowNumber }
          })
        );
        return;
      }

      Object.entries(row).forEach(([siteName, amountString]) => {
        if (siteName === "Tree Species" || isEmpty(amountString)) return;

        const hasData = hasPlantingData(amountString);
        // When a column name is repeated, the parser keeps the value from the last one.
        const column = columnNames.lastIndexOf(siteName) + 1;
        if (isEmpty(siteName)) {
          if (!hasData) return;

          // Only add this warning if it hasn't already been caught.
          if (warnings.find(({ code, location }) => location?.col === column && code === "SITE_NAME_MISSING") == null) {
            warnings.push(
              new BulkUploadWarning("Site name missing", "SITE_NAME_MISSING", { location: { col: column } })
            );
          }
          return;
        }

        const amount = hasData ? Number.parseInt(amountString) : 0;
        // Checking against the amount string catches decimal values because Number.parseInt("1.2") yields 1.
        if (hasData && (isNaN(amount) || amount < 0 || `${amount}` !== amountString)) {
          warnings.push(
            new BulkUploadWarning(`Amount value not supported: ${amountString}`, "AMOUNT_UNSUPPORTED", {
              location: { row: rowNumber, col: column },
              variables: { amountString }
            })
          );
          return;
        }

        // make sure the site is represented even if its trees all end up empty (in that case
        // we have to make sure there are no trees saved on the report in this collection)
        treesToSync[siteName] ??= [];
        if (amount > 0) {
          treesToSync[siteName].push({ name: treeSpeciesName, amount });
          if (!rowsByTreeName.has(treeSpeciesName)) rowsByTreeName.set(treeSpeciesName, rowNumber);
          columnsBySiteName.set(siteName, column);
        }
      });
    });

    // This is N+1 and could be pretty slow for a project with a lot of sites. However, this service
    // method is called rarely and in this case we're letting it slide.
    const establishmentCollection = establishmentCollectionFromBulkCollection(collection);
    const reportIdMap = await siteReportNamesById(task, Object.keys(treesToSync), columnsBySiteName, warnings);
    for (const reportId of Object.keys(reportIdMap).map(Number)) {
      const reportTrees = (treesToSync[reportIdMap[reportId]] ??= []);
      const establishmentTrees = (
        (await this.getEstablishmentTrees("siteReports", reportId, establishmentCollection))[establishmentCollection] ??
        []
      ).map(({ name }) => name);
      const previousReportTrees = Object.keys(
        (await this.getPreviousPlanting("siteReports", reportId, collection))?.[collection] ?? []
      );
      // Make sure that all of the trees that would be prepopulated in the FE exist in the resulting set
      for (const treeName of uniq([...establishmentTrees, ...previousReportTrees])) {
        if (reportTrees.find(({ name }) => name === treeName) == null) {
          reportTrees.push({ name: treeName, amount: 0 });
        }
      }
    }

    const treeNames = uniq(
      Object.values(treesToSync)
        .flat()
        .map(({ name }) => name)
    );
    const taxonIds = await taxonIdsByName(treeNames, rowsByTreeName, warnings);

    const siteReportIds = Object.keys(reportIdMap).map(id => Number.parseInt(id));
    if (siteReportIds.length > 0) {
      const existingTrees = groupBy(
        await TreeSpecies.collection(collection).siteReports(siteReportIds).findAll(),
        "speciesableId"
      );
      const affectedSiteReports = await SiteReport.findAll({
        where: { id: siteReportIds },
        attributes: ["id", "status", "answers", "frameworkKey"]
      });

      const linkedFieldKeys = Object.entries(LinkedFieldsConfiguration.siteReports.relations)
        .filter(([, relation]) => relation.resource === "treeSpecies" && relation.collection === collection)
        .map(([key]) => key);
      if (linkedFieldKeys.length !== 1) {
        throw new InternalServerErrorException("There should be exactly one linked field for trees per collection");
      }
      const question = await FormQuestion.forForm(Form.uuidFor(affectedSiteReports[0])).findOne({
        where: {
          linkedFieldKey: linkedFieldKeys[0],
          parentId: { [Op.ne]: null }
        },
        attributes: ["parentId", "showOnParentCondition"]
      });
      const bulkTrees: CreationAttributes<TreeSpecies>[] = [];
      const updatePromises: Promise<TreeSpecies>[] = [];
      const deletePromises: Promise<unknown>[] = [];
      await Promise.all(
        affectedSiteReports.map(async report => {
          // Make sure that none of the affected reports are left in the draft status
          if (report.status === DUE) report.status = DRAFT;

          // Make sure that if the tree species being modified has a parent conditional, that the
          // conditional is set such that the tree species table would show in the form.
          if (question != null) (report.answers ??= {})[question.parentId as string] = question.showOnParentCondition;

          const treeNames: string[] = [];
          for (const { name, amount } of treesToSync[reportIdMap[report.id]]) {
            treeNames.push(name);
            const existingTree = existingTrees[report.id]?.find(tree => tree.name === name);
            if (existingTree == null) {
              bulkTrees.push({
                speciesableId: report.id,
                speciesableType: SiteReport.LARAVEL_TYPE,
                name,
                taxonId: taxonIds[name],
                amount,
                collection
              });
            } else {
              if (amount !== existingTree.amount || existingTree.hidden) {
                updatePromises.push(existingTree.update({ amount, hidden: false }));
              }
            }
          }
          deletePromises.push(
            TreeSpecies.destroy({
              where: {
                speciesableType: SiteReport.LARAVEL_TYPE,
                speciesableId: report.id,
                collection,
                name: { [Op.notIn]: treeNames }
              }
            })
          );

          await report.save();
        })
      );

      await Promise.all(deletePromises);
      await Promise.all(updatePromises);
      await TreeSpecies.bulkCreate(bulkTrees);
    }

    // Sort warnings by row, or by column for the warnings that apply to a whole column.
    return orderBy(warnings, ({ location }) => location?.row ?? location?.col ?? -1);
  }

  private async getProjectNurserySeedlingPlanting(projectUuid: string): Promise<Dictionary<PlantingCountDto>> {
    const project = await Project.findOne({ where: { uuid: projectUuid }, attributes: ["id", "frameworkKey"] });
    if (project == null) return {};

    const TS = TreeSpecies.visible().collection("nursery-seedling");
    const aggregateAttributes = ["name", "taxonId", [fn("SUM", col("amount")), "amount"]] as const;

    if (project.frameworkKey === PPC) {
      const reportIds = ProjectReport.approvedIdsSubquery(project.id);
      return countPlants(
        (await TS.projectReports(reportIds).findAll({
          raw: true,
          attributes: [...aggregateAttributes],
          group: ["taxonId", "name"]
        })) as TreeSpecies[]
      );
    }

    if (FRAMEWORK_KEYS_TF.includes(project.frameworkKey as FrameworkKeyTF)) {
      const nurseryIds = Nursery.approvedIdsSubquery(project.id);
      const reportIds = NurseryReport.approvedIdsSubquery(nurseryIds);
      return countPlants(
        (await TS.nurseryReports(reportIds).findAll({
          raw: true,
          attributes: [...aggregateAttributes],
          group: ["taxonId", "name"]
        })) as TreeSpecies[]
      );
    }

    return {};
  }

  private async getAssociatedReportTreeSpecies(entity: ReportCountEntity, uuid: string) {
    const TS = TreeSpecies.visible();
    if (entity === "projects") {
      const project = await Project.findOne({ where: { uuid }, attributes: ["id"] });
      if (project == null) return {};
      const reportIds = SiteReport.approvedIdsSubquery(Site.approvedIdsSubquery(project.id));
      return { TS: TS.siteReports(reportIds), reportIds };
    } else if (entity === "sites") {
      const site = await Site.findOne({ where: { uuid }, attributes: ["id"] });
      if (site == null) return {};
      const reportIds = SiteReport.approvedIdsSubquery([site.id]);
      return { TS: TS.siteReports(reportIds), reportIds };
    } else if (entity === "projectReports") {
      const projectReport = await ProjectReport.findOne({ where: { uuid }, attributes: ["taskId"] });
      if (projectReport?.taskId == null) return {};

      const reportIds = SiteReport.approvedIdsForTaskSubquery(projectReport.taskId);
      return { TS: TS.siteReports(reportIds), reportIds };
    } else if (entity === "nurseries") {
      const nursery = await Nursery.findOne({ where: { uuid }, attributes: ["id"] });
      if (nursery == null) return {};
      const reportIds = NurseryReport.approvedIdsSubquery([nursery.id]);
      return { TS: TS.nurseryReports(reportIds), reportIds };
    } else {
      throw new BadRequestException(`Invalid entity type [${entity}]`);
    }
  }
}
