import { ApiProperty } from "@nestjs/swagger";
import { JsonApiDto } from "@terramatch-microservices/common/decorators";
import { populateDto } from "@terramatch-microservices/common/dto/json-api-attributes";
import {
  NEEDS_ACTION_UPDATE_REQUEST_STATUSES,
  NeedsActionUpdateRequestStatus,
  REPORT_NEEDS_ACTION_FILTER_STATUSES,
  ReportNeedsActionFilterStatus
} from "../report-filters";

export class ReportingPeriodDto {
  @ApiProperty({ example: 2025 })
  dueYear: number;

  @ApiProperty({ minimum: 1, maximum: 12, example: 6 })
  dueMonth: number;
}

// This is a virtual resource whose ID is the stable request query
@JsonApiDto({ type: "reportCounts", id: "string" })
export class ReportCountsDto {
  constructor(data: ReportCountsDto) {
    populateDto<ReportCountsDto>(this, data);
  }

  @ApiProperty({ description: "The total number of reports matching the requested filters" })
  totalReports: number;

  @ApiProperty({
    type: [ReportingPeriodDto],
    description:
      "The distinct due month / year of reports matching the requested filters, newest first. The due date " +
      "filters (dueDateFrom, dueDateTo, dueMonth, dueYear) are not applied to this list."
  })
  reportingPeriods: ReportingPeriodDto[];

  @ApiProperty({
    nullable: true,
    isArray: true,
    enum: REPORT_NEEDS_ACTION_FILTER_STATUSES,
    description:
      "Only with needsAction: the statuses to select to show every needs action group that has at least one report, " +
      "regardless of the requested statuses. Approved stands for approved reports with an information required " +
      "change request. Null without needsAction."
  })
  needsActionStatuses: ReportNeedsActionFilterStatus[] | null;

  @ApiProperty({
    nullable: true,
    isArray: true,
    enum: NEEDS_ACTION_UPDATE_REQUEST_STATUSES,
    description:
      "Only with needsAction: the update request statuses to select along with needsActionStatuses. Information " +
      "required if an approved report has an information required change request. Null without needsAction."
  })
  needsActionUpdateRequestStatuses: NeedsActionUpdateRequestStatus[] | null;
}
