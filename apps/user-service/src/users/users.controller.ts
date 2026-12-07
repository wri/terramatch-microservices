import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UnauthorizedException,
  ValidationPipe
} from "@nestjs/common";
import { Organisation, OrganisationJoinRequest, User } from "@terramatch-microservices/database/entities";
import { PolicyService } from "@terramatch-microservices/common";
import { ApiExtraModels, ApiOperation, ApiParam } from "@nestjs/swagger";
import { Roles } from "./dto/roles.dto";
import { Frameworks } from "./dto/frameworks.dto";
import {
  OrganisationLightDto,
  UserDto,
  UserMonitoringPartnerProjectLightDto
} from "@terramatch-microservices/common/dto";
import { SingleResourceDto } from "@terramatch-microservices/common/dto/single-resource.dto";
import { ExceptionResponse, JsonApiResponse } from "@terramatch-microservices/common/decorators";
import { JsonApiDeletedResponse } from "@terramatch-microservices/common/decorators/json-api-response.decorator";
import {
  buildDeletedResponse,
  buildJsonApi,
  DocumentBuilder,
  getDtoType,
  getStableRequestQuery
} from "@terramatch-microservices/common/util";
import { UserUpdateBody } from "./dto/user-update.dto";
import { AuthOptional } from "@terramatch-microservices/common/guards";
import { UserCreateBaseBody } from "./dto/user-create.dto";
import { UserCreationService } from "./user-creation.service";
import { UserQueryDto } from "./dto/user-query.dto";
import { UsersService } from "./users.service";
import { OrganisationsService } from "../organisations/organisations.service";
import { SendLoginDetailsResponseDto } from "../auth/dto/verification-user-response.dto";
import { SendLoginDetailsRequestDto } from "../auth/dto/send-login-details.dto";
import { populateDto } from "@terramatch-microservices/common/dto/json-api-attributes";
import { UserContext } from "@terramatch-microservices/common/contexts/user.context";
import { xor } from "lodash";
import { UserTaskDto } from "@terramatch-microservices/common/dto/user-task.dto";
import { NotificationDto } from "@terramatch-microservices/common/dto/notification.dto";
import {
  APPROVED,
  ORGANISATION_MEMBERSHIP_STATUSES,
  PENDING
} from "@terramatch-microservices/database/constants/status";

export const USER_ORG_RELATIONSHIP = {
  name: "org",
  type: OrganisationLightDto,
  meta: {
    userStatus: {
      type: "string",
      enum: [...ORGANISATION_MEMBERSHIP_STATUSES, "na"]
    }
  }
};

const USER_RESPONSE_SHAPE = {
  data: {
    type: UserDto,
    relationships: [USER_ORG_RELATIONSHIP]
  },
  included: [OrganisationLightDto]
};

// Attributes that control what a user has access to; changing them requires the "updateAccess" policy action.
const ACCESS_ATTRIBUTES = ["directFrameworks", "organisationUuid"] as const;

// Rejects any attribute not declared on the update DTO so that a client can't set fields it doesn't own.
export const UPDATE_VALIDATION_PIPE = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true, exposeDefaultValues: true }
});

@ApiExtraModels(UserTaskDto, NotificationDto, Roles, Frameworks)
@Controller("users/v3/users")
export class UsersController {
  constructor(
    private readonly policyService: PolicyService,
    private readonly userCreationService: UserCreationService,
    private readonly usersService: UsersService,
    private readonly organisationsService: OrganisationsService
  ) {}

  @Get()
  @ApiOperation({ operationId: "userIndex", description: "Fetch a paginated list of users" })
  @JsonApiResponse([{ data: UserDto, pagination: "number" }])
  @ExceptionResponse(UnauthorizedException, { description: "Authorization failed" })
  async userIndex(@Query() query: UserQueryDto) {
    const { users, paginationTotal } = await this.usersService.findMany(query);
    if (users.length > 0) {
      await this.policyService.authorize("read", users);
    }

    const document = buildJsonApi(UserDto, { forceDataArray: true }).addIndex({
      requestPath: `/users/v3/users${getStableRequestQuery(query)}`,
      total: paginationTotal,
      pageNumber: query.page?.number ?? 1
    });

    await this.usersService.addUsersToDocument(document, users);
    return document;
  }

  @Get(":uuid")
  @ApiOperation({ operationId: "usersFind", description: "Fetch a user by UUID, or with the 'me' identifier" })
  @ApiParam({ name: "uuid", example: "me", description: 'A valid user UUID or "me"' })
  @JsonApiResponse(USER_RESPONSE_SHAPE)
  @ExceptionResponse(UnauthorizedException, { description: "Authorization failed" })
  @ExceptionResponse(NotFoundException, { description: "User with that UUID not found" })
  async findOne(@Param("uuid") pathId: string) {
    const userWhere = pathId === "me" ? { id: UserContext.authenticatedUserId } : { uuid: pathId };
    const user = await User.findOne({
      include: ["organisation", "frameworks"],
      where: userWhere
    });
    if (user == null) throw new NotFoundException();

    await this.policyService.authorize("read", user);

    return await this.addUserResource(buildJsonApi(UserDto), user);
  }

  @Patch(":uuid")
  @ApiOperation({ operationId: "userUpdate", description: "Update a user by UUID" })
  @ApiParam({ name: "uuid", description: "A valid user uuid" })
  @JsonApiResponse(USER_RESPONSE_SHAPE)
  @ExceptionResponse(UnauthorizedException, { description: "Authorization failed" })
  @ExceptionResponse(NotFoundException, { description: "User with that ID not found" })
  @ExceptionResponse(BadRequestException, { description: "Something is malformed about the request" })
  async update(@Param("uuid") uuid: string, @Body(UPDATE_VALIDATION_PIPE) updatePayload: UserUpdateBody) {
    if (uuid !== updatePayload.data.id) {
      throw new BadRequestException("Path uuid and payload id do not match");
    }

    const user = await User.findOne({
      include: ["organisation", "frameworks"],
      where: { uuid }
    });
    if (user == null) throw new NotFoundException();

    await this.policyService.authorize("update", user);
    const { attributes } = updatePayload.data;
    // An explicit null is a change (e.g. clearing the organisation), so only absent attributes are skipped.
    if (ACCESS_ATTRIBUTES.some(key => attributes[key] !== undefined)) {
      await this.policyService.authorize("updateAccess", user);
    }
    // The admin edit form always sends the user's current roles, so only an actual change requires "updateRoles".
    if (attributes.roles != null && xor(attributes.roles, user.roles).length > 0) {
      await this.policyService.authorize("updateRoles", user);
    }

    const updatedUser = await this.usersService.update(user, attributes);

    return await this.addUserResource(buildJsonApi(UserDto), updatedUser as User);
  }

  @Delete(":uuid")
  @ApiOperation({ operationId: "userDelete", summary: "Delete a user by UUID" })
  @JsonApiDeletedResponse(getDtoType(UserDto), { description: "User was deleted" })
  @ExceptionResponse(NotFoundException, { description: "User with that UUID not found" })
  @ExceptionResponse(UnauthorizedException, { description: "User is not authorized to delete this user" })
  async delete(@Param() { uuid }: SingleResourceDto) {
    const user = await User.findOne({ where: { uuid }, attributes: ["id", "uuid"] });
    if (user == null) throw new NotFoundException();

    await this.policyService.authorize("delete", user);

    await this.usersService.delete(user);

    return buildDeletedResponse(getDtoType(UserDto), uuid);
  }

  @Post()
  @AuthOptional
  @ApiOperation({
    operationId: "userCreation",
    description: "Create a new user"
  })
  @JsonApiResponse(USER_RESPONSE_SHAPE)
  @ExceptionResponse(UnauthorizedException, { description: "user creation failed." })
  async create(@Body() payload: UserCreateBaseBody) {
    const isAuthenticated = UserContext.authenticatedUserId != null;
    if (isAuthenticated) {
      await this.policyService.authorize("create", User);
    }
    const user = await this.userCreationService.createNewUser(isAuthenticated, payload.data.attributes);
    return await this.addUserResource(buildJsonApi(UserDto), user);
  }
  @Patch("verifyUser/:uuid")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: "userVerify",
    description: "Verify a user's email by UUID (admin or self)."
  })
  @ApiParam({ name: "uuid", description: "User UUID" })
  @JsonApiResponse(USER_RESPONSE_SHAPE)
  @ExceptionResponse(UnauthorizedException, { description: "Not authorized" })
  @ExceptionResponse(NotFoundException, { description: "No user found" })
  async verifyUser(@Param("uuid") uuid: string) {
    const user = await User.findOne({
      include: ["organisation", "frameworks"],
      where: { uuid }
    });
    if (user == null) throw new NotFoundException("No user found.");

    await this.policyService.authorize("verify", user);

    if (user.emailAddressVerifiedAt == null) {
      user.emailAddressVerifiedAt = new Date();
      await user.save();
    }

    return await this.addUserResource(buildJsonApi(UserDto), user);
  }

  private async addUserResource(document: DocumentBuilder, user: User) {
    const monitoringByUser = await this.usersService.getMonitoringPartnerProjectsByUserIds([user.id]);
    const monitoringPartnerProjects = (monitoringByUser[user.id] ?? []).map(
      project => new UserMonitoringPartnerProjectLightDto(project)
    );

    const profileImage = (await this.usersService.getProfileImages([user])).get(user.id) ?? null;
    const userResource = document.addData(
      user.uuid ?? "no-uuid",
      new UserDto(user, user.frameworks ?? [], await user.myFrameworks(), profileImage, monitoringPartnerProjects)
    );

    const organisation = await user.loadOrganisation();
    if (organisation != null) {
      const orgResource = document.addData(organisation.uuid, await this.getOrganisationDto(organisation));
      userResource.relateTo("org", orgResource, { meta: { userStatus: APPROVED } });
    } else {
      // Users without an organisation are shown the status of their latest request to join one.
      const joinRequest = await OrganisationJoinRequest.findOne({
        where: { userId: user.id, status: PENDING },
        order: [["id", "DESC"]],
        include: [{ association: "organisation" }]
      });
      if (joinRequest?.organisation != null) {
        const orgResource = document.addData(
          joinRequest.organisation.uuid,
          await this.getOrganisationDto(joinRequest.organisation)
        );
        userResource.relateTo("org", orgResource, { meta: { userStatus: PENDING } });
      }
    }

    return document;
  }

  private async getOrganisationDto(organisation: Organisation) {
    const logo = (await this.organisationsService.getLogos([organisation])).get(organisation.id) ?? null;
    return new OrganisationLightDto(organisation, { logo });
  }

  @Post("sendLoginDetails")
  @ApiOperation({
    operationId: "sendLoginDetails",
    description: "Send login details to a user by email address"
  })
  @JsonApiResponse(SendLoginDetailsResponseDto, { status: HttpStatus.OK })
  @ExceptionResponse(BadRequestException, { description: "Invalid request" })
  async sendLoginDetails(@Body() payload: SendLoginDetailsRequestDto) {
    const { emailAddress } = payload.data.attributes;
    await this.usersService.sendLoginDetails(emailAddress);
    return buildJsonApi(SendLoginDetailsResponseDto).addData(
      emailAddress,
      populateDto(new SendLoginDetailsResponseDto(), { success: true })
    );
  }
}
