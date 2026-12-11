import { BadRequestException, InternalServerErrorException } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { getQueueToken } from "@nestjs/bullmq";
import { col, fn, Op } from "sequelize";
import { UsersService } from "./users.service";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import {
  Framework,
  FrameworkUser,
  Organisation,
  PasswordReset,
  Project,
  ProjectUser,
  User
} from "@terramatch-microservices/database/entities";
import { UserQueryDto } from "./dto/user-query.dto";
import { DocumentBuilder } from "@terramatch-microservices/common/util";
import { UserUpdateAttributes } from "./dto/user-update.dto";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { SendLoginDetailsEmail } from "@terramatch-microservices/common/email/send-login-details.email";
import { mockUserContext } from "@terramatch-microservices/common/util/testing";
import { MediaService } from "@terramatch-microservices/common/media/media.service";
import { EmbeddedMediaDto } from "@terramatch-microservices/common/dto/media.dto";
import { createMock, DeepMocked } from "@golevelup/ts-jest";

describe("UsersService", () => {
  let service: UsersService;
  let mediaService: DeepMocked<MediaService>;

  const createBuilderMock = () => ({
    where: jest.fn(),
    order: jest.fn(),
    execute: jest.fn().mockResolvedValue([{ id: 1 }]),
    paginationTotal: jest.fn().mockResolvedValue(42)
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        {
          provide: MediaService,
          useValue: (mediaService = createMock<MediaService>({
            getLatestEmbeddedMedia: jest.fn().mockResolvedValue(new Map())
          }))
        },
        {
          provide: getQueueToken("email"),
          useValue: {
            add: jest.fn()
          }
        }
      ]
    }).compile();

    service = module.get<UsersService>(UsersService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("findMany", () => {
    it("should return users and pagination total", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      const query = { page: 1 } as UserQueryDto;
      const result = await service.findMany(query);

      expect(PaginatedQueryBuilder.forNumberPage).toHaveBeenCalledWith(
        User,
        query.page,
        expect.arrayContaining([
          expect.objectContaining({ association: "organisation" }),
          expect.objectContaining({ association: "frameworks" })
        ])
      );
      expect(builder.order).toHaveBeenCalledWith([["createdAt", "DESC"]]);
      expect(result).toEqual({
        users: [{ id: 1 }],
        paginationTotal: 42
      });
    });

    it("should apply search filter when search is provided", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await service.findMany({ page: 1, search: "  john  " } as UserQueryDto);

      expect(builder.where).toHaveBeenCalledWith({
        [Op.or]: [
          { emailAddress: { [Op.like]: "%john%" } },
          { firstName: { [Op.like]: "%john%" } },
          { lastName: { [Op.like]: "%john%" } }
        ]
      });
    });

    it("should ignore blank search values", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await service.findMany({ page: 1, search: "   " } as UserQueryDto);

      expect(builder.where).not.toHaveBeenCalledWith(
        expect.objectContaining({
          [Op.or]: expect.anything()
        })
      );
    });

    it("should filter verified users when isVerified is true", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await service.findMany({ page: 1, isVerified: true } as UserQueryDto);

      expect(builder.where).toHaveBeenCalledWith({
        emailAddressVerifiedAt: {
          [Op.ne]: null
        }
      });
    });

    it("should filter unverified users when isVerified is false", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await service.findMany({ page: 1, isVerified: false } as UserQueryDto);

      expect(builder.where).toHaveBeenCalledWith({
        emailAddressVerifiedAt: {
          [Op.eq]: null
        }
      });
    });

    it("should filter by role when role is provided", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await service.findMany({ page: 1, role: "admin-super" } as UserQueryDto);

      expect(builder.where).toHaveBeenCalledWith(fn("JSON_CONTAINS", col("User.roles"), '"admin-super"'));
    });

    it("should sort by direct fields", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await service.findMany({
        page: 1,
        sort: { field: "firstName", direction: "ASC" }
      } as UserQueryDto);

      expect(builder.order).toHaveBeenCalledWith([["firstName", "ASC"]]);
    });

    it("should sort by organisation name", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await service.findMany({
        page: 1,
        sort: { field: "organisationName", direction: "DESC" }
      } as UserQueryDto);

      expect(builder.order).toHaveBeenCalledWith([["organisation", "name", "DESC"]]);
    });

    it("should default sort direction to DESC when direction is missing", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await service.findMany({
        page: 1,
        sort: { field: "emailAddress" }
      } as UserQueryDto);

      expect(builder.order).toHaveBeenCalledWith([["emailAddress", "DESC"]]);
    });

    it("should allow id sort field without adding explicit order", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await service.findMany({
        page: 1,
        sort: { field: "id", direction: "ASC" }
      } as UserQueryDto);

      expect(builder.order).not.toHaveBeenCalled();
    });

    it("should throw for invalid sort field", async () => {
      const builder = createBuilderMock();
      jest.spyOn(PaginatedQueryBuilder, "forNumberPage").mockReturnValue(builder as never);

      await expect(
        service.findMany({
          page: 1,
          sort: { field: "invalidField", direction: "ASC" }
        } as UserQueryDto)
      ).rejects.toThrow(new BadRequestException("Invalid sort field: invalidField"));
    });
  });

  describe("getMonitoringPartnerProjectsByUserIds", () => {
    it("groups projects per user and sorts by name", async () => {
      jest.spyOn(ProjectUser, "findAll").mockResolvedValue([
        { userId: 1, projectId: 10 },
        { userId: 2, projectId: 11 },
        { userId: 1, projectId: 11 }
      ] as ProjectUser[]);
      jest.spyOn(Project, "findAll").mockResolvedValue([
        { id: 10, uuid: "p-a", name: "Beta" },
        { id: 11, uuid: "p-b", name: "Alpha" }
      ] as Project[]);

      const result = await service.getMonitoringPartnerProjectsByUserIds([1, 2]);

      expect(result[1].map(p => p.uuid)).toEqual(["p-b", "p-a"]);
      expect(result[2].map(p => p.uuid)).toEqual(["p-b"]);
    });

    it("returns empty arrays when there are no links", async () => {
      jest.spyOn(ProjectUser, "findAll").mockResolvedValue([]);
      const projectSpy = jest.spyOn(Project, "findAll");

      const result = await service.getMonitoringPartnerProjectsByUserIds([3, 4]);

      expect(result[3]).toEqual([]);
      expect(result[4]).toEqual([]);
      expect(projectSpy).not.toHaveBeenCalled();
    });

    it("returns an empty object when no user ids are requested", async () => {
      const projectUserSpy = jest.spyOn(ProjectUser, "findAll");

      const result = await service.getMonitoringPartnerProjectsByUserIds([]);

      expect(result).toEqual({});
      expect(projectUserSpy).not.toHaveBeenCalled();
    });

    it("dedupes repeated project links for the same user", async () => {
      jest.spyOn(ProjectUser, "findAll").mockResolvedValue([
        { userId: 1, projectId: 10 },
        { userId: 1, projectId: 10 }
      ] as ProjectUser[]);
      jest.spyOn(Project, "findAll").mockResolvedValue([{ id: 10, uuid: "p1", name: "Only" }] as Project[]);

      const result = await service.getMonitoringPartnerProjectsByUserIds([1]);

      expect(result[1]).toHaveLength(1);
      expect(result[1][0].uuid).toBe("p1");
    });

    it("omits projects missing from the database or without uuid", async () => {
      jest.spyOn(ProjectUser, "findAll").mockResolvedValue([
        { userId: 1, projectId: 10 },
        { userId: 1, projectId: 11 }
      ] as ProjectUser[]);
      jest.spyOn(Project, "findAll").mockResolvedValue([
        { id: 10, uuid: null, name: "A" },
        { id: 11, uuid: "ok", name: "B" }
      ] as Project[]);

      const result = await service.getMonitoringPartnerProjectsByUserIds([1]);

      expect(result[1].map(p => p.uuid)).toEqual(["ok"]);
    });

    it("returns no projects when link rows exist but no project rows load", async () => {
      jest.spyOn(ProjectUser, "findAll").mockResolvedValue([{ userId: 1, projectId: 10 }] as ProjectUser[]);
      jest.spyOn(Project, "findAll").mockResolvedValue([]);

      const result = await service.getMonitoringPartnerProjectsByUserIds([1]);

      expect(result[1]).toEqual([]);
    });
  });

  describe("addUsersToDocument", () => {
    it("should add each user with uuid key", async () => {
      const document = {
        addData: jest.fn()
      } as unknown as DocumentBuilder;

      const users = [{ id: 1, uuid: "user-1" } as User, { id: 2, uuid: "user-2" } as User];
      jest.spyOn(service, "getMonitoringPartnerProjectsByUserIds").mockResolvedValue({ 1: [], 2: [] });

      const result = await service.addUsersToDocument(document, users);

      expect(document.addData).toHaveBeenNthCalledWith(1, "user-1", expect.anything());
      expect(document.addData).toHaveBeenNthCalledWith(2, "user-2", expect.anything());
      expect(result).toBe(document);
    });

    it('should use "no-uuid" when user uuid is missing', async () => {
      const document = {
        addData: jest.fn()
      } as unknown as DocumentBuilder;

      const users = [{ id: 5, uuid: null } as unknown as User];
      jest.spyOn(service, "getMonitoringPartnerProjectsByUserIds").mockResolvedValue({ 5: [] });

      await service.addUsersToDocument(document, users);

      expect(document.addData).toHaveBeenCalledWith("no-uuid", expect.anything());
    });

    it("does not add data when the user list is empty", async () => {
      const document = { addData: jest.fn() } as unknown as DocumentBuilder;
      const batchSpy = jest.spyOn(service, "getMonitoringPartnerProjectsByUserIds").mockResolvedValue({});

      await service.addUsersToDocument(document, []);

      expect(batchSpy).toHaveBeenCalledWith([]);
      expect(document.addData).not.toHaveBeenCalled();
    });

    it("includes monitoring partner projects on each UserDto when present", async () => {
      const document = { addData: jest.fn() } as unknown as DocumentBuilder;
      const project = { id: 7, uuid: "proj-uuid", name: "P" } as Project;
      const user = { id: 3, uuid: "user-uuid", frameworks: [] } as unknown as User;
      jest.spyOn(service, "getMonitoringPartnerProjectsByUserIds").mockResolvedValue({ 3: [project] });

      await service.addUsersToDocument(document, [user]);

      const dto = (document.addData as jest.Mock).mock.calls[0][1] as { monitoringPartnerProjects: { uuid: string }[] };
      expect(dto.monitoringPartnerProjects).toHaveLength(1);
      expect(dto.monitoringPartnerProjects[0].uuid).toBe("proj-uuid");
    });

    it("includes each user's profile image, loaded in one batch", async () => {
      const document = { addData: jest.fn() } as unknown as DocumentBuilder;
      const users = [
        { id: 1, uuid: "user-1", frameworks: [] } as unknown as User,
        { id: 2, uuid: "user-2", frameworks: [] } as unknown as User
      ];
      const profileImage = { uuid: "image-uuid" } as EmbeddedMediaDto;
      jest.spyOn(service, "getMonitoringPartnerProjectsByUserIds").mockResolvedValue({ 1: [], 2: [] });
      const getProfileImages = jest.spyOn(service, "getProfileImages").mockResolvedValue(new Map([[1, profileImage]]));

      await service.addUsersToDocument(document, users);

      expect(getProfileImages).toHaveBeenCalledTimes(1);
      expect(getProfileImages).toHaveBeenCalledWith(users);
      const dtos = (document.addData as jest.Mock).mock.calls.map(([, dto]) => dto);
      expect(dtos[0].profileImage).toBe(profileImage);
      expect(dtos[1].profileImage).toBeNull();
    });
  });

  describe("getProfileImages", () => {
    it("loads the latest media in the profile image collection", async () => {
      const users = [{ id: 1 } as User];
      const images = new Map([[1, { uuid: "image-uuid" } as EmbeddedMediaDto]]);
      mediaService.getLatestEmbeddedMedia.mockResolvedValue(images);

      expect(await service.getProfileImages(users)).toBe(images);
      expect(mediaService.getLatestEmbeddedMedia).toHaveBeenCalledWith(users, "profile_image");
    });
  });

  describe("update", () => {
    const createUserMock = () => {
      const user = {
        id: 99,
        frameworks: [] as Framework[],
        organisationId: null as number | null,
        firstName: "Old",
        lastName: "Name",
        emailAddress: "old@example.com",
        jobRole: "old-job" as string | null,
        phoneNumber: "111" as string | null,
        country: "US" as string | null,
        locale: "en-US" as const,
        save: jest.fn(),
        reload: jest.fn()
      };
      user.save.mockResolvedValue(user);
      user.reload.mockResolvedValue(user);
      return user as unknown as User;
    };

    beforeEach(() => {
      jest.spyOn(User, "count").mockResolvedValue(0);
    });

    it("should reject an email address that belongs to another user", async () => {
      const user = createUserMock();
      jest.spyOn(User, "count").mockResolvedValue(1);

      await expect(service.update(user, { emailAddress: "taken@example.com" })).rejects.toThrow(
        new BadRequestException("Email address is already in use")
      );
      expect(User.count).toHaveBeenCalledWith({
        where: { emailAddress: "taken@example.com", id: { [Op.ne]: user.id } }
      });
      expect(user.save).not.toHaveBeenCalled();
    });

    it("should not check for duplicates when the email address is unchanged", async () => {
      const user = createUserMock();

      await service.update(user, { emailAddress: user.emailAddress, firstName: "Changed" });

      expect(User.count).not.toHaveBeenCalled();
    });

    it("should persist scalar field changes and return the user", async () => {
      const user = createUserMock();
      const update: UserUpdateAttributes = {
        firstName: "New",
        lastName: "Person",
        emailAddress: "new@example.com",
        jobRole: "engineer",
        phoneNumber: "555",
        country: "CA",
        locale: "fr-FR"
      };

      const result = await service.update(user, update);

      expect(user.firstName).toBe("New");
      expect(user.lastName).toBe("Person");
      expect(user.emailAddress).toBe("new@example.com");
      expect(user.jobRole).toBe("engineer");
      expect(user.phoneNumber).toBe("555");
      expect(user.country).toBe("CA");
      expect(user.locale).toBe("fr-FR");
      expect(user.save).toHaveBeenCalledTimes(1);
      expect(result).toBe(user);
    });

    it("should throw when organisation uuid does not exist", async () => {
      const user = createUserMock();
      jest.spyOn(Organisation, "findOne").mockResolvedValue(null);

      await expect(service.update(user, { organisationUuid: "00000000-0000-0000-0000-000000000001" })).rejects.toThrow(
        "Organisation not found"
      );

      expect(Organisation.findOne).toHaveBeenCalledWith({
        where: { uuid: "00000000-0000-0000-0000-000000000001" }
      });
      expect(user.save).not.toHaveBeenCalled();
    });

    it("should set organisationId when organisation exists", async () => {
      const user = createUserMock();
      jest.spyOn(Organisation, "findOne").mockResolvedValue({ id: 7 } as Organisation);

      await service.update(user, { organisationUuid: "org-uuid" });

      expect(user.organisationId).toBe(7);
      expect(user.organisation).toEqual({ id: 7 });
      expect(user.save).toHaveBeenCalled();
    });

    it("should clear the organisation when organisationUuid is null", async () => {
      const user = createUserMock();
      user.organisationId = 7;
      user.organisation = { id: 7 } as Organisation;
      const findOneSpy = jest.spyOn(Organisation, "findOne");

      await service.update(user, { organisationUuid: null });

      expect(findOneSpy).not.toHaveBeenCalled();
      expect(user.organisationId).toBeNull();
      expect(user.organisation).toBeNull();
      expect(user.save).toHaveBeenCalled();
    });

    it("should leave the organisation untouched when organisationUuid is absent", async () => {
      const user = createUserMock();
      const organisation = { id: 7 } as Organisation;
      user.organisationId = 7;
      user.organisation = organisation;

      await service.update(user, { firstName: "New" });

      expect(user.organisationId).toBe(7);
      expect(user.organisation).toBe(organisation);
    });

    it("should replace direct frameworks when directFrameworks is provided", async () => {
      const user = createUserMock();
      jest.spyOn(FrameworkUser, "destroy").mockResolvedValue(0);
      jest.spyOn(Framework, "findAll").mockResolvedValue([{ id: 10 } as Framework, { id: 20 } as Framework]);
      const findOrCreateSpy = jest.spyOn(FrameworkUser, "findOrCreate").mockResolvedValue([{} as FrameworkUser, true]);

      await service.update(user, { directFrameworks: ["fw-a", "fw-b"] });

      expect(Framework.findAll).toHaveBeenCalledWith({ where: { slug: ["fw-a", "fw-b"] } });
      expect(findOrCreateSpy).toHaveBeenNthCalledWith(1, {
        where: { frameworkId: 10, userId: 99 }
      });
      expect(findOrCreateSpy).toHaveBeenNthCalledWith(2, {
        where: { frameworkId: 20, userId: 99 }
      });
    });

    it("should throw when a direct framework slug is unknown", async () => {
      const user = createUserMock();
      jest.spyOn(Framework, "findAll").mockResolvedValue([]);

      await expect(service.update(user, { directFrameworks: ["missing"] })).rejects.toThrow(
        new BadRequestException("One or more frameworks not found")
      );
    });

    it("should replace roles when roles are provided", async () => {
      const user = createUserMock();
      user.roles = ["project-developer"];

      const result = await service.update(user, { roles: ["admin-ppc", "admin-wcb"] });

      expect(result.roles).toEqual(["admin-ppc", "admin-wcb"]);
      expect(user.save).toHaveBeenCalled();
    });

    it("should throw when roles are an invalid combination", async () => {
      const user = createUserMock();
      user.roles = ["project-developer"];

      await expect(service.update(user, { roles: ["admin-ppc", "funder"] })).rejects.toThrow(
        InternalServerErrorException
      );
      expect(user.roles).toEqual(["project-developer"]);
      expect(user.save).not.toHaveBeenCalled();
    });

    it("should leave roles alone when roles are not provided", async () => {
      const user = createUserMock();
      user.roles = ["project-developer"];

      const result = await service.update(user, { firstName: "New" });

      expect(result.roles).toEqual(["project-developer"]);
    });

    it("should update password when password is provided", async () => {
      const user = createUserMock();
      const update = { password: "new-password" };
      (jest.spyOn(bcrypt, "hash") as unknown as jest.SpyInstance<Promise<string>>).mockResolvedValue("hashed-password");

      const result = await service.update(user, update);

      expect(result.password).toBe("hashed-password");
    });

    describe("when users change their own password", () => {
      const CURRENT_PASSWORD = "Current-pass1";

      const createSelfUserMock = async () => {
        const user = createUserMock();
        user.password = await bcrypt.hash(CURRENT_PASSWORD, 4);
        mockUserContext({ userId: user.id });
        return user;
      };

      it("should require the current password", async () => {
        const user = await createSelfUserMock();

        await expect(service.update(user, { password: "New-pass1" })).rejects.toThrow(
          new BadRequestException("currentPassword is required to change your password")
        );
        expect(user.save).not.toHaveBeenCalled();
      });

      it("should reject an incorrect current password", async () => {
        const user = await createSelfUserMock();

        await expect(service.update(user, { password: "New-pass1", currentPassword: "wrong" })).rejects.toThrow(
          new BadRequestException("currentPassword is incorrect")
        );
        expect(user.save).not.toHaveBeenCalled();
      });

      it("should reject when the user has no password set", async () => {
        const user = await createSelfUserMock();
        user.password = null;

        await expect(
          service.update(user, { password: "New-pass1", currentPassword: CURRENT_PASSWORD })
        ).rejects.toThrow(new BadRequestException("currentPassword is incorrect"));
      });

      it("should not touch roles or frameworks when the current password check fails", async () => {
        const user = await createSelfUserMock();
        const findAllSpy = jest.spyOn(Framework, "findAll");

        await expect(
          service.update(user, { password: "New-pass1", currentPassword: "wrong", directFrameworks: ["ppc"] })
        ).rejects.toThrow(BadRequestException);
        expect(findAllSpy).not.toHaveBeenCalled();
      });

      it("should update the password when the current password is correct", async () => {
        const user = await createSelfUserMock();

        const result = await service.update(user, { password: "New-pass1", currentPassword: CURRENT_PASSWORD });

        expect(await bcrypt.compare("New-pass1", result.password as string)).toBe(true);
      });
    });

    it("should not require the current password when updating another user's password", async () => {
      const user = createUserMock();
      mockUserContext({ userId: user.id + 1 });

      const result = await service.update(user, { password: "New-pass1" });

      expect(await bcrypt.compare("New-pass1", result.password as string)).toBe(true);
    });
  });

  describe("delete", () => {
    it("should call destroy on the given user", async () => {
      const user = {
        destroy: jest.fn().mockResolvedValue(undefined)
      } as unknown as User;

      await service.delete(user);

      expect(user.destroy).toHaveBeenCalledTimes(1);
    });

    it("should propagate errors thrown by destroy", async () => {
      const destroyError = new Error("delete failed");
      const user = {
        destroy: jest.fn().mockRejectedValue(destroyError)
      } as unknown as User;

      await expect(service.delete(user)).rejects.toThrow(destroyError);
      expect(user.destroy).toHaveBeenCalledTimes(1);
    });
  });

  describe("sendLoginDetails", () => {
    it("returns early when user is not found", async () => {
      jest.spyOn(User, "findOne").mockResolvedValue(null);
      const passwordResetCreateSpy = jest.spyOn(PasswordReset, "create");
      const sendLaterSpy = jest.spyOn(SendLoginDetailsEmail.prototype, "sendLater");

      await service.sendLoginDetails("missing@example.com");

      expect(User.findOne).toHaveBeenCalledWith({
        where: {
          [Op.and]: [{ emailAddress: "missing@example.com" }, { password: { [Op.eq]: null } }]
        },
        attributes: ["id", "emailAddress", "locale", "firstName", "lastName"]
      });
      expect(passwordResetCreateSpy).not.toHaveBeenCalled();
      expect(sendLaterSpy).not.toHaveBeenCalled();
    });

    it("returns early when user has no email address", async () => {
      jest.spyOn(User, "findOne").mockResolvedValue({ emailAddress: null } as unknown as User);
      const passwordResetCreateSpy = jest.spyOn(PasswordReset, "create");
      const sendLaterSpy = jest.spyOn(SendLoginDetailsEmail.prototype, "sendLater");

      await service.sendLoginDetails("empty@email.com");

      expect(passwordResetCreateSpy).not.toHaveBeenCalled();
      expect(sendLaterSpy).not.toHaveBeenCalled();
    });

    it("creates reset token and enqueues login details email", async () => {
      const user = {
        id: 12,
        emailAddress: "test@example.com",
        fullName: "Test User"
      } as User;
      jest.spyOn(User, "findOne").mockResolvedValue(user);
      jest
        .spyOn(crypto, "randomBytes")
        .mockImplementation(() => Buffer.from("a".repeat(32), "utf8") as unknown as never);
      const passwordResetCreateSpy = jest.spyOn(PasswordReset, "create").mockResolvedValue({} as PasswordReset);
      const sendLaterSpy = jest.spyOn(SendLoginDetailsEmail.prototype, "sendLater").mockImplementation();

      await service.sendLoginDetails("test@example.com");

      const expectedToken = Buffer.from("a".repeat(32), "utf8").toString("hex");
      expect(passwordResetCreateSpy).toHaveBeenCalledWith({
        userId: 12,
        token: expectedToken
      } as PasswordReset);
      expect(sendLaterSpy).toHaveBeenCalledTimes(1);
    });
  });
});
