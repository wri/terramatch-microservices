import { JsonApiDto } from "@terramatch-microservices/common/decorators";
import { ApiProperty } from "@nestjs/swagger";
import { AuditStatus } from "@terramatch-microservices/database/entities/audit-status.entity";
import { Audit } from "@terramatch-microservices/database/entities/audit.entity";
import { MediaDto } from "@terramatch-microservices/common/dto/media.dto";
import { Dictionary } from "lodash";
import { CreateDataDto, JsonApiBodyDto } from "@terramatch-microservices/common/util/json-api-update-dto";
import { IsBoolean, IsOptional, IsString } from "class-validator";

@JsonApiDto({ type: "auditStatuses" })
export class AuditStatusDto {
  @ApiProperty()
  id: number;

  @ApiProperty()
  uuid: string;

  @ApiProperty({ nullable: true, type: String })
  status: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      "The status after the change, on audits that record a status change. A polygon status change also holds the " +
      "comment written with it."
  })
  newStatus: string | null;

  @ApiProperty({ nullable: true, type: String })
  firstName: string | null;

  @ApiProperty({ nullable: true, type: String })
  lastName: string | null;

  @ApiProperty({ nullable: true, type: String })
  comment: string | null;

  @ApiProperty({ nullable: true, type: String })
  type: string | null;

  @ApiProperty({ nullable: true, type: Date })
  dateCreated: Date | null;

  @ApiProperty({ type: Boolean })
  isRead: boolean;

  @ApiProperty({ type: () => MediaDto, isArray: true })
  attachments: MediaDto[];

  constructor(
    id: number,
    uuid: string,
    status: string | null,
    firstName: string | null,
    lastName: string | null,
    comment: string | null,
    type: string | null,
    dateCreated: Date | null,
    attachments: MediaDto[],
    isRead = false,
    newStatus: string | null = null
  ) {
    this.id = id;
    this.uuid = uuid;
    this.status = status;
    this.firstName = firstName;
    this.lastName = lastName;
    this.comment = comment;
    this.type = type;
    this.dateCreated = dateCreated;
    this.isRead = isRead;
    this.newStatus = newStatus;
    this.attachments = attachments;
  }

  static fromAuditStatus(auditStatus: AuditStatus, attachments: MediaDto[] = []): AuditStatusDto {
    return new AuditStatusDto(
      auditStatus.id,
      auditStatus.uuid,
      auditStatus.status,
      auditStatus.firstName,
      auditStatus.lastName,
      auditStatus.comment,
      auditStatus.type,
      auditStatus.createdAt,
      attachments,
      auditStatus.isRead,
      auditStatus.newStatus
    );
  }

  static fromAudits(audit: Audit, firstName: string | null = null, lastName: string | null = null): AuditStatusDto {
    let status: string | null = null;
    let comment: string | null = null;

    if (audit.newValues != null) {
      const newValues = audit.newValues as Dictionary<unknown>;
      status = (newValues.status as string) ?? null;
      const feedback = (newValues.feedback as string) ?? null;

      if (status != null && feedback != null) {
        comment = `${status}: ${feedback}`.replace(/-/g, " ");
      } else if (status != null) {
        comment = status.replace(/-/g, " ");
      } else if (feedback != null) {
        comment = feedback.replace(/-/g, " ");
      }
    }

    const uuid = `legacy-${audit.id}`;

    return new AuditStatusDto(
      audit.id,
      uuid,
      status,
      firstName,
      lastName,
      comment,
      null,
      audit.updatedAt ?? audit.createdAt,
      []
    );
  }
}

export class CreateAuditStatusAttributes {
  @ApiProperty({ required: false, nullable: true, type: String })
  @IsOptional()
  @IsString()
  type?: string | null;

  @ApiProperty({ required: false, nullable: true, type: String })
  @IsOptional()
  @IsString()
  comment?: string | null;

  @ApiProperty({ required: false, nullable: true, type: String })
  @IsOptional()
  @IsString()
  status?: string | null;

  @ApiProperty({ required: false, nullable: true, type: Boolean })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean | null;
}

export class CreateAuditStatusBody extends JsonApiBodyDto(
  class CreateAuditStatusData extends CreateDataDto("auditStatuses", CreateAuditStatusAttributes) {}
) {}
