import { ApiProperty, IntersectionType } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsOptional,
  IsUUID,
  ValidateNested
} from "class-validator";
import {
  POLYGON_STATUSES,
  PolygonStatus,
  SITE_POLYGON_DISTRIBUTIONS,
  SITE_POLYGON_PRACTICES,
  SITE_POLYGON_SOURCES,
  SITE_POLYGON_SUBMISSION_CYCLES,
  SITE_POLYGON_TARGET_SYSTEMS
} from "@terramatch-microservices/database/constants";
import { TransformBooleanString } from "@terramatch-microservices/common/decorators/transform-boolean-string.decorator";
import { SITE_POLYGON_SEARCH_FIELDS, SitePolygonSearchField } from "./site-polygon-search-fields";
import { SitePolygonCalcAreaRangeDto } from "./site-polygon-calc-area-range.dto";

const PRACTICE_VALUES = [...SITE_POLYGON_PRACTICES];
const TARGET_SYS_VALUES = [...SITE_POLYGON_TARGET_SYSTEMS];
const DISTR_VALUES = [...SITE_POLYGON_DISTRIBUTIONS];
const SOURCE_VALUES = [...SITE_POLYGON_SOURCES];
const SUBMISSION_CYCLE_VALUES = [...SITE_POLYGON_SUBMISSION_CYCLES];

export class SitePolygonScopeAttributes {
  @ApiProperty({
    isArray: true,
    type: String,
    required: false,
    description: "All active polygons in these projects."
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID(undefined, { each: true })
  projectUuids?: string[];

  @ApiProperty({
    isArray: true,
    type: String,
    required: false,
    description: "All active polygons in these sites."
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID(undefined, { each: true })
  siteUuids?: string[];
}

export class SitePolygonFilterAttributes extends SitePolygonCalcAreaRangeDto {
  @ApiProperty({
    enum: POLYGON_STATUSES,
    isArray: true,
    required: false,
    description: "Filter results by polygon status"
  })
  @IsOptional()
  @IsArray()
  polygonStatus?: PolygonStatus[];

  @ApiProperty({
    isArray: true,
    type: String,
    required: false,
    description: "Filter results by validation status"
  })
  @IsOptional()
  @IsArray()
  validationStatus?: string[];

  @ApiProperty({
    required: false,
    type: String,
    format: "date",
    description: "Inclusive lower bound for plant start date (plantStart)"
  })
  @IsOptional()
  @IsDate()
  plantStartFrom?: Date;

  @ApiProperty({
    required: false,
    type: String,
    format: "date",
    description: "Inclusive upper bound for plant start date (plantStart)"
  })
  @IsOptional()
  @IsDate()
  plantStartTo?: Date;

  @ApiProperty({
    isArray: true,
    required: false,
    enum: SITE_POLYGON_PRACTICES,
    description: "Filter by restoration practice (any selected value matches)"
  })
  @IsOptional()
  @IsArray()
  @IsIn(PRACTICE_VALUES, { each: true })
  practice?: string[];

  @ApiProperty({
    isArray: true,
    required: false,
    enum: SITE_POLYGON_TARGET_SYSTEMS,
    description: "Filter by target land use / target system (any selected value matches)"
  })
  @IsOptional()
  @IsArray()
  @IsIn(TARGET_SYS_VALUES, { each: true })
  targetSys?: string[];

  @ApiProperty({
    isArray: true,
    required: false,
    enum: SITE_POLYGON_SUBMISSION_CYCLES,
    description: "Filter by submission cycle (any selected value matches)"
  })
  @IsOptional()
  @IsArray()
  @IsIn(SUBMISSION_CYCLE_VALUES, { each: true })
  submissionCycle?: string[];

  @ApiProperty({
    isArray: true,
    required: false,
    enum: SITE_POLYGON_DISTRIBUTIONS,
    description: "Filter by tree distribution (any selected value matches)"
  })
  @IsOptional()
  @IsArray()
  @IsIn(DISTR_VALUES, { each: true })
  distr?: string[];

  @ApiProperty({
    isArray: true,
    required: false,
    enum: SITE_POLYGON_SOURCES,
    description: "Filter by polygon source (any selected value matches)"
  })
  @IsOptional()
  @IsArray()
  @IsIn(SOURCE_VALUES, { each: true })
  source?: string[];

  @ApiProperty({
    required: false,
    default: false,
    type: "boolean",
    description: "Filter to polygons with a failed overlap validation."
  })
  @IsOptional()
  @IsBoolean()
  @TransformBooleanString()
  hasOverlap?: boolean;

  @ApiProperty({
    required: false,
    default: false,
    type: "boolean",
    description: "Filter to polygons linked to a disturbance (disturbance_id IS NOT NULL)."
  })
  @IsOptional()
  @IsBoolean()
  @TransformBooleanString()
  hasDisturbance?: boolean;

  @ApiProperty({ required: false })
  @IsOptional()
  search?: string;

  @ApiProperty({
    isArray: true,
    required: false,
    enum: SITE_POLYGON_SEARCH_FIELDS,
    description: "Select the fields used by search."
  })
  @IsOptional()
  @IsArray()
  @IsEnum(SITE_POLYGON_SEARCH_FIELDS, { each: true })
  searchFields?: SitePolygonSearchField[];
}

export class SitePolygonSelectionAttributes extends IntersectionType(
  SitePolygonScopeAttributes,
  SitePolygonFilterAttributes
) {
  @ApiProperty({
    isArray: true,
    type: String,
    required: false,
    description: "Site polygon UUIDs to leave out of the selection. Every version of these polygons is left out."
  })
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  excludeUuids?: string[];
}

const SITE_POLYGON_IDENTIFIER_EXAMPLE = [
  { type: "sitePolygons", id: "123e4567-e89b-12d3-a456-426614174000" },
  { type: "sitePolygons", id: "123e4567-e89b-12d3-a456-426614174001" }
];

export function SitePolygonListOrSelectionBodyDto<T>(DataDto: new () => T, { description }: { description: string }) {
  class ListOrSelectionBodyDto {
    @ApiProperty({
      description: `${description} Provide exactly one of data or selection.`,
      type: () => DataDto,
      isArray: true,
      required: false,
      example: SITE_POLYGON_IDENTIFIER_EXAMPLE
    })
    @IsOptional()
    @IsArray()
    @ArrayMinSize(1, { message: "At least one site polygon must be provided" })
    @ValidateNested({ each: true })
    @Type(() => DataDto)
    data?: T[];

    @ApiProperty({
      description:
        "Every polygon matching these filters, minus excludeUuids. Provide exactly one of data or selection.",
      type: () => SitePolygonSelectionAttributes,
      required: false
    })
    @IsOptional()
    @ValidateNested()
    @Type(() => SitePolygonSelectionAttributes)
    selection?: SitePolygonSelectionAttributes;
  }

  return ListOrSelectionBodyDto;
}
