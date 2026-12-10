import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Logger,
  NotFoundException,
  Param,
  Put,
  Res,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { buildDeletedResponse, buildJsonApi, getDtoType } from "@terramatch-microservices/common/util";
import { ExceptionResponse, JsonApiResponse } from "@terramatch-microservices/common/decorators";
import { JsonApiDeletedResponse } from "@terramatch-microservices/common/decorators/json-api-response.decorator";
import { PolicyService } from "@terramatch-microservices/common";
import { AnrPlotGeometry, SitePolygon } from "@terramatch-microservices/database/entities";
import { GeometryFileProcessingService } from "./geometry-file-processing.service";
import { AnrPlotGeometryService } from "./anr-plot-geometry.service";
import { AnrPlotGeometryDto } from "./dto/anr-plot-geometry.dto";
import { GeoJsonExportDto } from "../geojson-export/dto/geojson-export.dto";
import { streamZip } from "@terramatch-microservices/common/util/zip-stream";
import { normalizedFileName } from "@terramatch-microservices/common/util/fileNames";
import { FeatureCollection } from "geojson";
import { Response } from "express";
import "multer";

const KML_CONTENT_TYPE = "application/vnd.google-earth.kml+xml";
const KMZ_CONTENT_TYPE = "application/vnd.google-earth.kmz";

// Matches the name the website has always given the GeoJSON plot download.
const setPlotDownloadHeaders = (
  response: Response,
  { polyName }: SitePolygon,
  contentType: string,
  extension: string
) => {
  const baseName = `${polyName ?? "polygon"}_anr_monitoring_plots`.toLowerCase().replace(/\s+/g, "_");
  const fileName = normalizedFileName(baseName, extension);
  response.set({
    "Content-Type": contentType,
    "Content-Disposition": `attachment; filename="${encodeURIComponent(fileName)}"`,
    "Access-Control-Expose-Headers": "Content-Disposition"
  });
};

@Controller("research/v3/sitePolygons/:sitePolygonUuid/plotGeometry")
export class AnrPlotGeometryController {
  private readonly logger = new Logger(AnrPlotGeometryController.name);

  constructor(
    private readonly anrPlotGeometryService: AnrPlotGeometryService,
    private readonly geometryFileProcessingService: GeometryFileProcessingService,
    private readonly policyService: PolicyService
  ) {}

  @Get()
  @ApiOperation({
    operationId: "getAnrPlotGeometry",
    summary: "Get ANR monitoring plot grid for a site polygon",
    description: `Returns the active GeoJSON FeatureCollection of ANR monitoring plots
      uploaded for the specified site polygon.`
  })
  @JsonApiResponse(AnrPlotGeometryDto)
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed." })
  @ExceptionResponse(NotFoundException, { description: "No plot geometry found for this polygon." })
  @ExceptionResponse(BadRequestException, { description: "Site polygon is not eligible for ANR monitoring plots." })
  async getPlotGeometry(@Param("sitePolygonUuid") sitePolygonUuid: string) {
    const { plot } = await this.requireReadablePlot(sitePolygonUuid);

    const document = buildJsonApi(AnrPlotGeometryDto);
    return document.addData(sitePolygonUuid, new AnrPlotGeometryDto(plot, sitePolygonUuid));
  }

  @Get("geojson")
  @ApiOperation({
    operationId: "getAnrPlotGeometryGeoJson",
    summary: "Download ANR monitoring plot grid as GeoJSON",
    description: `Returns the active ANR monitoring plot grid as a GeoJSON FeatureCollection
      for the specified site polygon. Reuses the standard GeoJsonExportDto shape,
      consistent with other geometry export endpoints.`
  })
  @JsonApiResponse(GeoJsonExportDto)
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed." })
  @ExceptionResponse(NotFoundException, { description: "No plot geometry found for this polygon." })
  @ExceptionResponse(BadRequestException, { description: "Site polygon is not eligible for ANR monitoring plots." })
  async getPlotGeometryGeoJson(@Param("sitePolygonUuid") sitePolygonUuid: string) {
    const { plot } = await this.requireReadablePlot(sitePolygonUuid);

    const featureCollection = plot.geojson as unknown as FeatureCollection;
    const document = buildJsonApi(GeoJsonExportDto);
    return document.addData(sitePolygonUuid, new GeoJsonExportDto(featureCollection));
  }

  @Get("kml")
  @ApiOperation({
    operationId: "getAnrPlotGeometryKml",
    summary: "Download ANR monitoring plot grid as KML",
    description: `Returns the active ANR monitoring plot grid for the specified site polygon
      as a KML file, converted from the stored GeoJSON. Each plot is a placemark named
      "Plot <plotId>", with its plot attributes kept as extended data.`
  })
  @ApiResponse({
    status: 200,
    description: "KML file content",
    content: { [KML_CONTENT_TYPE]: { schema: { type: "string" } } }
  })
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed." })
  @ExceptionResponse(NotFoundException, { description: "No plot geometry found for this polygon." })
  @ExceptionResponse(BadRequestException, { description: "Site polygon is not eligible for ANR monitoring plots." })
  async getPlotGeometryKml(@Param("sitePolygonUuid") sitePolygonUuid: string, @Res() response: Response) {
    const { sitePolygon, plot } = await this.requireReadablePlot(sitePolygonUuid);

    const kml = this.anrPlotGeometryService.buildPlotKml(plot);
    setPlotDownloadHeaders(response, sitePolygon, KML_CONTENT_TYPE, ".kml");
    response.send(kml);
  }

  @Get("kmz")
  @ApiOperation({
    operationId: "getAnrPlotGeometryKmz",
    summary: "Download ANR monitoring plot grid as KMZ",
    description: `Returns the active ANR monitoring plot grid for the specified site polygon
      as a KMZ file: the same KML as the kml endpoint, zipped as doc.kml.`
  })
  @ApiResponse({
    status: 200,
    description: "KMZ file content",
    content: { [KMZ_CONTENT_TYPE]: { schema: { type: "string", format: "binary" } } }
  })
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed." })
  @ExceptionResponse(NotFoundException, { description: "No plot geometry found for this polygon." })
  @ExceptionResponse(BadRequestException, { description: "Site polygon is not eligible for ANR monitoring plots." })
  async getPlotGeometryKmz(@Param("sitePolygonUuid") sitePolygonUuid: string, @Res() response: Response) {
    const { sitePolygon, plot } = await this.requireReadablePlot(sitePolygonUuid);

    const kml = this.anrPlotGeometryService.buildPlotKml(plot);
    setPlotDownloadHeaders(response, sitePolygon, KMZ_CONTENT_TYPE, ".kmz");
    await streamZip(response, async archive => {
      archive.append(kml, { name: "doc.kml" });
    });
  }

  @Put()
  @ApiOperation({
    operationId: "upsertAnrPlotGeometry",
    summary: "Upload or replace ANR monitoring plot grid for a site polygon",
    description: `Uploads a GeoJSON FeatureCollection as the ANR monitoring plot grid for
      the specified site polygon. If a plot already exists it is soft-deleted and replaced
      atomically. Supported formats: GeoJSON (.geojson), KML (.kml), Shapefile (.zip).
      Feature properties must use camelCase only: plotId, areaM2, and optionally select
      (snake_case or other keys are rejected).
      Admin only.`
  })
  @UseInterceptors(FileInterceptor("file"))
  @JsonApiResponse(AnrPlotGeometryDto)
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed or insufficient permissions." })
  @ExceptionResponse(NotFoundException, { description: "Site polygon not found." })
  @ExceptionResponse(BadRequestException, {
    description: "Invalid file format, no features found, or site polygon not eligible for ANR monitoring plots."
  })
  async upsertPlotGeometry(
    @Param("sitePolygonUuid") sitePolygonUuid: string,
    @UploadedFile() file: Express.Multer.File
  ) {
    const sitePolygon = await this.anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots(sitePolygonUuid);

    const existingPlot = await this.anrPlotGeometryService.getPlot(sitePolygon.id, ["id", "sitePolygonId"]);
    if (existingPlot != null) {
      await this.policyService.authorize("update", existingPlot);
    } else {
      await this.policyService.authorize(
        "create",
        AnrPlotGeometry.build({ sitePolygonId: sitePolygon.id, geojson: {} })
      );
    }

    const featureCollection = await this.geometryFileProcessingService.parseGeometryFile(file);

    const plot = await this.anrPlotGeometryService.upsertPlot(
      sitePolygon.id,
      featureCollection,
      this.policyService.userId as number
    );

    const document = buildJsonApi(AnrPlotGeometryDto);
    return document.addData(sitePolygonUuid, new AnrPlotGeometryDto(plot, sitePolygonUuid));
  }

  @Delete()
  @ApiOperation({
    operationId: "deleteAnrPlotGeometry",
    summary: "Delete ANR monitoring plot grid for a site polygon",
    description: `Soft-deletes the active ANR plot grid for the specified site polygon.
      The record is retained in history (deletedAt is set). Admin only.`
  })
  @JsonApiDeletedResponse([getDtoType(AnrPlotGeometryDto)], {
    description: "ANR plot geometry was soft-deleted"
  })
  @ExceptionResponse(UnauthorizedException, { description: "Authentication failed or insufficient permissions." })
  @ExceptionResponse(NotFoundException, { description: "No plot geometry found for this polygon." })
  @ExceptionResponse(BadRequestException, { description: "Site polygon is not eligible for ANR monitoring plots." })
  async deletePlotGeometry(@Param("sitePolygonUuid") sitePolygonUuid: string) {
    const sitePolygon = await this.anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots(sitePolygonUuid);

    const plot = await this.anrPlotGeometryService.requirePlot(sitePolygon.id);

    await this.policyService.authorize("delete", plot);

    await this.anrPlotGeometryService.deletePlot(sitePolygon.id);

    return buildDeletedResponse(getDtoType(AnrPlotGeometryDto), sitePolygonUuid);
  }

  private async requireReadablePlot(sitePolygonUuid: string) {
    const sitePolygon = await this.anrPlotGeometryService.requireSitePolygonEligibleForAnrPlots(sitePolygonUuid);

    const plot = await this.anrPlotGeometryService.requirePlot(sitePolygon.id);

    await this.policyService.authorize("read", plot);

    return { sitePolygon, plot };
  }
}
