import { ApiProperty } from "@nestjs/swagger";
import { CreateDataDto, JsonApiBodyDto } from "@terramatch-microservices/common/util/json-api-update-dto";
import { IsBoolean, IsNumber, IsOptional, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { ProfileImagePositionDto } from "@terramatch-microservices/common/dto/profile-image-position.dto";

export class MediaRequestAttributes {
  @IsBoolean()
  @ApiProperty({ description: "Whether the media is public" })
  isPublic: boolean;

  @IsNumber()
  @IsOptional()
  @ApiProperty({ type: Number, nullable: true, description: "The latitude of the media" })
  lat: number | null;

  @IsNumber()
  @IsOptional()
  @ApiProperty({ type: Number, nullable: true, description: "The longitude of the media" })
  lng: number | null;

  @IsNumber()
  @IsOptional()
  @ApiProperty({ type: Number, nullable: true, description: "The profile image scale" })
  profileImageScale: number | null;

  @IsBoolean()
  @IsOptional()
  @ApiProperty({ type: Boolean, nullable: true, description: "Whether the media is a cover" })
  isCover: boolean | null;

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

export class MediaRequestBody extends JsonApiBodyDto(
  class MediaRequestData extends CreateDataDto("media", MediaRequestAttributes) {}
) {}
