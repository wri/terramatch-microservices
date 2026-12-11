import { ApiProperty } from "@nestjs/swagger";
import { IsArray, IsOptional, IsString } from "class-validator";
import { JsonApiDto } from "@terramatch-microservices/common/decorators";
import { populateDto } from "@terramatch-microservices/common/dto/json-api-attributes";
import { ENTITY_NEEDS_ACTION_FILTER_STATUSES, EntityNeedsActionFilterStatus } from "../entity-needs-action";
import { NEEDS_ACTION_UPDATE_REQUEST_STATUSES, NeedsActionUpdateRequestStatus } from "../report-filters";
import { TransformBooleanString } from "@terramatch-microservices/common/decorators/transform-boolean-string.decorator";

// Virtual resource, like ReportCountsDto: the id is the entity plus the stable request query, so the client can tie the count to its filters.
@JsonApiDto({ type: "entityCounts", id: "string" })
export class EntityCountsDto {
  constructor(data: EntityCountsDto) {
    populateDto<EntityCountsDto>(this, data);
  }

  @ApiProperty({ description: "The total number of entities matching the requested filters" })
  total: number;

  @ApiProperty({
    nullable: true,
    isArray: true,
    enum: ENTITY_NEEDS_ACTION_FILTER_STATUSES,
    description:
      "Only with needsAction: the statuses to select to show every needs action group that has at least one entity, " +
      "regardless of the requested statuses. Approved stands for approved entities with an information required " +
      "change request. Null without needsAction."
  })
  needsActionStatuses: EntityNeedsActionFilterStatus[] | null;

  @ApiProperty({
    nullable: true,
    isArray: true,
    enum: NEEDS_ACTION_UPDATE_REQUEST_STATUSES,
    description:
      "Only with needsAction: the update request statuses to select along with needsActionStatuses. Information " +
      "required if an approved entity has an information required change request. Null without needsAction."
  })
  needsActionUpdateRequestStatuses: NeedsActionUpdateRequestStatus[] | null;
}

/** Only the filters the sites and nurseries index totals use. */
export class EntityCountsQueryDto {
  @ApiProperty({ required: false, description: "Matches the entity, project or organisation names" })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiProperty({ required: false, isArray: true, type: String })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  status?: string[];

  @ApiProperty({ required: false, isArray: true, type: String })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  updateRequestStatus?: string[];

  @ApiProperty({
    required: false,
    description:
      "Only entities that need action from the project developer: draft or information required, or approved with an information required change request."
  })
  @IsOptional()
  @TransformBooleanString({ optional: true })
  needsAction?: boolean;

  @ApiProperty({ required: false, description: "Only the project with this uuid" })
  @IsOptional()
  @IsString()
  projectUuid?: string;
}
