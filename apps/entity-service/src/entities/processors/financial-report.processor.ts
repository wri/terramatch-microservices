import {
  FinancialIndicator,
  FinancialReport,
  FundingType,
  Media,
  User
} from "@terramatch-microservices/database/entities";
import { formFrameworkKey } from "./form-framework-key";
import { ExportAllOptions, FuzzySearchMatch, matchingFuzzyNames, ReportProcessor } from "./entity-processor";
import { escapeLikeTerm, FUZZY_SEARCH_LIMIT } from "@terramatch-microservices/common/util/fuzzy-search-query.builder";
import { EntityQueryDto } from "../dto/entity-query.dto";
import { BadRequestException, InternalServerErrorException, NotFoundException } from "@nestjs/common";
import { FinancialReportFullDto, FinancialReportLightDto } from "../dto/financial-report.dto";
import { FundingTypeDto } from "@terramatch-microservices/common/dto/funding-type.dto";
import { FinancialIndicatorDto } from "@terramatch-microservices/common/dto/financial-indicator.dto";
import { col, fn, Op, WhereOptions } from "sequelize";
import { ReportUpdateAttributes } from "../dto/entity-update.dto";
import { Dictionary } from "lodash";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { Archiver } from "archiver";
import { Response } from "express";
import { normalizedFileName, timestampFileName } from "@terramatch-microservices/common/util/fileNames";
import { monitoredOrganisationIds } from "@terramatch-microservices/common/policies/financial-report.policy";

const SIMPLE_FILTERS: (keyof EntityQueryDto)[] = ["status", "organisationUuid", "updateRequestStatus", "frameworkKey"];

const ASSOCIATION_FIELD_MAP = {
  organisationUuid: "$organisation.uuid$"
};

const ADMIN_CSV_COLUMNS: Dictionary<string> = {
  id: "ID",
  uuid: "UUID",
  organisationId: "Organisation ID",
  organisationName: "Organisation Name",
  status: "Status",
  yearOfReport: "Year of Report",
  submittedAt: "Submitted At",
  createdAt: "Created At",
  updatedAt: "Updated At"
};

const PD_CSV_COLUMNS: Dictionary<string> = {
  organisationName: "Organisation Name",
  status: "Status",
  yearOfReport: "Year of Report",
  submittedAt: "Submitted At",
  createdAt: "Created At",
  updatedAt: "Updated At"
};

const CSV_EXPORT_INCLUDES = [
  {
    association: "organisation",
    attributes: ["uuid", "name"]
  }
];

export class FinancialReportProcessor extends ReportProcessor<
  FinancialReport,
  FinancialReportLightDto,
  FinancialReportFullDto,
  ReportUpdateAttributes
> {
  readonly LIGHT_DTO = FinancialReportLightDto;
  readonly FULL_DTO = FinancialReportFullDto;

  async fuzzySearchMatches(search: string, projectUuid?: string): Promise<FuzzySearchMatch[]> {
    // Financial reports belong to an organisation, not a project, so a project scope matches none.
    if (projectUuid != null) return [];

    const access = await this.fuzzySearchAccessWhere();
    // Matches the same fields as the index search: the report's title and its organisation.
    const term = `%${escapeLikeTerm(search)}%`;
    const reports = await FinancialReport.findAll({
      where: {
        [Op.and]: [
          ...(access == null ? [] : [access]),
          {
            [Op.or]: [{ title: { [Op.like]: term } }, { "$organisation.name$": { [Op.like]: term } }]
          }
        ]
      },
      attributes: ["uuid", "title"],
      include: [{ association: "organisation", attributes: ["uuid", "name"] }],
      order: [
        [fn("length", col("FinancialReport.title")), "ASC"],
        [col("FinancialReport.title"), "ASC"]
      ],
      limit: FUZZY_SEARCH_LIMIT
    });
    return matchingFuzzyNames(
      search,
      reports.flatMap(report => [{ uuid: report.uuid, name: report.title }, report.organisation])
    );
  }

  /** Limits a fuzzy search to the organisations the current user may read, the same rules the index uses. */
  private async fuzzySearchAccessWhere(): Promise<WhereOptions<FinancialReport> | undefined> {
    const userId = this.entitiesService.userId;
    if (userId == null) return undefined;
    const permissions = this.entitiesService.permissions;
    const user = await User.findOne({
      where: { id: userId },
      attributes: ["organisationId", "roles"],
      include: [
        {
          association: "projects",
          attributes: ["organisationId"],
          through: { attributes: ["isManaging"] }
        }
      ]
    });

    const organisationIds: number[] = [];
    if (permissions?.includes("projects-manage")) {
      for (const { organisationId } of user?.projects ?? []) {
        if (organisationId != null) organisationIds.push(organisationId);
      }
    }
    if (user?.roles.includes("project-manager") === true && user.organisationId != null) {
      organisationIds.push(user.organisationId as number);
    }
    organisationIds.push(...monitoredOrganisationIds(user));
    if (organisationIds.length === 0) return undefined;
    if (user?.organisationId != null) organisationIds.push(user.organisationId);
    return { organisationId: { [Op.in]: organisationIds } };
  }

  async findOne(uuid: string) {
    return await FinancialReport.findOne({
      where: { uuid },
      include: [
        {
          association: "organisation",
          attributes: ["id", "uuid", "name", "type", "status"]
        },
        {
          association: "financialIndicators",
          attributes: ["id", "uuid", "collection", "description", "amount", "exchangeRate", "year"]
        },
        { association: "createdByUser", attributes: ["id", "uuid", "firstName", "lastName"] }
      ]
    });
  }

  async findMany(query: EntityQueryDto) {
    const builder = await this.entitiesService.buildQuery(FinancialReport, query, [
      { association: "organisation", attributes: ["uuid", "name", "type"] }
    ]);

    const userId = this.entitiesService.userId;
    const permissions = this.entitiesService.permissions;
    if (userId != null) {
      const user = await User.findOne({
        where: { id: userId },
        attributes: ["organisationId", "roles"],
        include: [
          {
            association: "projects",
            attributes: ["organisationId"],
            through: { attributes: ["isManaging"] }
          }
        ]
      });

      const organisationIds: number[] = [];
      if (permissions?.includes("projects-manage")) {
        const projectsOrganisationIds = [...((user?.projects ?? []).map(({ organisationId }) => organisationId) ?? [])];
        if (projectsOrganisationIds.length > 0) {
          organisationIds.push(...projectsOrganisationIds.filter((id): id is number => id !== null));
        }
      }
      if (user?.roles.includes("project-manager") === true && user.organisationId != null) {
        organisationIds.push(user.organisationId as number);
      }
      organisationIds.push(...monitoredOrganisationIds(user));
      // Organisation members can always read their own organisation's financial reports, even when they are on
      // none of its projects.
      if (organisationIds.length > 0 && user?.organisationId != null) {
        organisationIds.push(user.organisationId);
      }
      if (organisationIds.length > 0) {
        builder.where({ organisationId: { [Op.in]: organisationIds } });
      }
    }

    if (query.sort?.field != null) {
      if (
        ["createdAt", "updatedAt", "submittedAt", "dueAt", "status", "updateRequestStatus", "yearOfReport"].includes(
          query.sort.field
        )
      ) {
        builder.order([[query.sort.field, query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field === "organisationName") {
        builder.order([["organisation", "name", query.sort.direction ?? "ASC"]]);
      } else if (query.sort.field !== "id") {
        throw new BadRequestException(`Invalid sort field: ${query.sort.field}`);
      }
    }

    SIMPLE_FILTERS.forEach(term => {
      const field = ASSOCIATION_FIELD_MAP[term as keyof typeof ASSOCIATION_FIELD_MAP] ?? term;
      if (query[term] != null) {
        builder.where({ [field]: query[term] });
      }
    });

    if (query.search != null) {
      builder.where({
        [Op.or]: [
          { "$organisation.name$": { [Op.like]: `%${query.search}%` } },
          { title: { [Op.like]: `%${query.search}%` } }
        ]
      });
    }

    return { models: await builder.execute(), paginationTotal: await builder.paginationTotal() };
  }

  async getFullDto(financialReport: FinancialReport) {
    const fundingTypes = await this.getFundingTypes(financialReport);
    const financialIndicatorsWithMedia = await this.getFinancialIndicatorsWithMedia(financialReport);
    const reportTitle = await this.getReportTitle(financialReport);
    const dto = new FinancialReportFullDto(financialReport, {
      analyticsFrameworkKey: financialReport.frameworkKey ?? (await formFrameworkKey(financialReport)),
      ...(await this.getFeedback(financialReport)),
      fundingTypes,
      financialCollection: financialIndicatorsWithMedia,
      reportTitle
    });

    await this.entitiesService.removeHiddenValues(financialReport, dto);

    return { id: financialReport.uuid, dto };
  }

  async getLightDto(financialReport: FinancialReport) {
    return { id: financialReport.uuid, dto: new FinancialReportLightDto(financialReport, {}) };
  }

  async export(uuid: string, target: Response | Archiver) {
    const report = await FinancialReport.findOne({ where: { uuid }, include: CSV_EXPORT_INCLUDES });
    if (report == null) throw new NotFoundException();
    if (report.frameworkKey == null) throw new InternalServerErrorException("Cannot export without a framework key");

    const reportLabel = await this.entitiesService.localizeText("Financial Report");
    const fileName = timestampFileName(`${report.organisationName} - ${reportLabel}`);
    await this.entitiesService.entityExport("financialReports", PD_CSV_COLUMNS, [report], {
      frameworkKey: report.frameworkKey,
      fileName,
      target,
      ability: "read"
    });
  }

  async exportAll({ target, frameworkKey, uuids, fileNamePrefix }: ExportAllOptions = {}) {
    if (uuids != null && uuids.length > 0) {
      const reports = await FinancialReport.findAll({
        where: { uuid: { [Op.in]: uuids } },
        include: CSV_EXPORT_INCLUDES
      });
      if (reports.length === 0) return;
      await this.entitiesService.authorize("read", reports);
      frameworkKey ??= reports.find(report => report.frameworkKey != null)?.frameworkKey ?? undefined;
      if (frameworkKey == null) throw new InternalServerErrorException("Framework key not found");
      const reportsLabel = await this.entitiesService.localizeText("financial reports");
      await this.entitiesService.entityExport("financialReports", PD_CSV_COLUMNS, reports, {
        frameworkKey,
        fileName: fileNamePrefix == null ? undefined : normalizedFileName(`${fileNamePrefix} - ${reportsLabel}`),
        target,
        ability: "read"
      });
      return;
    }

    if (target == null) throw new InternalServerErrorException("Target is required for financial report export");
    if (frameworkKey == null) throw new BadRequestException("Framework key is required");

    const builder = new PaginatedQueryBuilder(FinancialReport, 10, CSV_EXPORT_INCLUDES).where({
      "$organisation.is_test$": false,
      frameworkKey
    });
    await this.entitiesService.entityExport("financialReports", ADMIN_CSV_COLUMNS, builder, {
      target,
      frameworkKey,
      ability: "export"
    });
  }

  protected async getFundingTypes(financialReport: FinancialReport) {
    const fundingTypes = await FundingType.financialReport(financialReport.id).findAll({
      include: [
        {
          association: "organisation",
          attributes: ["id", "uuid", "name"]
        }
      ]
    });
    return fundingTypes.map(
      ft =>
        new FundingTypeDto(ft, {
          entityType: "financialReports" as const,
          entityUuid: financialReport.uuid
        })
    );
  }

  protected async getFinancialIndicatorsWithMedia(financialReport: FinancialReport) {
    const financialIndicators = await FinancialIndicator.financialReport(financialReport.id).findAll();

    return Promise.all(
      financialIndicators.map(async fi => {
        const mediaCollection = await Media.for(fi).findAll({ where: { collectionName: "documentation" } });

        return new FinancialIndicatorDto(fi, {
          entityType: "financialIndicators" as const,
          entityUuid: fi.uuid,
          documentation:
            mediaCollection.length === 0
              ? null
              : mediaCollection.map(media => this.entitiesService.embeddedMediaDto(media))
        });
      })
    );
  }

  protected async getReportTitle(financialReport: FinancialReport) {
    return await this.getReportTitleBase(
      financialReport.dueAt,
      financialReport.title ?? (await this.entitiesService.localizeText("Financial Report")),
      financialReport.frameworkKey ?? undefined
    );
  }
}
