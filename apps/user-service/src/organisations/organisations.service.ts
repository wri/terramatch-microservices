import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Response } from "express";
import { kebabCase } from "lodash";
import {
  FinancialIndicator,
  FinancialReport,
  FundingType,
  Leadership,
  Media,
  Organisation,
  OrganisationJoinRequest,
  OwnershipStake,
  Project,
  TreeSpecies,
  User
} from "@terramatch-microservices/database/entities";
import { OrganisationIndexQueryDto } from "./dto/organisation-query.dto";
import { OrganisationShowQueryDto } from "./dto/organisation-show-query.dto";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import { Op } from "sequelize";
import { OrganisationUpdateAttributes } from "./dto/organisation-update.dto";
import { PolicyService } from "@terramatch-microservices/common";
import { APPROVED } from "@terramatch-microservices/database/constants/status";
import { MediaService } from "@terramatch-microservices/common/media/media.service";
import { DocumentBuilder } from "@terramatch-microservices/common/util";
import { FinancialIndicatorDto } from "@terramatch-microservices/common/dto/financial-indicator.dto";
import { MediaDto } from "@terramatch-microservices/common/dto/media.dto";
import { FundingTypeDto } from "@terramatch-microservices/common/dto/funding-type.dto";
import { FinancialReportLightDto } from "@terramatch-microservices/common/dto/financial-report.dto";
import { LeadershipDto } from "@terramatch-microservices/common/dto/leadership.dto";
import { OwnershipStakeDto } from "@terramatch-microservices/common/dto/ownership-stake.dto";
import { TreeSpeciesDto } from "@terramatch-microservices/common/dto/tree-species.dto";
import { UserContext } from "@terramatch-microservices/common/contexts/user.context";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { ORGANISATION_CSV_COLUMNS } from "../exports/user-service-exports.processor";
import { OrganisationFullDto } from "@terramatch-microservices/common/dto";

@Injectable()
export class OrganisationsService {
  constructor(
    private readonly policyService: PolicyService,
    private readonly mediaService: MediaService,
    private readonly csvExportService: CsvExportService
  ) {}

  /** The full DTO of a single organisation, with the number of its projects. */
  async getFullDto(organisation: Organisation) {
    const totalProjects = await Project.count({ where: { organisationId: organisation.id } });
    const logo = (await this.getLogos([organisation])).get(organisation.id) ?? null;
    return new OrganisationFullDto(organisation, { totalProjects, logo });
  }

  /** The logo of each of the given organisations, keyed by organisation id. */
  getLogos(organisations: Organisation[]) {
    return this.mediaService.getLatestEmbeddedMedia(organisations, Organisation.MEDIA.logo.dbCollection);
  }

  async findMany(query: OrganisationIndexQueryDto) {
    const builder = PaginatedQueryBuilder.forNumberPage(Organisation, query.page);
    await this.applyOrganisationIndexClauses(builder, query);
    return {
      organisations: await builder.execute(),
      paginationTotal: await builder.paginationTotal()
    };
  }

  private async applyOrganisationIndexClauses(
    builder: PaginatedQueryBuilder<Organisation>,
    query: OrganisationIndexQueryDto
  ) {
    const hasFrameworkPermission = this.policyService.permissions.find(p => p.startsWith("framework-")) != null;

    if (query.view === "public") {
      builder.where({
        status: APPROVED,
        private: false,
        isTest: false
      });

      if (query.sort?.field == null) {
        builder.order([["name", "ASC"]]);
      }
    } else if (!hasFrameworkPermission) {
      const userId = UserContext.authenticatedUserId;
      if (userId == null) {
        throw new BadRequestException("User ID is required");
      }
      const orgUuid = await User.orgUuid(userId);
      const user = await User.findOne({
        where: { id: userId },
        attributes: ["id"]
      });
      if (user != null) {
        const projects = await user.$get("projects", { attributes: ["id", "organisationId"] });
        const projectOrgIds = projects
          .map(({ organisationId }) => organisationId)
          .filter((id): id is number => id != null);

        if (orgUuid != null || projectOrgIds.length > 0) {
          const conditions: Array<{ uuid?: string; id?: { [Op.in]: number[] } }> = [];
          if (orgUuid != null) {
            conditions.push({ uuid: orgUuid });
          }
          if (projectOrgIds.length > 0) {
            conditions.push({ id: { [Op.in]: projectOrgIds } });
          }
          builder.where({ [Op.or]: conditions });
        } else {
          builder.where({ id: { [Op.in]: [] } });
        }
      }
    }

    if (query.fundingProgrammeUuid != null) {
      builder.where({
        uuid: { [Op.in]: Organisation.uuidForFundingProgramme(query.fundingProgrammeUuid) }
      });
    }

    if (query.search != null) {
      builder.where({ name: { [Op.like]: `%${query.search}%` } });
    }

    if (query.status != null && query.view !== "public") {
      builder.where({ status: query.status });
    }

    if (query.type != null) {
      builder.where({ type: query.type });
    }

    if (query.hqCountry != null) {
      builder.where({ hqCountry: query.hqCountry });
    }

    if (query.sort?.field != null) {
      const sortField = query.sort.field.startsWith("-") ? query.sort.field.substring(1) : query.sort.field;
      const direction = query.sort.field.startsWith("-") ? "DESC" : (query.sort.direction ?? "ASC");

      const fieldMap: Record<string, string> = {
        created_at: "createdAt",
        trees_grown_total: "treesGrownTotal"
      };

      const entityField = fieldMap[sortField] ?? sortField;
      const validSortFields = ["createdAt", "name", "status", "type", "treesGrownTotal"];

      if (validSortFields.includes(entityField)) {
        builder.order([[entityField, direction]]);
      } else if (entityField !== "id") {
        throw new BadRequestException(`Invalid sort field: ${query.sort.field}`);
      }
    } else if (query.view !== "public") {
      builder.order([["createdAt", "DESC"]]);
    }
  }

  async exportCsv(organisation: Organisation, response: Response) {
    const media = await Media.for(organisation).findAll();
    const additional = media.reduce(
      (acc, item) => ({ ...acc, [item.collectionName]: this.mediaService.getUrl(item) }),
      {}
    );
    const fileName = `${kebabCase(organisation.name ?? "organisation")}-profile.csv`;

    await this.csvExportService.writeCsv(fileName, response, ORGANISATION_CSV_COLUMNS, async addRow => {
      addRow(organisation, additional);
    });
  }

  async findOne(uuid: string): Promise<Organisation> {
    const organisation = await Organisation.findOne({ where: { uuid } });
    if (organisation == null) {
      throw new NotFoundException(`Organisation with UUID ${uuid} not found`);
    }
    return organisation;
  }

  async update(organisation: Organisation, attributes: OrganisationUpdateAttributes): Promise<Organisation> {
    for (const [key, value] of Object.entries(attributes)) {
      if (value !== undefined) {
        (organisation as Organisation & Record<string, unknown>)[key] = value;
      }
    }

    await organisation.save();
    return organisation;
  }

  async delete(organisation: Organisation): Promise<void> {
    await User.update({ organisationId: null }, { where: { organisationId: organisation.id } });
    await OrganisationJoinRequest.destroy({ where: { organisationId: organisation.id } });

    await organisation.destroy();
  }

  async processSideloads(
    document: DocumentBuilder,
    organisation: Organisation,
    query: OrganisationShowQueryDto
  ): Promise<void> {
    if (query.sideloads == null || query.sideloads.length === 0) {
      return;
    }

    if (query.sideloads.includes("financialCollection")) {
      const financialIndicators = await FinancialIndicator.organisation(organisation.id).findAll();

      if (financialIndicators.length > 0) {
        const mediaCollection = await Media.for(financialIndicators).findAll({
          where: { collectionName: "documentation" }
        });

        const mediaByIndicatorId = mediaCollection.reduce(
          (acc, media) => {
            if (acc[media.modelId] == null) {
              acc[media.modelId] = [];
            }
            acc[media.modelId].push(media);
            return acc;
          },
          {} as Record<number, Media[]>
        );

        for (const indicator of financialIndicators) {
          const indicatorMedia = mediaByIndicatorId[indicator.id] ?? [];
          const mediaDtos =
            indicatorMedia.length > 0 ? indicatorMedia.map(media => this.mediaService.embeddedMediaDto(media)) : null;

          const indicatorDto = new FinancialIndicatorDto(indicator, {
            entityType: "financialIndicators" as const,
            entityUuid: indicator.uuid,
            documentation: mediaDtos
          });
          Object.assign(indicatorDto, { organisationUuid: organisation.uuid });
          document.addData(indicator.uuid, indicatorDto);
        }
      }
    }

    if (query.sideloads.includes("financialReport")) {
      const financialReports = await FinancialReport.organisation(organisation.id).findAll();

      if (financialReports.length > 0) {
        for (const report of financialReports) {
          const dto = new FinancialReportLightDto(report, {
            entityType: "financialReports" as const,
            entityUuid: report.uuid
          });
          dto.organisationUuid = organisation.uuid;
          document.addData(report.uuid, dto);
        }
      }
    }

    if (query.sideloads.includes("media")) {
      const allMedia = await Media.for(organisation).findAll();

      if (allMedia.length > 0) {
        for (const media of allMedia) {
          document.addData(
            media.uuid,
            new MediaDto(media, {
              entityType: "organisations" as const,
              entityUuid: organisation.uuid,
              url: this.mediaService.getUrl(media),
              thumbUrl: this.mediaService.getUrl(media, "thumbnail")
            })
          );
        }
      }
    }

    if (query.sideloads.includes("fundingTypes")) {
      const fundingTypes = await FundingType.organisation(organisation.uuid).findAll();

      if (fundingTypes.length > 0) {
        for (const fundingType of fundingTypes) {
          document.addData(
            fundingType.uuid,
            new FundingTypeDto(fundingType, {
              // @ts-expect-error - fundingTypes is not in AssociationEntityType but is valid for JSON:API
              entityType: "fundingTypes" as const,
              entityUuid: fundingType.uuid
            })
          );
        }
      }
    }

    if (query.sideloads.includes("leadership")) {
      const leaderships = await Leadership.organisation(organisation.id).findAll();

      if (leaderships.length > 0) {
        for (const leadership of leaderships) {
          document.addData(
            leadership.uuid,
            new LeadershipDto(leadership, {
              entityType: "organisations" as const,
              entityUuid: organisation.uuid
            })
          );
        }
      }
    }

    if (query.sideloads.includes("ownershipStakes")) {
      const ownershipStakes = await OwnershipStake.organisation(organisation.uuid).findAll();

      if (ownershipStakes.length > 0) {
        for (const ownershipStake of ownershipStakes) {
          document.addData(
            ownershipStake.uuid,
            new OwnershipStakeDto(ownershipStake, {
              entityType: "organisations" as const,
              entityUuid: organisation.uuid
            })
          );
        }
      }
    }

    if (query.sideloads.includes("treeSpeciesHistorical")) {
      const treeSpecies = await TreeSpecies.for(organisation).collection("historical-tree-species").findAll();

      if (treeSpecies.length > 0) {
        for (const species of treeSpecies) {
          document.addData(
            species.uuid,
            new TreeSpeciesDto(species, {
              entityType: "organisations" as const,
              entityUuid: organisation.uuid
            })
          );
        }
      }
    }
  }
}
