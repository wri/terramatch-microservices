import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UnauthorizedException
} from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { Response } from "express";
import { OrganisationCreateBody } from "./dto/organisation-create.dto";
import { OrganisationUpdateBody } from "./dto/organisation-update.dto";
import { ExceptionResponse, JsonApiResponse } from "@terramatch-microservices/common/decorators";
import { JsonApiDeletedResponse } from "@terramatch-microservices/common/decorators/json-api-response.decorator";
import {
  DelayedJobDto,
  OrganisationFullDto,
  OrganisationLightDto,
  UserDto
} from "@terramatch-microservices/common/dto";
import { PolicyService } from "@terramatch-microservices/common";
import { USER_ORG_RELATIONSHIP } from "../users/users.controller";
import { OrganisationCreationService } from "./organisation-creation.service";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import {
  buildDeletedResponse,
  buildJsonApi,
  getDtoType,
  getStableRequestQuery
} from "@terramatch-microservices/common/util";
import { Organisation } from "@terramatch-microservices/database/entities";
import { OrganisationIndexQueryDto } from "./dto/organisation-query.dto";
import { OrganisationShowQueryDto } from "./dto/organisation-show-query.dto";
import { OrganisationsService } from "./organisations.service";
import { FinancialIndicatorDto } from "@terramatch-microservices/common/dto/financial-indicator.dto";
import { MediaDto } from "@terramatch-microservices/common/dto/media.dto";
import { FundingTypeDto } from "@terramatch-microservices/common/dto/funding-type.dto";
import { FinancialReportLightDto } from "@terramatch-microservices/common/dto/financial-report.dto";
import { LeadershipDto } from "@terramatch-microservices/common/dto/leadership.dto";
import { OwnershipStakeDto } from "@terramatch-microservices/common/dto/ownership-stake.dto";
import { TreeSpeciesDto } from "@terramatch-microservices/common/dto/tree-species.dto";
import { TMLogger } from "@terramatch-microservices/common/util/tm-logger";
import {
  ORGANISATION_APPROVED,
  ProductEventService
} from "@terramatch-microservices/common/product-events/product-event.service";
import { OrganisationRejectedEmail } from "@terramatch-microservices/common/email/organisation-rejected.email";
import { FileDownloadDto } from "@terramatch-microservices/common/dto/file-download.dto";
import { DateTime } from "luxon";
import { CsvExportService } from "@terramatch-microservices/common/export/csv-export.service";
import { USER_SERVICE_EXPORT_QUEUE, UserServiceExportsProcessor } from "../exports/user-service-exports.processor";
import { UserContext } from "@terramatch-microservices/common/contexts/user.context";

@Controller("organisations/v3/organisations")
export class OrganisationsController {
  private readonly logger = new TMLogger(OrganisationsController.name);

  constructor(
    private readonly policyService: PolicyService,
    private readonly csvExportService: CsvExportService,
    private readonly organisationsService: OrganisationsService,
    private readonly organisationCreationService: OrganisationCreationService,
    @InjectQueue("email") private readonly emailQueue: Queue,
    @InjectQueue(USER_SERVICE_EXPORT_QUEUE) private readonly exportQueue: Queue,
    private readonly productEventService: ProductEventService
  ) {}

  @Get()
  @ApiOperation({ operationId: "organisationIndex" })
  @JsonApiResponse([
    { data: OrganisationLightDto, pagination: "number" },
    { data: OrganisationFullDto, pagination: "number" }
  ])
  @ExceptionResponse(UnauthorizedException, { description: "Organisation listing not allowed." })
  @ExceptionResponse(BadRequestException, { description: "Query params are invalid" })
  async index(@Query() query: OrganisationIndexQueryDto) {
    const { organisations, paginationTotal } = await this.organisationsService.findMany(query);

    if (organisations.length > 0) {
      const action = query.view === "public" ? "listing" : "read";
      await this.policyService.authorize(action, organisations);
    }

    const dtoType = query.lightResource === true ? OrganisationLightDto : OrganisationFullDto;
    const logos = await this.organisationsService.getLogos(organisations);

    return organisations.reduce(
      (document, org) => {
        const props = { logo: logos.get(org.id) ?? null };
        const dto =
          query.lightResource === true ? new OrganisationLightDto(org, props) : new OrganisationFullDto(org, props);
        return document.addData(org.uuid, dto).document;
      },
      buildJsonApi(dtoType, { forceDataArray: true }).addIndex({
        requestPath: `/organisations/v3/organisations${getStableRequestQuery(query)}`,
        total: paginationTotal,
        pageNumber: query.page?.number ?? 1
      })
    );
  }

  @Get("export")
  @ApiOperation({
    operationId: "organisationExportCsv",
    summary: "Export organisations as CSV"
  })
  @JsonApiResponse([FileDownloadDto, DelayedJobDto])
  @ExceptionResponse(UnauthorizedException, { description: "Organisation export not allowed." })
  async exportCsv() {
    await this.policyService.authorize("export", Organisation);

    const date = DateTime.now().toISODate();
    const fileName = `organisations - ${date}.csv`;
    if (await this.csvExportService.exportExists(fileName)) {
      return buildJsonApi(FileDownloadDto).addData(
        "organisationsExport",
        await this.csvExportService.generateExportDto(fileName)
      );
    }

    return UserServiceExportsProcessor.queueOrganisationExport(this.exportQueue, fileName);
  }

  @Get(":uuid/export")
  @ApiOperation({
    operationId: "organisationExport",
    summary: "Export a single organisation profile as CSV"
  })
  @ApiResponse({
    status: 200,
    description: "CSV file",
    content: { "text/csv": { schema: { type: "string" } } }
  })
  @ExceptionResponse(UnauthorizedException, {
    description: "Authentication failed, or resource unavailable to current user."
  })
  @ExceptionResponse(NotFoundException, { description: "Resource not found." })
  async exportOrganisation(@Param("uuid") uuid: string, @Res({ passthrough: true }) response: Response) {
    const organisation = await this.organisationsService.findOne(uuid);
    await this.policyService.authorize("read", organisation);

    await this.organisationsService.exportCsv(organisation, response);
  }

  @Get(":uuid")
  @ApiOperation({ operationId: "organisationShow", summary: "Get a single organisation by UUID" })
  @JsonApiResponse({
    data: OrganisationFullDto,
    included: [
      FinancialIndicatorDto,
      FinancialReportLightDto,
      MediaDto,
      FundingTypeDto,
      LeadershipDto,
      OwnershipStakeDto,
      TreeSpeciesDto
    ]
  })
  @ExceptionResponse(UnauthorizedException, {
    description: "Authentication failed, or resource unavailable to current user."
  })
  @ExceptionResponse(NotFoundException, { description: "Resource not found." })
  async show(@Param("uuid") uuid: string, @Query() query: OrganisationShowQueryDto) {
    const organisation = await this.organisationsService.findOne(uuid);
    await this.policyService.authorize("read", organisation);

    const document = buildJsonApi(OrganisationFullDto).addData(
      organisation.uuid,
      await this.organisationsService.getFullDto(organisation)
    ).document;

    await this.organisationsService.processSideloads(document, organisation, query);

    return document;
  }

  @Patch(":uuid")
  @ApiOperation({
    operationId: "organisationUpdate",
    summary: "Update organisation fields directly"
  })
  @JsonApiResponse({ data: OrganisationFullDto })
  @ExceptionResponse(UnauthorizedException, {
    description: "Authentication failed, or resource unavailable to current user."
  })
  @ExceptionResponse(NotFoundException, { description: "Resource not found." })
  @ExceptionResponse(BadRequestException, { description: "Request params are malformed." })
  async update(@Param("uuid") uuid: string, @Body() updatePayload: OrganisationUpdateBody) {
    if (uuid !== updatePayload.data.id) {
      throw new BadRequestException("Entity id in path and payload do not match");
    }

    const organisation = await this.organisationsService.findOne(uuid);

    const newStatus = updatePayload.data.attributes.status;
    const isStatusChange = newStatus === "approved" || newStatus === "rejected";
    const oldStatus = organisation.status;

    if (isStatusChange) {
      await this.policyService.authorize("approveReject", organisation);
    } else {
      await this.policyService.authorize("update", organisation);
    }

    await this.organisationsService.update(organisation, updatePayload.data.attributes);

    if (isStatusChange && oldStatus !== newStatus) {
      const userId = UserContext.authenticatedUserId;
      if (userId != null) {
        try {
          if (newStatus === "approved") {
            await this.productEventService.notify(ORGANISATION_APPROVED, organisation);
          } else if (newStatus === "rejected") {
            await new OrganisationRejectedEmail({
              organisationId: organisation.id,
              rejectedByUserId: userId
            }).sendLater(this.emailQueue);
            this.logger.log(`Queued organisation rejected email for organisation ${organisation.id}`);
          }
        } catch (error) {
          this.logger.error(
            `Failed to queue organisation ${newStatus} email for organisation ${organisation.id}`,
            error
          );
        }
      }
    }

    return buildJsonApi(OrganisationFullDto).addData(
      organisation.uuid,
      await this.organisationsService.getFullDto(organisation)
    ).document;
  }

  @Delete(":uuid")
  @ApiOperation({
    operationId: "organisationDelete",
    summary: "Soft delete organisation resource by UUID"
  })
  @JsonApiDeletedResponse(getDtoType(OrganisationFullDto), {
    description: "Associated organisation was deleted"
  })
  @ExceptionResponse(UnauthorizedException, {
    description: "Authentication failed, or resource unavailable to current user."
  })
  @ExceptionResponse(NotFoundException, { description: "Resource not found." })
  async delete(@Param("uuid") uuid: string) {
    const organisation = await this.organisationsService.findOne(uuid);
    await this.policyService.authorize("delete", organisation);
    await this.organisationsService.delete(organisation);
    return buildDeletedResponse(getDtoType(OrganisationFullDto), organisation.uuid);
  }

  @Post()
  @ApiOperation({
    operationId: "organisationCreation",
    description: "Create an organisation. Pending status creates the first user and onboarding records."
  })
  @JsonApiResponse({
    data: OrganisationLightDto,
    included: [{ type: UserDto, relationships: [USER_ORG_RELATIONSHIP] }]
  })
  @ExceptionResponse(UnauthorizedException, { description: "Organisation creation not allowed." })
  @ExceptionResponse(BadRequestException, { description: "One or more attributes are invalid or missing." })
  async create(@Body() payload: OrganisationCreateBody) {
    await this.policyService.authorize("create", Organisation);

    const { user, organisation } = await this.organisationCreationService.createOrganisation(payload.data.attributes);

    const document = buildJsonApi(OrganisationLightDto);
    // A newly created organisation can't have a logo yet.
    const orgResource = document.addData(organisation.uuid, new OrganisationLightDto(organisation, { logo: null }));
    if (user != null) {
      // The user is created along with the organisation, so it can't have a profile image yet.
      const userResource = document.addData(
        user.uuid ?? "no-uuid",
        new UserDto(user, user.frameworks ?? [], await user.myFrameworks(), null)
      );
      userResource.relateTo("org", orgResource, { meta: { userStatus: "na" } });
    }
    return document;
  }
}
