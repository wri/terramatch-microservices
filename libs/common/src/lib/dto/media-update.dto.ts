import { ApiProperty } from "@nestjs/swagger";
import { JsonApiBodyDto, JsonApiDataDto } from "../util/json-api-update-dto";
import { IsBoolean, IsNumber, IsOptional, IsString, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { ProfileImagePositionDto } from "./profile-image-position.dto";

export class MediaUpdateAttributes {
  @IsOptional()
  @IsString()
  @ApiProperty({
    description: "The name of the media",
    required: false
  })
  name?: string;

  @IsOptional()
  @IsString()
  @ApiProperty({
    description: "The title of the media",
    required: false
  })
  title?: string;

  @IsOptional()
  @IsString()
  @ApiProperty({
    description: "The description of the media",
    required: false
  })
  description?: string;

  @IsOptional()
  @IsString()
  @ApiProperty({
    description: "The photographer of the media",
    required: false
  })
  photographer?: string;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description: "The public status of the media",
    required: false
  })
  isPublic?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description: "The cover of the project",
    required: false
  })
  isCover?: boolean;

  @IsNumber()
  @IsOptional()
  @ApiProperty({ type: Number, nullable: true, description: "The profile image scale" })
  profileImageScale: number | null;

  @ValidateNested()
  @Type(() => ProfileImagePositionDto)
  @IsOptional()
  @ApiProperty({
    type: ProfileImagePositionDto,
    required: false,
    nullable: true,
    description: "The profile image position"
  })
  profileImagePosition?: ProfileImagePositionDto | null;
}

export class MediaUpdateBody extends JsonApiBodyDto(
  class MediaData extends JsonApiDataDto({ type: "media" }, MediaUpdateAttributes) {}
) {}
