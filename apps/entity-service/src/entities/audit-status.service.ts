import { Injectable, NotFoundException } from "@nestjs/common";
import { AuditStatus } from "@terramatch-microservices/database/entities/audit-status.entity";
import { Audit } from "@terramatch-microservices/database/entities/audit.entity";
import { Media } from "@terramatch-microservices/database/entities/media.entity";
import { User } from "@terramatch-microservices/database/entities/user.entity";
import { SitePolygon } from "@terramatch-microservices/database/entities/site-polygon.entity";
import { EntityType, ENTITY_MODELS, isReport } from "@terramatch-microservices/database/constants/entities";
import {
  POLYGON_DATA_SUBMISSION_AUDIT_TYPE,
  POLYGON_VALIDATION_AUDIT_TYPE,
  READY_FOR_BASELINE_AUDIT_TYPE
} from "@terramatch-microservices/database/constants/audit-status";
import {
  ENTITY_STATUSES,
  EntityStatus,
  REPORT_STATUSES,
  ReportStatus
} from "@terramatch-microservices/database/constants/status";
import { AuditStatusDto } from "./dto/audit-status.dto";
import { EntitiesService } from "./entities.service";
import { InferAttributes, Op, WhereOptions } from "sequelize";
import { orderBy, uniqBy } from "lodash";
import { LaravelModel, laravelType } from "@terramatch-microservices/database/types/util";
import { MediaDto } from "@terramatch-microservices/common/dto/media.dto";
import { InferCreationAttributes } from "sequelize";
import { ModelCtor } from "sequelize-typescript";
import { UpdateAuditStatusAttributes } from "./dto/audit-status-update.dto";

interface RawAuditData {
  modernAuditStatuses: AuditStatus[];
  legacyAudits: Audit[];
}

@Injectable()
export class AuditStatusService {
  constructor(private readonly entitiesService: EntitiesService) {}

  async resolveEntity(entityType: EntityType | "sitePolygons", entityUuid: string): Promise<LaravelModel> {
    let entity: LaravelModel | null;
    if (entityType === "sitePolygons") {
      entity = await SitePolygon.findOne({
        where: { uuid: entityUuid }
      });
    } else {
      const entityModelClass = ENTITY_MODELS[entityType];
      if (entityModelClass == null) {
        throw new NotFoundException(`Entity type not found: ${entityType}`);
      }
      entity = await entityModelClass.findOne({
        where: { uuid: entityUuid }
      });
    }
    if (entity == null) {
      throw new NotFoundException(`Entity not found: [${entityType}, ${entityUuid}]`);
    }
    return entity;
  }

  private async queryAuditData(entities: LaravelModel[], typeFilter?: string[]): Promise<RawAuditData> {
    if (entities.length === 0) {
      return { modernAuditStatuses: [], legacyAudits: [] };
    }

    let typeWhere: WhereOptions<AuditStatus>;
    if (typeFilter != null && typeFilter.length > 0) {
      typeWhere = { type: { [Op.in]: typeFilter } };
      if (entities[0] instanceof SitePolygon && typeFilter.includes("comment")) {
        typeWhere = { [Op.or]: [typeWhere, AuditStatus.STATUS_CHANGE_COMMENT_WHERE] };
      }
    } else {
      typeWhere = {
        type: { [Op.ne]: POLYGON_VALIDATION_AUDIT_TYPE }
      };
    }

    const modernAuditStatuses = await AuditStatus.for(entities).findAll({
      where: typeWhere,
      order: [
        ["updatedAt", "DESC"],
        ["createdAt", "DESC"]
      ]
    });

    const legacyCutoffDate = new Date("2024-09-01");
    const legacyAudits =
      typeFilter != null && typeFilter.length > 0
        ? []
        : await Audit.for(entities).findAll({
            where: {
              [Op.or]: [{ createdAt: { [Op.lt]: legacyCutoffDate } }, { updatedAt: { [Op.lt]: legacyCutoffDate } }]
            },
            order: [
              ["updatedAt", "DESC"],
              ["createdAt", "DESC"]
            ]
          });

    return { modernAuditStatuses, legacyAudits };
  }

  private async loadMediaAttachments(
    auditStatuses: AuditStatus[],
    entityType: EntityType | "sitePolygons" | "submissions",
    entityUuid: string
  ): Promise<Map<number, MediaDto[]>> {
    const attachmentsMap = new Map<number, MediaDto[]>();

    await Promise.all(
      auditStatuses.map(async auditStatus => {
        const attachments = await Media.for(auditStatus).collection("attachments").findAll();
        const attachmentDtos = attachments.map(media =>
          this.entitiesService.mediaDto(media, { entityType, entityUuid } as {
            entityType: EntityType;
            entityUuid: string;
          })
        );
        attachmentsMap.set(auditStatus.id, attachmentDtos);
      })
    );

    return attachmentsMap;
  }

  private async transformToDtos(
    data: RawAuditData,
    attachmentsMap?: Map<number, MediaDto[]>
  ): Promise<AuditStatusDto[]> {
    const userIds = data.legacyAudits.map(audit => audit.userId).filter((id): id is number => id != null);
    const uniqueUserIds = [...new Set(userIds)];

    const users =
      uniqueUserIds.length > 0
        ? await User.findAll({
            where: { id: { [Op.in]: uniqueUserIds } },
            attributes: ["id", "firstName", "lastName"]
          })
        : [];

    const userMap = new Map(users.map(user => [user.id, user]));

    const modernDtos = data.modernAuditStatuses.map(auditStatus => {
      const attachments = attachmentsMap?.get(auditStatus.id) ?? [];
      return AuditStatusDto.fromAuditStatus(auditStatus, attachments);
    });

    const legacyDtos = data.legacyAudits.map(audit => {
      const user = audit.userId != null ? userMap.get(audit.userId) : null;
      return AuditStatusDto.fromAudits(
        audit,
        user != null ? user.firstName : null,
        user != null ? user.lastName : null
      );
    });

    return orderBy(
      [...modernDtos, ...legacyDtos],
      dto => (dto.dateCreated != null ? new Date(dto.dateCreated).getTime() : 0),
      "desc"
    );
  }

  async getAuditStatuses(
    entity: LaravelModel,
    entityType: EntityType | "sitePolygons" | "submissions",
    entityUuid: string,
    typeFilter?: string[]
  ): Promise<AuditStatusDto[]> {
    const entities = await this.entitiesForAuditQuery(entity, entityType, typeFilter);
    const data = await this.queryAuditData(entities, typeFilter);
    this.restrictSitePolygonFamilyAudits(entity, entityType, typeFilter, data);
    const attachmentsMap = await this.loadMediaAttachments(data.modernAuditStatuses, entityType, entityUuid);
    const dtos = await this.transformToDtos(data, attachmentsMap);
    if ((typeFilter != null && typeFilter.length > 0) || entityType === "sitePolygons") {
      return uniqBy(dtos, dto => dto.uuid);
    }
    return uniqBy(dtos, dto => `${dto.type ?? "__NULL_TYPE__"}::${dto.comment ?? "__NULL_COMMENT_KEY__"}`);
  }

  private wantsSitePolygonFamilyComments(typeFilter?: string[]): boolean {
    return typeFilter == null || typeFilter.length === 0 || typeFilter.includes("comment");
  }

  private isCommentOnlyTypeFilter(typeFilter?: string[]): boolean {
    return typeFilter != null && typeFilter.length > 0 && typeFilter.every(type => type === "comment");
  }

  private restrictSitePolygonFamilyAudits(
    entity: LaravelModel,
    entityType: EntityType | "sitePolygons" | "submissions",
    typeFilter: string[] | undefined,
    data: RawAuditData
  ): void {
    if (entityType !== "sitePolygons" || !(entity instanceof SitePolygon) || this.isCommentOnlyTypeFilter(typeFilter)) {
      return;
    }

    data.modernAuditStatuses = data.modernAuditStatuses.filter(
      audit => audit.type === "comment" || audit.isStatusChangeComment || audit.auditableId === entity.id
    );
    data.legacyAudits = data.legacyAudits.filter(audit => audit.auditableId === entity.id);
  }

  private async entitiesForAuditQuery(
    entity: LaravelModel,
    entityType: EntityType | "sitePolygons" | "submissions",
    typeFilter?: string[]
  ): Promise<LaravelModel[]> {
    if (entityType !== "sitePolygons" || !(entity instanceof SitePolygon)) {
      return [entity];
    }

    if (!this.wantsSitePolygonFamilyComments(typeFilter)) {
      return [entity];
    }

    if (entity.primaryUuid == null || entity.primaryUuid === "") {
      return [entity];
    }

    const family = await SitePolygon.findAll({
      where: { primaryUuid: entity.primaryUuid }
    });

    return family.length > 0 ? family : [entity];
  }

  private async findSitePolygonCommentAnchor(primaryUuid: string): Promise<SitePolygon | null> {
    const basePolygon = await SitePolygon.findOne({
      where: { uuid: primaryUuid }
    });
    if (basePolygon != null) {
      return basePolygon;
    }

    return SitePolygon.findOne({
      where: { primaryUuid },
      order: [
        ["createdAt", "ASC"],
        ["id", "ASC"]
      ]
    });
  }

  private async resolveSitePolygonCommentTarget(entity: LaravelModel, type?: string | null): Promise<LaravelModel> {
    if (type !== "comment" || !(entity instanceof SitePolygon)) {
      return entity;
    }

    if (entity.primaryUuid == null || entity.primaryUuid === "" || entity.uuid === entity.primaryUuid) {
      return entity;
    }

    return (await this.findSitePolygonCommentAnchor(entity.primaryUuid)) ?? entity;
  }

  private shouldSyncModelStatusFromAudit(
    entity: LaravelModel,
    attributes: {
      type?: string | null;
      status?: string | null;
    }
  ): boolean {
    if (attributes.type === "change-request" || attributes.status == null) {
      return false;
    }
    const modelClass = entity.constructor as ModelCtor<LaravelModel>;
    if (!("status" in modelClass.getAttributes())) {
      return false;
    }
    if (entity instanceof SitePolygon) {
      return attributes.type === "status";
    }
    if (attributes.type === POLYGON_DATA_SUBMISSION_AUDIT_TYPE || attributes.type === READY_FOR_BASELINE_AUDIT_TYPE) {
      return false;
    }
    if (isReport(entity)) {
      return REPORT_STATUSES.includes(attributes.status as ReportStatus);
    }
    return ENTITY_STATUSES.includes(attributes.status as EntityStatus);
  }

  async createAuditStatus(
    entity: LaravelModel,
    attributes: {
      type?: string | null;
      comment?: string | null;
      status?: string | null;
      isActive?: boolean | null;
    }
  ): Promise<AuditStatus> {
    const userId = this.entitiesService.userId;
    if (userId == null) {
      throw new NotFoundException("Authenticated user not found");
    }

    const user = await User.findByPk(userId, {
      attributes: ["id", "emailAddress", "firstName", "lastName"]
    });
    if (user == null) {
      throw new NotFoundException("User not found");
    }

    const auditableEntity = await this.resolveSitePolygonCommentTarget(entity, attributes.type);
    const auditableType = laravelType(auditableEntity);
    const auditableId = auditableEntity.id;

    if (attributes.type === "change-request") {
      await AuditStatus.update(
        { isActive: false },
        {
          where: {
            auditableType,
            auditableId,
            type: "change-request",
            isActive: true
          }
        }
      );
    }

    const syncStatus = this.shouldSyncModelStatusFromAudit(entity, attributes);
    const previousStatus = (entity as LaravelModel & { status?: string | null }).status ?? null;
    const isStatusChange = syncStatus && attributes.status !== previousStatus;

    const auditStatus = await AuditStatus.create({
      auditableType,
      auditableId,
      status: attributes.status ?? null,
      oldStatus: isStatusChange ? previousStatus : null,
      newStatus: isStatusChange ? attributes.status : null,
      comment: attributes.comment ?? null,
      type: attributes.type ?? null,
      isActive: attributes.type === "change-request" ? (attributes.isActive ?? null) : null,
      userId: user.id,
      createdBy: user.emailAddress, // this is storing the email of the user, not the ID
      firstName: user.firstName,
      lastName: user.lastName
    } as InferCreationAttributes<AuditStatus>);

    if (syncStatus) {
      const modelClass = entity.constructor as ModelCtor<LaravelModel>;
      await modelClass.update({ status: attributes.status }, { where: { id: entity.id } });
    }

    return auditStatus;
  }

  async updateAuditStatus(auditStatus: AuditStatus, attributes: UpdateAuditStatusAttributes): Promise<AuditStatus> {
    const updateAttributes = { ...attributes };

    if (attributes.comment !== undefined && attributes.comment !== auditStatus.comment) {
      updateAttributes.isRead = false;
    }

    await auditStatus.update(updateAttributes as InferAttributes<AuditStatus>);
    return auditStatus;
  }

  async deleteAuditStatus(auditUuid: string): Promise<void> {
    const auditStatus = await AuditStatus.findOne({
      where: {
        uuid: auditUuid
      }
    });

    if (auditStatus == null) {
      throw new NotFoundException(`Audit status not found`);
    }

    await auditStatus.destroy();
  }
}
