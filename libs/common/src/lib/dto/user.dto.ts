/* istanbul ignore file */
import { ApiProperty } from "@nestjs/swagger";
import { JsonApiDto } from "../decorators";
import { populateDto } from "./json-api-attributes";
import { Framework, Project, User } from "@terramatch-microservices/database/entities";
import { HybridSupportDto } from "./hybrid-support.dto";
import { EmbeddedMediaDto } from "./media.dto";

class UserFramework {
  @ApiProperty({ example: "TerraFund Non-Profits" })
  name: string;

  @ApiProperty({ example: "terrafund-non-profits" })
  slug: string;
}

export class UserMonitoringPartnerProjectLightDto extends HybridSupportDto {
  constructor(project: Project) {
    super();
    populateDto<UserMonitoringPartnerProjectLightDto, Project>(this, project, { lightResource: true });
  }

  @ApiProperty({ format: "uuid" })
  uuid: string;

  @ApiProperty({ nullable: true, type: String })
  name: string | null;
}

@JsonApiDto({ type: "users" })
export class UserDto {
  constructor(
    user: User,
    directFrameworks: Framework[],
    frameworks: Framework[],
    profileImage: EmbeddedMediaDto | null,
    monitoringPartnerProjects: UserMonitoringPartnerProjectLightDto[] = []
  ) {
    populateDto<UserDto, Omit<User, "uuid" | "frameworks">>(this, user, {
      uuid: user.uuid ?? "",
      organisationName: user.organisation?.name ?? null,
      organisationUuid: user.organisation?.uuid ?? null,
      frameworks: (frameworks ?? [])
        .filter(({ slug }) => slug != null)
        .map(({ name, slug }) => ({ name, slug })) as UserFramework[],
      directFrameworks: (directFrameworks ?? [])
        .filter(({ slug }) => slug != null)
        .map(({ name, slug }) => ({ name, slug })) as UserFramework[],
      monitoringPartnerProjects,
      profileImage,
      canLogIn: user.password != null
    });
  }

  @ApiProperty()
  uuid: string;

  @ApiProperty({ nullable: true, type: String })
  firstName: string | null;

  @ApiProperty({ nullable: true, type: String })
  lastName: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: "Currently just calculated by appending lastName to firstName."
  })
  fullName: string | null;

  @ApiProperty({ isArray: true, type: String })
  roles: string[];

  @ApiProperty({ example: "person@foocorp.net" })
  emailAddress: string;

  @ApiProperty({ nullable: true, type: Date })
  emailAddressVerifiedAt: Date | null;

  @ApiProperty({ nullable: true, type: String })
  phoneNumber: string | null;

  @ApiProperty({ nullable: true, type: String, description: "Name of the user's primary organisation, if any." })
  organisationName: string | null;

  @ApiProperty({ nullable: true, type: String, description: "UUID of the user's primary organisation, if any." })
  organisationUuid: string | null;

  @ApiProperty({ type: Date })
  createdAt: Date;

  @ApiProperty({ nullable: true, type: Date })
  lastLoggedInAt: Date | null;

  @ApiProperty({ nullable: true, type: String })
  jobRole: string | null;

  @ApiProperty({ nullable: true, type: String })
  country: string | null;

  @ApiProperty({ nullable: true, type: String })
  locale: string | null;

  @ApiProperty({ type: () => UserFramework, isArray: true })
  frameworks: UserFramework[];

  @ApiProperty({ type: () => UserFramework, isArray: true })
  directFrameworks: UserFramework[];

  @ApiProperty({ type: () => UserMonitoringPartnerProjectLightDto, isArray: true })
  monitoringPartnerProjects: UserMonitoringPartnerProjectLightDto[];

  @ApiProperty({ type: () => EmbeddedMediaDto, nullable: true })
  profileImage: EmbeddedMediaDto | null;

  @ApiProperty({ type: Boolean })
  canLogIn: boolean;
}
