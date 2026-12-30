import {
  AllowNull,
  AutoIncrement,
  Column,
  ForeignKey,
  Index,
  Model,
  PrimaryKey,
  Scopes,
  Table
} from "sequelize-typescript";
import {
  BIGINT,
  BOOLEAN,
  CreationOptional,
  InferAttributes,
  InferCreationAttributes,
  NonAttribute,
  Op,
  STRING,
  TEXT,
  UUID,
  UUIDV4,
  WhereAttributeHash
} from "sequelize";
import { LaravelModel, laravelType, StatusModel } from "../types/util";
import { MediaConfiguration } from "../constants/media-owners";
import { chainScope } from "../util/chain-scope";
import { Project } from "./project.entity";
import { Site } from "./site.entity";
import { Nursery } from "./nursery.entity";
import { ProjectReport } from "./project-report.entity";
import { SiteReport } from "./site-report.entity";
import { NurseryReport } from "./nursery-report.entity";
import { SitePolygon } from "./site-polygon.entity";
import { DisturbanceReport } from "./disturbance-report.entity";
import { User } from "./user.entity";
import { FormSubmission } from "./form-submission.entity";
import { InternalServerErrorException } from "@nestjs/common";
import { AuditStatusType, AUDIT_STATUS_TYPES } from "../constants";
import { DateTime } from "luxon";
import { FinancialReport } from "./financial-report.entity";
import { SrpReport } from "./srp-report.entity";
import { removeMedia } from "../hooks/remove-media";

type AuditStatusMedia = "attachments";

type StatusChange = { oldStatus: string | null; newStatus: string | null };

@Scopes(() => ({
  auditable: <T extends LaravelModel>(models: T | T[]) => {
    models = Array.isArray(models) ? models : [models];
    return {
      where: {
        auditableType: laravelType(models[0]),
        auditableId: models.map(({ id }) => id)
      }
    };
  }
}))
@Table({
  tableName: "audit_statuses",
  underscored: true,
  paranoid: true,
  // @Index doesn't work with underscored column names in all contexts
  indexes: [{ name: "audit_statuses_auditable_type_auditable_id_index", fields: ["auditable_type", "auditable_id"] }],
  hooks: { afterDestroy: removeMedia }
})
export class AuditStatus extends Model<InferAttributes<AuditStatus>, InferCreationAttributes<AuditStatus>> {
  static readonly LARAVEL_TYPE = "App\\Models\\V2\\AuditStatus\\AuditStatus";
  static readonly MEDIA: Record<AuditStatusMedia, MediaConfiguration> = {
    attachments: { dbCollection: "attachments", multiple: true, validation: "general-documents" }
  };

  static readonly AUDITABLE_LARAVEL_TYPES = [
    Project.LARAVEL_TYPE,
    Site.LARAVEL_TYPE,
    Nursery.LARAVEL_TYPE,
    ProjectReport.LARAVEL_TYPE,
    SiteReport.LARAVEL_TYPE,
    NurseryReport.LARAVEL_TYPE,
    SitePolygon.LARAVEL_TYPE,
    DisturbanceReport.LARAVEL_TYPE,
    FormSubmission.LARAVEL_TYPE,
    FinancialReport.LARAVEL_TYPE,
    SrpReport.LARAVEL_TYPE
  ];

  /**
   * Polygon status changes keep the comment written with them on the same row. Rows from before that change have no
   * newStatus, and their comment is duplicated on a "comment" row.
   */
  static readonly STATUS_CHANGE_COMMENT_WHERE: WhereAttributeHash<AuditStatus> = {
    type: "status",
    newStatus: { [Op.ne]: null },
    comment: { [Op.ne]: "" }
  };

  static for<T extends LaravelModel>(auditable: T | T[]) {
    return chainScope(this, "auditable", auditable) as typeof AuditStatus;
  }

  static async createAudit(
    model: LaravelModel & StatusModel,
    createdBy?: number | null,
    type?: AuditStatusType | null,
    comment?: string | null,
    statusChange?: StatusChange
  ) {
    const auditableType = laravelType(model);
    if (!AuditStatus.AUDITABLE_LARAVEL_TYPES.includes(auditableType)) {
      return;
    }

    if (type != null && !AUDIT_STATUS_TYPES.includes(type)) {
      throw new InternalServerErrorException(`Invalid audit status type: ${type})`);
    }

    const user =
      createdBy == null
        ? undefined
        : await User.findOne({
            where: { id: createdBy },
            attributes: ["id", "emailAddress", "firstName", "lastName"]
          });
    await AuditStatus.create({
      auditableType,
      auditableId: model.id,
      status: model.status,
      oldStatus: statusChange?.oldStatus,
      newStatus: statusChange?.newStatus,
      userId: user?.id,
      createdBy: user?.emailAddress,
      firstName: user?.firstName,
      lastName: user?.lastName,
      type,
      comment
    });
  }

  static async ensureRecentAudit(
    model: LaravelModel & StatusModel,
    createdBy?: number | null,
    type: AuditStatusType = "updated"
  ) {
    // When the user is going through a form, their progress gets saved a lot. We only really care
    // about when last save in a session, so if the most recent audit is less than an hour old, and
    // is an update, just change that one instead of creating a new one.
    const currentAudit = await AuditStatus.for(model).findOne({ order: [["createdAt", "DESC"]] });
    if (
      currentAudit?.type === type &&
      DateTime.fromJSDate(currentAudit.updatedAt) > DateTime.now().minus({ hours: 1 })
    ) {
      // This is the simplest way to update updated_at without changing any other values.
      await AuditStatus.update({}, { where: { id: currentAudit.id } });
    } else {
      await AuditStatus.createAudit(model, createdBy, type);
    }
  }

  /** The in-memory equivalent of STATUS_CHANGE_COMMENT_WHERE */
  get isStatusChangeComment(): NonAttribute<boolean> {
    return this.type === "status" && this.newStatus != null && this.comment != null && this.comment !== "";
  }

  @PrimaryKey
  @AutoIncrement
  @Column(BIGINT.UNSIGNED)
  declare id: CreationOptional<number>;

  @Index
  @Column({ type: UUID, defaultValue: UUIDV4 })
  declare uuid: CreationOptional<string>;

  @AllowNull
  @Column(STRING)
  declare status: string | null;

  /** The status before the change. Only set on rows that record a status change or a validation run. */
  @AllowNull
  @Column(STRING)
  declare oldStatus: string | null;

  /** The status after the change. Only set on rows that record a status change or a validation run. */
  @AllowNull
  @Column(STRING)
  declare newStatus: string | null;

  @AllowNull
  @Column(TEXT)
  declare comment: string | null;

  @AllowNull
  @Column(STRING)
  declare firstName: string | null;

  @AllowNull
  @Column(STRING)
  declare lastName: string | null;

  @AllowNull
  @Column(STRING)
  declare type: AuditStatusType | null;

  @Column({ type: BOOLEAN, defaultValue: false })
  declare isRead: CreationOptional<boolean>;

  /**
   * @deprecated
   *
   * All records in the DB have true for this field, so it seems not to be useful.
   */
  @AllowNull
  @Column({ type: BOOLEAN, defaultValue: true })
  declare isActive: boolean | null;

  @AllowNull
  @ForeignKey(() => User)
  @Column(BIGINT.UNSIGNED)
  declare userId: number | null;

  /**
   * The email address of the user, kept alongside firstName and lastName until existing rows have a userId.
   */
  @AllowNull
  @Column(STRING)
  declare createdBy: string | null;

  @Column(STRING)
  declare auditableType: string;

  @Column(BIGINT.UNSIGNED)
  declare auditableId: number;
}
