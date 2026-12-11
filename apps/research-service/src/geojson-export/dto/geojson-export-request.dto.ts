import { ApiProperty, IntersectionType } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMinSize, IsArray, IsBoolean, IsEnum, IsIn, IsOptional, IsUUID, ValidateNested } from "class-validator";
import { CreateDataDto, JsonApiBodyDto } from "@terramatch-microservices/common/util/json-api-update-dto";
import { TransformBooleanString } from "@terramatch-microservices/common/decorators/transform-boolean-string.decorator";
import { SITE_POLYGON_SORT_FIELDS, SitePolygonSortField } from "../../site-polygons/site-polygon-sort";
import {
  SitePolygonFilterAttributes,
  SitePolygonScopeAttributes
} from "../../site-polygons/dto/site-polygon-filter-attributes.dto";

export const SITE_POLYGON_EXPORT_FORMATS = ["geojson", "csv"] as const;
export type SitePolygonExportFormat = (typeof SITE_POLYGON_EXPORT_FORMATS)[number];

// The table sort, as the index endpoints take it. Exports without a sort are ordered by id.
export class GeoJsonExportSort {
  @ApiProperty({
    required: false,
    enum: SITE_POLYGON_SORT_FIELDS,
    description: "Field to sort by. practice/distr use joined-code sort keys."
  })
  @IsOptional()
  @IsIn([...SITE_POLYGON_SORT_FIELDS])
  field?: SitePolygonSortField;

  @ApiProperty({ required: false, enum: ["ASC", "DESC"], default: "ASC" })
  @IsOptional()
  @IsEnum(["ASC", "DESC"])
  direction?: "ASC" | "DESC";
}

// The scope and table filters, validated the same way as the index endpoints so an export matches what the table shows.
export class GeoJsonExportAttributes extends IntersectionType(SitePolygonScopeAttributes, SitePolygonFilterAttributes) {
  @ApiProperty({
    required: false,
    type: GeoJsonExportSort,
    description: "Sort the rows the way the table is sorted."
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => GeoJsonExportSort)
  sort?: GeoJsonExportSort;

  @ApiProperty({
    enum: SITE_POLYGON_EXPORT_FORMATS,
    required: false,
    default: "geojson",
    description: "File format of the export. Defaults to GeoJSON."
  })
  @IsOptional()
  @IsIn(SITE_POLYGON_EXPORT_FORMATS)
  format?: SitePolygonExportFormat;

  @ApiProperty({
    isArray: true,
    type: String,
    required: false,
    description: "Export these active polygons (polygon geometry UUIDs, as used by geojson?uuid=)."
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID(undefined, { each: true })
  polygonUuids?: string[];

  @ApiProperty({
    required: false,
    default: false,
    type: "boolean",
    description: "Soft-deleted polygons for the scope. Only applies to site or project scopes."
  })
  @IsOptional()
  @IsBoolean()
  @TransformBooleanString()
  deletedOnly?: boolean;
}

export class GeoJsonExportBodyDto extends JsonApiBodyDto(
  class GeoJsonExportData extends CreateDataDto("geojsonExports", GeoJsonExportAttributes) {}
) {}
