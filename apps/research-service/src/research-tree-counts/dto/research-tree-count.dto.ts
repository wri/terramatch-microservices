import { ApiProperty } from "@nestjs/swagger";
import { IsIn, IsInt, IsOptional, IsUUID, ValidateIf } from "class-validator";
import {
  CreateDataDto,
  JsonApiBodyDto,
  JsonApiDataDto
} from "@terramatch-microservices/common/util/json-api-update-dto";
import { JsonApiDto } from "@terramatch-microservices/common/decorators";
import { populateDto } from "@terramatch-microservices/common/dto/json-api-attributes";
import { Project, ResearchTreeCount } from "@terramatch-microservices/database/entities";
import {
  PROJECT_PHASES,
  ProjectPhase,
  VERIFICATION_METHODS,
  VerificationMethod
} from "@terramatch-microservices/database/constants/research-tree-count";

export type ResearchTreeCountWithProject = ResearchTreeCount & { project: Pick<Project, "uuid"> };

@JsonApiDto({ type: "researchTreeCounts" })
export class ResearchTreeCountDto {
  constructor(treeCount: ResearchTreeCountWithProject) {
    populateDto<ResearchTreeCountDto, ResearchTreeCount>(this, treeCount, {
      projectUuid: treeCount.project.uuid
    });
  }

  @ApiProperty({ description: "The UUID of the project this tree count belongs to" })
  projectUuid: string;

  @ApiProperty({ enum: VERIFICATION_METHODS })
  verificationMethod: VerificationMethod;

  @ApiProperty({ nullable: true, type: Number })
  reportedCount: number | null;

  @ApiProperty({ nullable: true, type: Number })
  treeCountAdj: number | null;

  @ApiProperty({ nullable: true, type: Number })
  upperBounds: number | null;

  @ApiProperty({ nullable: true, type: Number })
  lowerBounds: number | null;

  @ApiProperty({ nullable: true, enum: PROJECT_PHASES })
  projectPhase: ProjectPhase | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

// Unlike @IsOptional(), this still validates null, so the non-nullable fields reject it.
const isProvided = (_: object, value: unknown) => value !== undefined;

export class UpdateResearchTreeCountAttributes {
  @ValidateIf(isProvided)
  @IsIn(VERIFICATION_METHODS)
  @ApiProperty({ enum: VERIFICATION_METHODS, required: false })
  verificationMethod?: VerificationMethod;

  // @IsOptional() also lets null through on the fields below, which clears the value.
  @IsOptional()
  @IsInt()
  @ApiProperty({ required: false, nullable: true, type: Number, description: "Send null to clear the value" })
  reportedCount?: number | null;

  @IsOptional()
  @IsInt()
  @ApiProperty({ required: false, nullable: true, type: Number, description: "Send null to clear the value" })
  treeCountAdj?: number | null;

  @IsOptional()
  @IsInt()
  @ApiProperty({ required: false, nullable: true, type: Number, description: "Send null to clear the value" })
  upperBounds?: number | null;

  @IsOptional()
  @IsInt()
  @ApiProperty({ required: false, nullable: true, type: Number, description: "Send null to clear the value" })
  lowerBounds?: number | null;

  @IsOptional()
  @IsIn(PROJECT_PHASES)
  @ApiProperty({ required: false, nullable: true, enum: PROJECT_PHASES, description: "Send null to clear the value" })
  projectPhase?: ProjectPhase | null;
}

export class CreateResearchTreeCountAttributes {
  @IsUUID()
  @ApiProperty({ description: "The UUID of the project this tree count belongs to", format: "uuid" })
  projectUuid: string;

  @IsIn(VERIFICATION_METHODS)
  @ApiProperty({ enum: VERIFICATION_METHODS })
  verificationMethod: VerificationMethod;

  @IsOptional()
  @IsInt()
  @ApiProperty({ required: false })
  reportedCount?: number;

  @IsOptional()
  @IsInt()
  @ApiProperty({ required: false })
  treeCountAdj?: number;

  @IsOptional()
  @IsInt()
  @ApiProperty({ required: false })
  upperBounds?: number;

  @IsOptional()
  @IsInt()
  @ApiProperty({ required: false })
  lowerBounds?: number;

  @IsOptional()
  @IsIn(PROJECT_PHASES)
  @ApiProperty({ required: false, enum: PROJECT_PHASES })
  projectPhase?: ProjectPhase;
}

export class CreateResearchTreeCountBody extends JsonApiBodyDto(
  class CreateResearchTreeCountData extends CreateDataDto("researchTreeCounts", CreateResearchTreeCountAttributes) {}
) {}

export class UpdateResearchTreeCountBody extends JsonApiBodyDto(
  class UpdateResearchTreeCountData extends JsonApiDataDto(
    { type: "researchTreeCounts" },
    UpdateResearchTreeCountAttributes
  ) {}
) {}
