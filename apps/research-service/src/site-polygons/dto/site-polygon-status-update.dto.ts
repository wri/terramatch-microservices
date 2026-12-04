import { ApiProperty } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMinSize, Equals, IsArray, IsOptional, IsString, IsUUID, ValidateNested } from "class-validator";
import { SitePolygonSelectionAttributes } from "./site-polygon-filter-attributes.dto";

export class SitePolygonStatusUpdate {
  @Equals("sitePolygons")
  @ApiProperty({ enum: ["sitePolygons"] })
  type: string;

  @IsUUID()
  @ApiProperty({ format: "uuid" })
  id: string;
}

export class SitePolygonStatusBulkUpdateBodyDto {
  @ApiProperty({
    description: "Site polygons to update. Provide exactly one of data or selection.",
    type: () => SitePolygonStatusUpdate,
    isArray: true,
    required: false,
    example: [{ id: "123e4567-e89b-12d3-a456-426614174000" }, { id: "123e4567-e89b-12d3-a456-426614174001" }]
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: "At least one site polygon must be provided" })
  @ValidateNested({ each: true })
  @Type(() => SitePolygonStatusUpdate)
  data?: SitePolygonStatusUpdate[];

  @ApiProperty({
    description: `Every polygon matching these filters, minus excludeUuids. Provide exactly one of data or selection.
      Polygons that are not eligible for the requested status are skipped.`,
    type: () => SitePolygonSelectionAttributes,
    required: false
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SitePolygonSelectionAttributes)
  selection?: SitePolygonSelectionAttributes;

  @IsOptional()
  @IsString()
  @ApiProperty({ description: "Comment for the status update", required: false, type: String })
  comment?: string;
}
