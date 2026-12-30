import { ApiProperty } from "@nestjs/swagger";
import { Equals, IsOptional, IsString, IsUUID } from "class-validator";
import { SitePolygonListOrSelectionBodyDto } from "./site-polygon-filter-attributes.dto";

export class SitePolygonStatusUpdate {
  @Equals("sitePolygons")
  @ApiProperty({ enum: ["sitePolygons"] })
  type: string;

  @IsUUID()
  @ApiProperty({ format: "uuid" })
  id: string;
}

export class SitePolygonStatusBulkUpdateBodyDto extends SitePolygonListOrSelectionBodyDto(SitePolygonStatusUpdate, {
  description: "Site polygons to update. With a selection, polygons not eligible for the status are skipped."
}) {
  @IsOptional()
  @IsString()
  @ApiProperty({ description: "Comment for the status update", required: false, type: String })
  comment?: string;
}
