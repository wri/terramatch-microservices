import { ApiProperty } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsArray, ArrayMinSize, IsIn, IsOptional, ValidateNested } from "class-validator";
import { VALIDATION_TYPES, ValidationType } from "@terramatch-microservices/database/constants";
import { CreateDataDto, JsonApiBodyDto } from "@terramatch-microservices/common/util/json-api-update-dto";
import { SitePolygonSelectionAttributes } from "../../site-polygons/dto/site-polygon-filter-attributes.dto";

export class ValidationRequestAttributes {
  @ApiProperty({
    description: "Array of polygon UUIDs to validate. Provide exactly one of polygonUuids or selection.",
    example: ["7631be34-bbe0-4e1e-b4fe-592677dc4b50", "d6502d4c-dfd6-461e-af62-21a0ec2f3e65"],
    isArray: true,
    type: String,
    required: false
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  polygonUuids?: string[];

  @ApiProperty({
    description:
      "Validate every polygon matching these filters, minus excludeUuids. Provide exactly one of polygonUuids or selection.",
    type: () => SitePolygonSelectionAttributes,
    required: false
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SitePolygonSelectionAttributes)
  selection?: SitePolygonSelectionAttributes;

  @ApiProperty({
    enum: VALIDATION_TYPES,
    isArray: true,
    required: false,
    description: "Array of validation types to run. If not provided or empty, all validation types will be run."
  })
  @IsOptional()
  @IsArray()
  @IsIn(VALIDATION_TYPES, { each: true })
  validationTypes?: ValidationType[];
}

export class ValidationRequestBody extends JsonApiBodyDto(
  class ValidationRequestData extends CreateDataDto("validations", ValidationRequestAttributes) {}
) {}
