import crypto from "crypto";
import { Test } from "@nestjs/testing";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { AuditStatusService } from "./audit-status.service";
import { EntitiesService } from "./entities.service";
import { AuditStatus } from "@terramatch-microservices/database/entities/audit-status.entity";
import { Audit } from "@terramatch-microservices/database/entities/audit.entity";
import { Media } from "@terramatch-microservices/database/entities/media.entity";
import { SitePolygon } from "@terramatch-microservices/database/entities/site-polygon.entity";
import {
  AuditStatusFactory,
  AuditFactory,
  ProjectFactory,
  SiteFactory,
  SitePolygonFactory,
  UserFactory
} from "@terramatch-microservices/database/factories";
import { NotFoundException } from "@nestjs/common";
import { DateTime } from "luxon";
import { MediaDto } from "@terramatch-microservices/common/dto/media.dto";
import { InferCreationAttributes } from "sequelize";
import { EntityType } from "@terramatch-microservices/database/constants/entities";

describe("AuditStatusService", () => {
  let service: AuditStatusService;
  let entitiesService: DeepMocked<EntitiesService>;

  beforeEach(async () => {
    await AuditStatus.destroy({ where: {}, force: true });
    await Audit.destroy({ where: {}, force: true });

    const module = await Test.createTestingModule({
      providers: [
        AuditStatusService,
        { provide: EntitiesService, useValue: (entitiesService = createMock<EntitiesService>()) }
      ]
    }).compile();

    service = module.get(AuditStatusService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("getAuditStatuses", () => {
    it("should return modern audit statuses for a project", async () => {
      const project = await ProjectFactory.create();
      const auditStatus = await AuditStatusFactory.project(project).create({
        status: "approved",
        comment: "Test comment",
        type: "status"
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(auditStatus.id);
      expect(result[0].status).toBe("approved");
      expect(result[0].comment).toBe("Test comment");
    });

    it("filters by audit type when typeFilter is set", async () => {
      const project = await ProjectFactory.create();
      await AuditStatusFactory.project(project).create({ type: "status", status: "approved" });
      await AuditStatusFactory.project(project).create({
        type: "polygon-data-submission",
        status: "all-polygons-received"
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid, ["polygon-data-submission"]);

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe("polygon-data-submission");
    });

    it("does not deduplicate by comment when typeFilter is set", async () => {
      const project = await ProjectFactory.create();
      const comment = "same note";
      await AuditStatusFactory.project(project).create({
        type: "polygon-data-submission",
        status: "no-polygons-submitted",
        comment
      });
      await AuditStatusFactory.project(project).create({
        type: "polygon-data-submission",
        status: "all-polygons-received",
        comment
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid, ["polygon-data-submission"]);

      expect(result).toHaveLength(2);
    });

    it("should transform status 'draft' to 'Draft'", async () => {
      const project = await ProjectFactory.create();
      await AuditStatusFactory.project(project).create({ status: "draft" });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result[0].status).toBe("draft");
    });

    it("should include media attachments", async () => {
      const project = await ProjectFactory.create();
      const auditStatus = await AuditStatusFactory.project(project).create();
      const media = await Media.create({
        modelType: AuditStatus.LARAVEL_TYPE,
        modelId: auditStatus.id,
        collectionName: "attachments",
        name: "test-attachment",
        fileName: "test.jpg",
        size: 1000,
        isPublic: true,
        isCover: false,
        fileType: "media",
        customProperties: {},
        disk: "s3",
        manipulation: []
      } as unknown as InferCreationAttributes<Media>);

      const mediaDto = new MediaDto(media, {
        url: "http://example.com/test.jpg",
        thumbUrl: "http://example.com/thumb.jpg",
        entityType: "projects",
        entityUuid: project.uuid
      });
      entitiesService.mediaDto.mockReturnValue(mediaDto);

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result[0].attachments).toHaveLength(1);
      expect(entitiesService.mediaDto).toHaveBeenCalled();
    });

    it("should return legacy audits before 2024-09-01", async () => {
      const project = await ProjectFactory.create();
      const oldDate = DateTime.fromISO("2024-08-01").toJSDate();
      await AuditFactory.project(project).create({
        createdAt: oldDate,
        updatedAt: oldDate,
        newValues: { status: "approved", feedback: "Good work" }
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result).toHaveLength(1);
      expect(result[0].uuid).toContain("legacy-");
      expect(result[0].comment).toContain("approved");
    });

    it("should exclude legacy audits after 2024-09-01", async () => {
      const project = await ProjectFactory.create();
      const newDate = DateTime.fromISO("2024-10-01").toJSDate();
      await AuditFactory.project(project).create({
        createdAt: newDate,
        updatedAt: newDate,
        newValues: { status: "approved" }
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result).toHaveLength(0);
    });

    it("should merge modern and legacy records", async () => {
      const project = await ProjectFactory.create();
      const oldDate = DateTime.fromISO("2024-08-01").toJSDate();
      await AuditStatusFactory.project(project).create({ status: "approved" });
      await AuditFactory.project(project).create({
        createdAt: oldDate,
        updatedAt: oldDate,
        newValues: { status: "draft" }
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result.length).toBeGreaterThanOrEqual(2);
    });

    it("should sort by dateCreated DESC", async () => {
      const project = await ProjectFactory.create();
      const older = await AuditStatusFactory.project(project).create({
        createdAt: DateTime.now().minus({ days: 10 }).toJSDate()
      });
      const newer = await AuditStatusFactory.project(project).create({
        createdAt: DateTime.now().minus({ days: 5 }).toJSDate()
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result[0].id).toBe(newer.id);
      expect(result[1].id).toBe(older.id);
    });

    it("should deduplicate by comment and type (match V2 behavior)", async () => {
      const project = await ProjectFactory.create();
      await AuditStatusFactory.project(project).create({
        type: "status",
        comment: "Same comment"
      });
      await AuditStatusFactory.project(project).create({
        type: "status",
        comment: "Same comment"
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result).toHaveLength(1);
      expect(result[0].comment).toBe("Same comment");
      expect(result[0].type).toBe("status");
    });

    it("should not deduplicate records that share a comment but have different types", async () => {
      const project = await ProjectFactory.create();
      const comment = "Same comment";
      await AuditStatusFactory.project(project).create({ type: "status", comment });
      await AuditStatusFactory.project(project).create({ type: "change-request", comment });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result).toHaveLength(2);
      expect(result.map(dto => dto.type).sort()).toEqual(["change-request", "status"]);
    });

    it("should lookup user data for legacy audits", async () => {
      const project = await ProjectFactory.create();
      const user = await UserFactory.create();
      const oldDate = DateTime.fromISO("2024-08-01").toJSDate();
      await AuditFactory.project(project).create({
        userId: user.id,
        createdAt: oldDate,
        updatedAt: oldDate,
        newValues: { status: "approved" }
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result[0].firstName).toBe(user.firstName);
      expect(result[0].lastName).toBe(user.lastName);
    });

    it("should handle missing user for legacy audits", async () => {
      const project = await ProjectFactory.create();
      const oldDate = DateTime.fromISO("2024-08-01").toJSDate();
      await AuditFactory.project(project).create({
        userId: 99999,
        createdAt: oldDate,
        updatedAt: oldDate,
        newValues: { status: "approved" }
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result[0].firstName).toBeNull();
      expect(result[0].lastName).toBeNull();
    });

    it("should handle sitePolygons entity type", async () => {
      const site = await SiteFactory.create();
      const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid });
      await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: sitePolygon.id,
        status: "approved",
        comment: "Test comment",
        type: "status"
      } as InferCreationAttributes<AuditStatus>);

      const entity = await service.resolveEntity("sitePolygons", sitePolygon.uuid);
      const result = await service.getAuditStatuses(entity, "sitePolygons", sitePolygon.uuid);

      expect(result.length).toBeGreaterThanOrEqual(1);
    });

    it("returns comments from previous site polygon versions that share primaryUuid", async () => {
      const site = await SiteFactory.create();
      const previousVersion = await SitePolygonFactory.create({ siteUuid: site.uuid, isActive: false });
      const activeVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        primaryUuid: previousVersion.primaryUuid,
        isActive: true
      });
      const unrelatedPolygon = await SitePolygonFactory.create({ siteUuid: site.uuid, isActive: true });

      await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: previousVersion.id,
        type: "comment",
        comment: "Keep this after versioning"
      } as InferCreationAttributes<AuditStatus>);
      await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: activeVersion.id,
        type: "comment",
        comment: "Comment on the new version"
      } as InferCreationAttributes<AuditStatus>);
      await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: unrelatedPolygon.id,
        type: "comment",
        comment: "Unrelated polygon comment"
      } as InferCreationAttributes<AuditStatus>);

      const entity = await service.resolveEntity("sitePolygons", activeVersion.uuid);
      const result = await service.getAuditStatuses(entity, "sitePolygons", activeVersion.uuid, ["comment"]);
      const comments = result.map(audit => audit.comment);

      expect(comments).toEqual(expect.arrayContaining(["Keep this after versioning", "Comment on the new version"]));
      expect(comments).not.toContain("Unrelated polygon comment");
    });

    it("returns comments written with a status change when filtering polygons by comment", async () => {
      const site = await SiteFactory.create();
      const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid });
      const audit = { auditableType: SitePolygon.LARAVEL_TYPE, auditableId: sitePolygon.id, type: "status" };
      await AuditStatus.bulkCreate([
        { ...audit, newStatus: "approved", comment: "Looks good" },
        { ...audit, newStatus: "approved", comment: null },
        { ...audit, newStatus: "approved", comment: "" },
        { ...audit, newStatus: null, comment: "Duplicated on a comment row" }
      ] as InferCreationAttributes<AuditStatus>[]);

      const entity = await service.resolveEntity("sitePolygons", sitePolygon.uuid);
      const result = await service.getAuditStatuses(entity, "sitePolygons", sitePolygon.uuid, ["comment"]);

      expect(result.map(({ type, comment, newStatus }) => ({ type, comment, newStatus }))).toEqual([
        { type: "status", comment: "Looks good", newStatus: "approved" }
      ]);
    });

    it("does not return other versions' non-comment audits when the family is not requested", async () => {
      const site = await SiteFactory.create();
      const previousVersion = await SitePolygonFactory.create({ siteUuid: site.uuid, isActive: false });
      const activeVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        primaryUuid: previousVersion.primaryUuid,
        isActive: true
      });

      await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: previousVersion.id,
        type: "status",
        status: "draft",
        comment: "Old version status"
      } as InferCreationAttributes<AuditStatus>);
      await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: activeVersion.id,
        type: "status",
        status: "approved",
        comment: "Current version status"
      } as InferCreationAttributes<AuditStatus>);

      const entity = await service.resolveEntity("sitePolygons", activeVersion.uuid);
      const result = await service.getAuditStatuses(entity, "sitePolygons", activeVersion.uuid);
      const comments = result.map(audit => audit.comment);

      expect(comments).toContain("Current version status");
      expect(comments).not.toContain("Old version status");
    });

    it("returns family comments when type filter is omitted", async () => {
      const site = await SiteFactory.create();
      const previousVersion = await SitePolygonFactory.create({ siteUuid: site.uuid, isActive: false });
      const activeVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        primaryUuid: previousVersion.primaryUuid,
        isActive: true
      });

      await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: previousVersion.id,
        type: "comment",
        comment: "Comment on the base"
      } as InferCreationAttributes<AuditStatus>);
      await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: previousVersion.id,
        type: "status",
        status: "draft",
        comment: "Old version status"
      } as InferCreationAttributes<AuditStatus>);
      await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: activeVersion.id,
        type: "status",
        status: "approved",
        comment: "Current version status"
      } as InferCreationAttributes<AuditStatus>);

      const entity = await service.resolveEntity("sitePolygons", activeVersion.uuid);
      const result = await service.getAuditStatuses(entity, "sitePolygons", activeVersion.uuid);
      const comments = result.map(audit => audit.comment);

      expect(comments).toEqual(expect.arrayContaining(["Comment on the base", "Current version status"]));
      expect(comments).not.toContain("Old version status");
    });

    it("should throw NotFoundException for invalid entity type", async () => {
      await expect(service.resolveEntity("invalidType" as EntityType, "uuid")).rejects.toThrow(NotFoundException);
    });

    it("should throw NotFoundException for non-existent entity", async () => {
      await expect(service.resolveEntity("projects", "non-existent-uuid")).rejects.toThrow(NotFoundException);
    });

    it("should handle legacy audit with invalid JSON in newValues", async () => {
      const project = await ProjectFactory.create();
      const oldDate = DateTime.fromISO("2024-08-01").toJSDate();
      const audit = await AuditFactory.project(project).create({
        createdAt: oldDate,
        updatedAt: oldDate
      });
      // Simulate invalid JSON by setting newValues to null
      await audit.update({ newValues: null });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result).toHaveLength(1);
      expect(result[0].comment).toBeNull();
    });

    it("should construct comment from status and feedback in legacy audits", async () => {
      const project = await ProjectFactory.create();
      const oldDate = DateTime.fromISO("2024-08-01").toJSDate();
      await AuditFactory.project(project).create({
        createdAt: oldDate,
        updatedAt: oldDate,
        newValues: { status: "approved", feedback: "Great job" }
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result[0].comment).toBe("approved: Great job");
    });

    it("should replace hyphens with spaces in legacy audit comments", async () => {
      const project = await ProjectFactory.create();
      const oldDate = DateTime.fromISO("2024-08-01").toJSDate();
      await AuditFactory.project(project).create({
        createdAt: oldDate,
        updatedAt: oldDate,
        newValues: { status: "information-required", feedback: "please-update" }
      });

      const entity = await service.resolveEntity("projects", project.uuid);
      const result = await service.getAuditStatuses(entity, "projects", project.uuid);

      expect(result[0].comment).toBe("information required: please update");
    });
  });

  describe("createAuditStatus", () => {
    it("creates an audit status and updates entity status for non change-request types", async () => {
      const project = await ProjectFactory.create();
      const user = await UserFactory.create();

      Object.defineProperty(entitiesService, "userId", {
        get: () => user.id
      });

      const result = await service.createAuditStatus(project, {
        status: "approved",
        type: "status"
      });

      const reloadedProject = await project.reload();

      expect(result.status).toBe("approved");
      expect(result.comment).toBeNull();
      expect(result.type).toBe("status");
      expect(result.createdBy).toBe(user.emailAddress);
      expect(result.firstName).toBe(user.firstName);
      expect(result.lastName).toBe(user.lastName);
      expect(reloadedProject.status).toBe("approved");
    });

    it("deactivates previous active change-requests and does not update entity status", async () => {
      const project = await ProjectFactory.create({ status: "draft" });
      const user = await UserFactory.create();

      Object.defineProperty(entitiesService, "userId", {
        get: () => user.id
      });

      await AuditStatusFactory.project(project).create({
        type: "change-request",
        isActive: true
      });

      const result = await service.createAuditStatus(project, {
        status: "information-required",
        type: "change-request",
        isActive: true
      });

      const allStatuses = await AuditStatus.for(project).findAll();
      const activeStatuses = allStatuses.filter(status => status.isActive === true);
      const reloadedProject = await project.reload();

      expect(activeStatuses).toHaveLength(1);
      expect(activeStatuses[0].id).toBe(result.id);
      expect(result.type).toBe("change-request");
      expect(result.isActive).toBe(true);
      expect(reloadedProject.status).toBe("draft");
    });

    it("records the user and the status change only when the entity status changes", async () => {
      const user = await UserFactory.create();
      Object.defineProperty(entitiesService, "userId", { get: () => user.id });
      const site = await SiteFactory.create();
      const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid, status: "draft" });

      const comment = await service.createAuditStatus(sitePolygon, { type: "comment", status: "draft", comment: "Hi" });
      expect(comment).toMatchObject({ userId: user.id, oldStatus: null, newStatus: null });

      const status = await service.createAuditStatus(sitePolygon, { type: "status", status: "pending-approval" });
      expect(status).toMatchObject({ userId: user.id, oldStatus: "draft", newStatus: "pending-approval" });
    });

    it("does not update project EntityStatus for polygon-data-submission audits", async () => {
      const project = await ProjectFactory.create({ status: "draft" });
      const user = await UserFactory.create();

      Object.defineProperty(entitiesService, "userId", {
        get: () => user.id
      });

      await service.createAuditStatus(project, {
        status: "all-polygons-received",
        type: "polygon-data-submission",
        comment: "sync check"
      });

      const reloadedProject = await project.reload();
      expect(reloadedProject.status).toBe("draft");
    });

    it("attaches site polygon comments to the base polygon instead of the current version", async () => {
      const site = await SiteFactory.create();
      const basePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid, isActive: false });
      const currentVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        primaryUuid: basePolygon.primaryUuid,
        isActive: true
      });
      const user = await UserFactory.create();

      Object.defineProperty(entitiesService, "userId", {
        get: () => user.id
      });

      const result = await service.createAuditStatus(currentVersion, {
        type: "comment",
        comment: "Belongs to the polygon family"
      });

      expect(result.auditableId).toBe(basePolygon.id);
      expect(result.auditableType).toBe(SitePolygon.LARAVEL_TYPE);
      expect(result.type).toBe("comment");
    });

    it("attaches comments to the oldest remaining version when the base polygon is missing", async () => {
      const site = await SiteFactory.create();
      const oldestVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        isActive: false,
        createdAt: new Date("2024-01-01")
      });
      const currentVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        primaryUuid: oldestVersion.primaryUuid,
        isActive: true,
        createdAt: new Date("2024-06-01")
      });
      await oldestVersion.update({ uuid: crypto.randomUUID() });
      const user = await UserFactory.create();

      Object.defineProperty(entitiesService, "userId", {
        get: () => user.id
      });

      const result = await service.createAuditStatus(currentVersion, {
        type: "comment",
        comment: "Anchor to the oldest remaining version"
      });

      expect(result.auditableId).toBe(oldestVersion.id);
      expect(result.auditableId).not.toBe(currentVersion.id);
    });

    it("keeps non-comment site polygon audits on the current version", async () => {
      const site = await SiteFactory.create();
      const basePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid, isActive: false });
      const currentVersion = await SitePolygonFactory.create({
        siteUuid: site.uuid,
        primaryUuid: basePolygon.primaryUuid,
        isActive: true
      });
      const user = await UserFactory.create();

      Object.defineProperty(entitiesService, "userId", {
        get: () => user.id
      });

      const result = await service.createAuditStatus(currentVersion, {
        type: "status",
        status: "approved"
      });

      expect(result.auditableId).toBe(currentVersion.id);
    });
  });

  describe("updateAuditStatus", () => {
    it("should update audit status attributes and persist changes", async () => {
      const project = await ProjectFactory.create();
      const auditStatus = await AuditStatusFactory.project(project).create({
        status: "draft",
        comment: "Original comment",
        type: "status"
      });

      const result = await service.updateAuditStatus(auditStatus, {
        status: "approved",
        comment: "Updated comment",
        type: "status"
      });

      const reloaded = await auditStatus.reload();

      expect(result).toBe(auditStatus);
      expect(reloaded.status).toBe("approved");
      expect(reloaded.comment).toBe("Updated comment");
      expect(reloaded.type).toBe("status");
    });

    it("should update change-request specific fields", async () => {
      const project = await ProjectFactory.create();
      const auditStatus = await AuditStatusFactory.project(project).create({
        type: "change-request",
        status: "information-required",
        isActive: true
      });

      await service.updateAuditStatus(auditStatus, {
        isActive: false
      });

      const reloaded = await auditStatus.reload();

      expect(reloaded.isActive).toBe(false);
      expect(reloaded.status).toBe("information-required");
    });

    it("should update the isRead field", async () => {
      const project = await ProjectFactory.create();
      const auditStatus = await AuditStatusFactory.project(project).create({ isRead: false });

      await service.updateAuditStatus(auditStatus, { isRead: true });

      const reloaded = await auditStatus.reload();

      expect(reloaded.isRead).toBe(true);
    });

    it("should set isRead to false when the comment is updated", async () => {
      const project = await ProjectFactory.create();
      const auditStatus = await AuditStatusFactory.project(project).create({
        comment: "Original comment",
        isRead: true
      });

      await service.updateAuditStatus(auditStatus, { comment: "Updated comment" });

      const reloaded = await auditStatus.reload();

      expect(reloaded.comment).toBe("Updated comment");
      expect(reloaded.isRead).toBe(false);
    });

    it("should not change isRead when the comment is unchanged", async () => {
      const project = await ProjectFactory.create();
      const auditStatus = await AuditStatusFactory.project(project).create({
        comment: "Same comment",
        isRead: true
      });

      await service.updateAuditStatus(auditStatus, { comment: "Same comment", status: "approved" });

      const reloaded = await auditStatus.reload();

      expect(reloaded.status).toBe("approved");
      expect(reloaded.isRead).toBe(true);
    });

    it("should support partial updates without changing unspecified fields", async () => {
      const project = await ProjectFactory.create();
      const auditStatus = await AuditStatusFactory.project(project).create({
        status: "approved",
        comment: "Keep this comment",
        type: "status"
      });

      await service.updateAuditStatus(auditStatus, {
        comment: "Only comment changed"
      });

      const reloaded = await auditStatus.reload();

      expect(reloaded.comment).toBe("Only comment changed");
      expect(reloaded.status).toBe("approved");
      expect(reloaded.type).toBe("status");
    });

    it("should update audit status for sitePolygons entity", async () => {
      const site = await SiteFactory.create();
      const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid });
      const auditStatus = await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: sitePolygon.id,
        status: "draft",
        comment: "Original",
        type: "status"
      } as InferCreationAttributes<AuditStatus>);

      await service.updateAuditStatus(auditStatus, {
        status: "approved",
        comment: "Site polygon updated"
      });

      const reloaded = await auditStatus.reload();

      expect(reloaded.status).toBe("approved");
      expect(reloaded.comment).toBe("Site polygon updated");
    });
  });

  describe("deleteAuditStatus", () => {
    it("should soft delete audit status that belongs to entity", async () => {
      const project = await ProjectFactory.create();
      const auditStatus = await AuditStatusFactory.project(project).create();

      await service.deleteAuditStatus(auditStatus.uuid);

      const deletedStatus = await AuditStatus.findByPk(auditStatus.id);
      expect(deletedStatus).toBeNull();

      const deletedStatusWithParanoid = await AuditStatus.findByPk(auditStatus.id, { paranoid: false });
      expect(deletedStatusWithParanoid).not.toBeNull();
      expect(deletedStatusWithParanoid?.deletedAt).not.toBeNull();
    });

    it("should throw NotFoundException when audit status does not exist", async () => {
      await expect(service.deleteAuditStatus("non-existent-uuid")).rejects.toThrow(NotFoundException);
    });

    it("should delete audit status for sitePolygons entity", async () => {
      const site = await SiteFactory.create();
      const sitePolygon = await SitePolygonFactory.create({ siteUuid: site.uuid });
      const auditStatus = await AuditStatus.create({
        auditableType: SitePolygon.LARAVEL_TYPE,
        auditableId: sitePolygon.id,
        status: "approved",
        comment: "Test",
        type: "status"
      });

      await service.deleteAuditStatus(auditStatus.uuid);

      const deletedStatus = await AuditStatus.findByPk(auditStatus.id);
      expect(deletedStatus).toBeNull();
    });
  });
});
