import { ArrayMinSize, IsArray, IsEnum, IsIn, IsOptional, IsString, IsUUID } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";
import { JsonApiBodyDto, JsonApiDataDto } from "@terramatch-microservices/common/util/json-api-update-dto";
import { VALID_LOCALES, ValidLocale } from "@terramatch-microservices/database/constants/locale";
import { FRAMEWORK_KEYS } from "@terramatch-microservices/database/constants/framework";
import { ROLE_SLUGS } from "@terramatch-microservices/database/constants/permissions";
import { IsValidRoleCombination, ROLE_COMBINATION_DESCRIPTION } from "./is-valid-role-combination.decorator";
import { IsValidPassword, PASSWORD_REQUIREMENTS } from "./is-valid-password.decorator";

export class UserUpdateAttributes {
  @IsOptional()
  @IsUUID()
  @ApiProperty({
    description:
      "Organisation UUID if set to null (instead of simply being absent from the payload), the existing organisation association will be removed.",
    nullable: true,
    required: false,
    format: "uuid",
    type: String
  })
  organisationUuid?: string | null;

  @IsOptional()
  @IsString()
  @ApiProperty({ description: "First name", nullable: true, required: false, type: String })
  firstName?: string | null;

  @IsOptional()
  @IsString()
  @ApiProperty({ description: "Last name", nullable: true, required: false, type: String })
  lastName?: string | null;

  @IsOptional()
  @IsString()
  @ApiProperty({ description: "Email address", nullable: true, required: false, format: "email", type: String })
  emailAddress?: string | null;

  @IsOptional()
  @IsValidPassword()
  @ApiProperty({ description: `New password. Must contain ${PASSWORD_REQUIREMENTS}.`, required: false })
  password?: string;

  @IsOptional()
  @IsString()
  @ApiProperty({
    description: "The user's current password. Required when a user changes their own password.",
    required: false
  })
  currentPassword?: string;

  @IsOptional()
  @IsString()
  @ApiProperty({ description: "Job role", nullable: true, required: false, type: String })
  jobRole?: string | null;

  @IsOptional()
  @IsString()
  @ApiProperty({ description: "Phone number", nullable: true, required: false, type: String })
  phoneNumber?: string | null;

  @IsOptional()
  @IsString()
  @ApiProperty({ description: "Country", nullable: true, required: false, type: String })
  country?: string | null;

  @IsEnum(VALID_LOCALES)
  @ApiProperty({
    description: "New default locale for the given user",
    nullable: true,
    required: false,
    enum: VALID_LOCALES
  })
  @IsOptional()
  locale?: ValidLocale | null;

  @ApiProperty({
    description: `Replaces the user's full set of roles. ${ROLE_COMBINATION_DESCRIPTION}`,
    required: false,
    isArray: true,
    enum: ROLE_SLUGS
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(ROLE_SLUGS, { each: true })
  @IsValidRoleCombination()
  roles?: string[];

  @ApiProperty({ required: false, nullable: true, isArray: true, enum: FRAMEWORK_KEYS })
  @IsOptional()
  @IsArray()
  @IsIn(FRAMEWORK_KEYS, { each: true })
  directFrameworks?: string[] | null;
}

export class UserUpdateBody extends JsonApiBodyDto(
  class UserData extends JsonApiDataDto({ type: "users" }, UserUpdateAttributes) {}
) {}
