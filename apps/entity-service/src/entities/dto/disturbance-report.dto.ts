import { JsonApiDto } from "@terramatch-microservices/common/decorators";
import { EntityDto } from "./entity.dto";
import { DisturbanceReport } from "@terramatch-microservices/database/entities";
import { populateDto } from "@terramatch-microservices/common/dto/json-api-attributes";
import { ApiProperty } from "@nestjs/swagger";
import { HybridSupportProps } from "@terramatch-microservices/common/dto/hybrid-support.dto";
import { DisturbanceReportEntryDto } from "@terramatch-microservices/common/dto/disturbance-report-entry.dto";
import { MediaDto } from "@terramatch-microservices/common/dto/media.dto";
import {
  ENTITY_STATUSES,
  EntityStatus,
  UPDATE_REQUEST_STATUSES,
  UpdateRequestStatus
} from "@terramatch-microservices/database/constants/status";

@JsonApiDto({ type: "disturbanceReports" })
export class DisturbanceReportLightDto extends EntityDto {
  constructor(
    disturbanceReport?: DisturbanceReport,
    props?: HybridSupportProps<DisturbanceReportLightDto, Omit<DisturbanceReport, "entries">>
  ) {
    super();
    if (disturbanceReport != null && props != null) {
      populateDto<DisturbanceReportLightDto, DisturbanceReport>(this, disturbanceReport, {
        lightResource: true,
        ...props
      });
    }
  }

  @ApiProperty({
    description: "Entity status for this disturbance report",
    enum: ENTITY_STATUSES
  })
  status: EntityStatus;

  @ApiProperty({
    nullable: true,
    description: "Update request status for this disturbance report",
    enum: UPDATE_REQUEST_STATUSES
  })
  updateRequestStatus: UpdateRequestStatus | null;

  @ApiProperty({ nullable: true, type: String, description: "The associated project name" })
  projectName: string | null;

  @ApiProperty({ nullable: true, type: String, description: "The associated project uuid" })
  projectUuid: string | null;

  @ApiProperty({ nullable: true, type: String, description: "The associated organisation name" })
  organisationName: string | null;

  @ApiProperty({ nullable: true, type: String, description: "The associated organisation uuid" })
  organisationUuid: string | null;

  @ApiProperty({ nullable: true, type: String })
  intensity: string | null;

  @ApiProperty({ nullable: true, type: String })
  createdByFirstName: string | null;

  @ApiProperty({ nullable: true, type: String })
  createdByLastName: string | null;

  @ApiProperty({ nullable: true, type: String })
  frameworkKey: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ nullable: true, type: DisturbanceReportEntryDto, isArray: true })
  entries: DisturbanceReportEntryDto[] | null;

  @ApiProperty({ type: Number })
  reportId: number;

  @ApiProperty({ nullable: true, type: Date })
  disturbanceStartDate: Date | null;

  @ApiProperty({ nullable: true, type: Date })
  disturbanceEndDate: Date | null;

  @ApiProperty({ nullable: true, type: String })
  feedback: string | null;
}

export type DisturbanceReportMedia = Pick<DisturbanceReportFullDto, keyof typeof DisturbanceReport.MEDIA>;

export class DisturbanceReportFullDto extends DisturbanceReportLightDto {
  constructor(
    disturbanceReport: DisturbanceReport,
    props?: HybridSupportProps<
      DisturbanceReportFullDto,
      Omit<DisturbanceReport, "feedback" | "feedbackFields" | "entries">
    >
  ) {
    super();
    if (disturbanceReport != null && props != null) {
      populateDto<DisturbanceReportFullDto, DisturbanceReport>(this, disturbanceReport, {
        lightResource: false,
        ...props
      });
    }
  }

  @ApiProperty({
    nullable: true,
    type: String,
    description: "Framework key for analytics resolved from the entity, project or matching form"
  })
  analyticsFrameworkKey: string | null;

  @ApiProperty({ nullable: true, type: String, description: "The cohort of the associated project" })
  cohort: string | null;

  @ApiProperty({ nullable: true, type: String })
  title: string | null;

  @ApiProperty({ nullable: true, type: Date })
  submittedAt: Date | null;

  @ApiProperty({ nullable: true, type: Date })
  dueAt: Date | null;

  @ApiProperty({ nullable: true, type: Number })
  completion: number | null;

  @ApiProperty({ nullable: true, type: Boolean })
  nothingToReport: boolean | null;

  @ApiProperty({ nullable: true, type: String, isArray: true })
  feedbackFields: string[] | null;

  @ApiProperty({ nullable: true, type: String })
  answers: string | null;

  @ApiProperty({ nullable: true, type: String })
  description: string | null;

  @ApiProperty({ nullable: true, type: String })
  actionDescription: string | null;

  @ApiProperty({ nullable: true, type: String })
  currency: string | null;

  @ApiProperty({ type: () => MediaDto, isArray: true })
  media: MediaDto[];
}
