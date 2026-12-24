import { Test, TestingModule } from "@nestjs/testing";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import {
  Framework,
  LocalizationKey,
  Organisation,
  OrganisationInvite,
  PasswordReset,
  ProjectInvite,
  ProjectUser,
  User,
  Verification
} from "@terramatch-microservices/database/entities";
import { EmailService } from "@terramatch-microservices/common/email/email.service";
import { LocalizationService } from "@terramatch-microservices/common/localization/localization.service";
import { UserCreationService } from "./user-creation.service";
import { UserCreateAttributes } from "./dto/user-create.dto";
import { BadRequestException, InternalServerErrorException, UnprocessableEntityException } from "@nestjs/common";
import { FrameworkFactory, ProjectFactory, UserFactory } from "@terramatch-microservices/database/factories";
import { LocalizationKeyFactory } from "@terramatch-microservices/database/factories/localization-key.factory";
import { TemplateService } from "@terramatch-microservices/common/templates/template.service";
import { AdminUserCreateAttributes } from "./dto/admin-user-create.dto";

describe("UserCreationService", () => {
  let service: UserCreationService;
  let emailService: DeepMocked<EmailService>;
  let localizationService: DeepMocked<LocalizationService>;
  let templateService: DeepMocked<TemplateService>;

  const getRequest = (email: string, role: string) => {
    const userNewRequest = new UserCreateAttributes();
    userNewRequest.emailAddress = email;
    userNewRequest.password = "Secret-pass1";
    userNewRequest.firstName = "firstName";
    userNewRequest.lastName = "lastName";
    userNewRequest.roles = [role];
    userNewRequest.jobRole = "developer";
    userNewRequest.phoneNumber = "1234567890";
    userNewRequest.callbackUrl = "https://localhost:3000";
    return userNewRequest;
  };

  async function getLocalizationBody() {
    return await LocalizationKeyFactory.create({
      key: "user-verification.body",
      value: "Follow the below link to verify your email address."
    });
  }

  async function getLocalizationSubject() {
    return await LocalizationKeyFactory.create({
      key: "user-verification.subject",
      value: "Verify Your Email Address"
    });
  }

  async function getLocalizationTitle() {
    return await LocalizationKeyFactory.create({
      key: "user-verification.title",
      value: "VERIFY YOUR EMAIL ADDRESS"
    });
  }

  async function getLocalizationCta() {
    return await LocalizationKeyFactory.create({
      key: "user-verification.cta",
      value: "VERIFY EMAIL ADDRESS"
    });
  }

  async function getUser() {
    return await UserFactory.create();
  }

  beforeAll(async () => {
    await LocalizationKey.truncate();
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserCreationService,
        {
          provide: EmailService,
          useValue: (emailService = createMock<EmailService>())
        },
        {
          provide: LocalizationService,
          useValue: (localizationService = createMock<LocalizationService>())
        },
        {
          provide: TemplateService,
          useValue: (templateService = createMock<TemplateService>())
        }
      ]
    }).compile();

    service = module.get<UserCreationService>(UserCreationService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("should create a new user", async () => {
    const user = await UserFactory.create();
    const userNewRequest = getRequest(user.emailAddress, "project-developer");

    const localizationBody = await getLocalizationBody();
    const localizationSubject = await getLocalizationSubject();
    const localizationTitle = await getLocalizationTitle();
    const localizationCta = await getLocalizationCta();

    jest.spyOn(User, "count").mockImplementation(() => Promise.resolve(0));
    jest.spyOn(User, "create").mockImplementation(() => Promise.resolve(user));

    const reloadSpy = jest.spyOn(user, "reload").mockResolvedValue(user);

    localizationService.getLocalizationKeys.mockReturnValue(
      Promise.resolve([localizationBody, localizationSubject, localizationTitle, localizationCta])
    );

    emailService.sendI18nTemplateEmail.mockReturnValue(Promise.resolve());
    templateService.render.mockReturnValue("rendered template");

    const result = await service.createNewUser(false, userNewRequest);
    expect(User.create).toHaveBeenCalledWith(expect.objectContaining({ roles: ["project-developer"] }));
    expect(reloadSpy).toHaveBeenCalled();
    expect(emailService.sendI18nTemplateEmail).toHaveBeenCalled();
    expect(result).toBeDefined();
  });

  it("should generate a error because user already exist", async () => {
    const user = await UserFactory.create();
    jest.spyOn(User, "findOne").mockImplementation(() => Promise.resolve(user));
    const userNewRequest = getRequest(user.emailAddress, "project-developer");

    const localizationBody = await getLocalizationBody();
    const localizationSubject = await getLocalizationSubject();
    const localizationTitle = await getLocalizationTitle();
    const localizationCta = await getLocalizationCta();

    localizationService.getLocalizationKeys.mockReturnValue(
      Promise.resolve([localizationBody, localizationSubject, localizationTitle, localizationCta])
    );

    await expect(service.createNewUser(false, userNewRequest)).rejects.toThrow(
      new UnprocessableEntityException("User already exists")
    );
  });

  it("should generate a error because the role is not allowed for sign up", async () => {
    const user = await UserFactory.create();
    jest.spyOn(User, "findOne").mockImplementation(() => Promise.resolve(null));
    const userNewRequest = getRequest(user.emailAddress, "admin-super");

    const localizationBody = await getLocalizationBody();
    const localizationSubject = await getLocalizationSubject();
    const localizationTitle = await getLocalizationTitle();
    const localizationCta = await getLocalizationCta();

    localizationService.getLocalizationKeys.mockReturnValue(
      Promise.resolve([localizationBody, localizationSubject, localizationTitle, localizationCta])
    );

    await expect(service.createNewUser(false, userNewRequest)).rejects.toThrow(BadRequestException);
  });

  it("should generate a error when create user in DB", async () => {
    const user = await getUser();
    const userNewRequest = getRequest(user.emailAddress, "project-developer");

    const localizationBody = await getLocalizationBody();
    const localizationSubject = await getLocalizationSubject();
    const localizationTitle = await getLocalizationTitle();
    const localizationCta = await getLocalizationCta();

    localizationService.getLocalizationKeys.mockReturnValue(
      Promise.resolve([localizationBody, localizationSubject, localizationTitle, localizationCta])
    );

    jest.spyOn(User, "count").mockImplementation(() => Promise.resolve(0));
    jest.spyOn(User, "create").mockImplementation(() => Promise.reject());

    await expect(service.createNewUser(false, userNewRequest)).rejects.toThrow(InternalServerErrorException);
  });

  it("should generate a error when save token verification in DB", async () => {
    const user = await getUser();
    const userNewRequest = getRequest(user.emailAddress, "project-developer");

    const localizationBody = await getLocalizationBody();
    const localizationSubject = await getLocalizationSubject();
    const localizationTitle = await getLocalizationTitle();
    const localizationCta = await getLocalizationCta();

    localizationService.getLocalizationKeys.mockReturnValue(
      Promise.resolve([localizationBody, localizationSubject, localizationTitle, localizationCta])
    );

    jest.spyOn(User, "count").mockImplementation(() => Promise.resolve(0));
    jest.spyOn(User, "create").mockImplementation(() => Promise.resolve(user));

    jest.spyOn(Verification, "findOrCreate").mockImplementation(() => Promise.reject());
    await expect(service.createNewUser(false, userNewRequest)).rejects.toThrow(InternalServerErrorException);
  });

  it("should generate a error when send email verification", async () => {
    const user = await UserFactory.create();
    const userNewRequest = getRequest(user.emailAddress, "project-developer");

    const localizationBody = await getLocalizationBody();
    const localizationSubject = await getLocalizationSubject();
    const localizationTitle = await getLocalizationTitle();
    const localizationCta = await getLocalizationCta();

    jest.spyOn(User, "count").mockImplementation(() => Promise.resolve(0));
    jest.spyOn(User, "create").mockImplementation(() => Promise.resolve(user));

    localizationService.getLocalizationKeys.mockReturnValue(
      Promise.resolve([localizationBody, localizationSubject, localizationTitle, localizationCta])
    );

    emailService.sendI18nTemplateEmail.mockRejectedValue(null);
    await expect(service.createNewUser(false, userNewRequest)).rejects.toThrow(InternalServerErrorException);
  });

  it("should return an error when User.create fails", async () => {
    const user = await UserFactory.create();
    const userNewRequest = getRequest(user.emailAddress, "project-developer");

    const localizationBody = await getLocalizationBody();
    const localizationSubject = await getLocalizationSubject();
    const localizationTitle = await getLocalizationTitle();
    const localizationCta = await getLocalizationCta();

    localizationService.getLocalizationKeys.mockReturnValue(
      Promise.resolve([localizationBody, localizationSubject, localizationTitle, localizationCta])
    );

    jest.spyOn(User, "count").mockImplementation(() => Promise.resolve(0));
    jest.spyOn(User, "create").mockRejectedValue(new Error("User creation failed"));

    await expect(service.createNewUser(false, userNewRequest)).rejects.toThrow(InternalServerErrorException);
  });

  it("should return an error when Verification.findOrCreate fails", async () => {
    const user = await UserFactory.create();
    const userNewRequest = getRequest(user.emailAddress, "project-developer");

    const localizationBody = await getLocalizationBody();
    const localizationSubject = await getLocalizationSubject();
    const localizationTitle = await getLocalizationTitle();
    const localizationCta = await getLocalizationCta();

    localizationService.getLocalizationKeys.mockReturnValue(
      Promise.resolve([localizationBody, localizationSubject, localizationTitle, localizationCta])
    );

    jest.spyOn(User, "count").mockImplementation(() => Promise.resolve(0));
    jest.spyOn(User, "create").mockImplementation(() => Promise.resolve(user));

    jest.spyOn(Verification, "findOrCreate").mockRejectedValue(new Error("Verification creation failed"));

    await expect(service.createNewUser(false, userNewRequest)).rejects.toThrow(InternalServerErrorException);
  });

  it("should reject a signup password that doesn't meet the requirements", async () => {
    const request = getRequest("weak-password@example.com", "project-developer");
    request.password = "alllowercase1";
    const createSpy = jest.spyOn(User, "create");

    await expect(service.createNewUser(false, request)).rejects.toThrow(BadRequestException);
    expect(createSpy).not.toHaveBeenCalled();
  });

  describe("invite-based signup completion", () => {
    const getInviteRequest = (email: string, token: string) => {
      const request = getRequest(email, "project-developer");
      request.token = token;
      return request;
    };

    it("should reject a password that doesn't meet the requirements", async () => {
      const request = getInviteRequest("test@example.com", "valid-token");
      request.password = "weak";
      const findOneSpy = jest.spyOn(PasswordReset, "findOne");

      await expect(service.createNewUser(false, request)).rejects.toThrow(BadRequestException);
      expect(findOneSpy).not.toHaveBeenCalled();
    });

    it("should throw BadRequestException when token is invalid", async () => {
      const request = getInviteRequest("test@example.com", "invalid-token");
      jest.spyOn(PasswordReset, "findOne").mockResolvedValue(null);

      await expect(service.createNewUser(false, request)).rejects.toThrow(BadRequestException);
    });

    it("should complete invite signup with organisation invite", async () => {
      const user = await UserFactory.create();
      const request = getInviteRequest("new@example.com", "valid-token");
      const passwordReset = {
        user,
        destroy: jest.fn().mockResolvedValue(undefined)
      } as unknown as PasswordReset;
      const organisationInvite = {
        emailAddress: user.emailAddress,
        acceptedAt: null,
        save: jest.fn().mockResolvedValue(undefined)
      } as unknown as OrganisationInvite;

      jest.spyOn(PasswordReset, "findOne").mockResolvedValue(passwordReset as PasswordReset);
      jest.spyOn(OrganisationInvite, "findAll").mockResolvedValue([organisationInvite] as OrganisationInvite[]);
      jest.spyOn(user, "save").mockResolvedValue(user);

      const result = await service.createNewUser(false, request);

      expect(organisationInvite.emailAddress).toBe(request.emailAddress);
      expect(organisationInvite.acceptedAt).not.toBeNull();
      expect(user.emailAddress).toBe(request.emailAddress);
      expect(passwordReset.destroy).toHaveBeenCalled();
      expect(result).toBe(user);
    });

    it("should complete invite signup with project invites", async () => {
      const user = await UserFactory.create();
      const project = await ProjectFactory.create();
      const request = getInviteRequest("new@example.com", "valid-token");
      const passwordReset = {
        user,
        destroy: jest.fn().mockResolvedValue(undefined)
      } as unknown as PasswordReset;
      const projectInvite = {
        emailAddress: user.emailAddress,
        project,
        acceptedAt: null,
        save: jest.fn().mockResolvedValue(undefined)
      } as unknown as ProjectInvite;
      const projectUser = { save: jest.fn() } as unknown as ProjectUser;

      jest.spyOn(PasswordReset, "findOne").mockResolvedValue(passwordReset as PasswordReset);
      jest.spyOn(OrganisationInvite, "findAll").mockResolvedValue([]);
      jest.spyOn(ProjectInvite, "findAll").mockResolvedValue([projectInvite] as ProjectInvite[]);
      jest.spyOn(ProjectUser, "findOrCreate").mockResolvedValue([projectUser, true]);
      jest.spyOn(user, "save").mockResolvedValue(user);

      const result = await service.createNewUser(false, request);

      expect(projectInvite.emailAddress).toBe(request.emailAddress);
      expect(projectInvite.acceptedAt).not.toBeNull();
      expect(ProjectUser.findOrCreate).toHaveBeenCalled();
      expect(passwordReset.destroy).toHaveBeenCalled();
      expect(result).toBe(user);
    });

    it("should assign project-developer role regardless of request role", async () => {
      const user = await UserFactory.create();
      const request = getInviteRequest("new@example.com", "valid-token");
      request.roles = ["funder"];
      const passwordReset = {
        user,
        destroy: jest.fn().mockResolvedValue(undefined)
      } as unknown as PasswordReset;

      jest.spyOn(PasswordReset, "findOne").mockResolvedValue(passwordReset as PasswordReset);
      jest.spyOn(OrganisationInvite, "findAll").mockResolvedValue([]);
      jest.spyOn(ProjectInvite, "findAll").mockResolvedValue([]);
      jest.spyOn(user, "save").mockResolvedValue(user);

      await service.createNewUser(false, request);

      expect(user.roles).toEqual(["project-developer"]);
    });

    it("should throw when the invited user holds a role that cannot be combined", async () => {
      const user = await UserFactory.create({ roles: ["funder"] });
      const request = getInviteRequest("new@example.com", "valid-token");
      const passwordReset = {
        user,
        destroy: jest.fn().mockResolvedValue(undefined)
      } as unknown as PasswordReset;

      jest.spyOn(PasswordReset, "findOne").mockResolvedValue(passwordReset);
      jest.spyOn(OrganisationInvite, "findAll").mockResolvedValue([]);
      jest.spyOn(user, "save").mockResolvedValue(user);

      await expect(service.createNewUser(false, request)).rejects.toThrow(InternalServerErrorException);
      expect(OrganisationInvite.findAll).not.toHaveBeenCalled();
      expect(user.save).not.toHaveBeenCalled();
    });

    it("should update existing project-user relation if already present", async () => {
      const user = await UserFactory.create();
      const project = await ProjectFactory.create();
      const request = getInviteRequest("new@example.com", "valid-token");
      const passwordReset = {
        user,
        destroy: jest.fn().mockResolvedValue(undefined)
      } as unknown as PasswordReset;
      const projectInvite = {
        emailAddress: user.emailAddress,
        project,
        acceptedAt: null,
        save: jest.fn().mockResolvedValue(undefined)
      } as unknown as ProjectInvite;
      const projectUser = {
        save: jest.fn().mockResolvedValue(undefined)
      } as unknown as ProjectUser;

      jest.spyOn(PasswordReset, "findOne").mockResolvedValue(passwordReset);
      jest.spyOn(OrganisationInvite, "findAll").mockResolvedValue([]);
      jest.spyOn(ProjectInvite, "findAll").mockResolvedValue([projectInvite]);
      jest.spyOn(ProjectUser, "findOrCreate").mockResolvedValue([projectUser, false]);
      jest.spyOn(user, "save").mockResolvedValue(user);

      await service.createNewUser(false, request);

      expect(ProjectUser.findOrCreate).toHaveBeenCalledWith({
        where: { projectId: project.id, userId: user.id },
        defaults: { projectId: project.id, userId: user.id }
      });
    });
  });

  describe("authenticated/admin user creation", () => {
    const getAdminRequest = async (email: string, roles: string[]) => {
      const frameworkSlug = "ppc";
      if ((await Framework.count({ where: { slug: frameworkSlug } })) === 0) {
        await FrameworkFactory.create({ slug: frameworkSlug });
      }
      const request = new AdminUserCreateAttributes();
      request.emailAddress = email;
      request.firstName = "firstName";
      request.lastName = "lastName";
      request.jobRole = "developer";
      request.phoneNumber = "1234567890";
      request.roles = roles;
      request.organisationUuid = "org-uuid";
      request.directFrameworks = [frameworkSlug];
      return request;
    };

    it("should create user for authenticated request", async () => {
      const request = await getAdminRequest("admin-created@example.com", ["admin-ppc", "admin-hbf"]);
      const createdUser = await UserFactory.create();
      const organisation = { id: 999 } as Organisation;

      jest.spyOn(Organisation, "findOne").mockResolvedValue(organisation);
      jest.spyOn(User, "count").mockResolvedValue(0);
      jest.spyOn(User, "create").mockResolvedValue(createdUser);

      const result = await service.createNewUser(true, request);

      expect(Organisation.findOne).toHaveBeenCalledWith({
        where: { uuid: request.organisationUuid },
        attributes: ["id"]
      });
      expect(User.create).toHaveBeenCalledWith(
        expect.objectContaining({ organisationId: organisation.id, roles: ["admin-ppc", "admin-hbf"] })
      );
      expect(result).toBe(createdUser);
    });

    it("should fail when organisation does not exist", async () => {
      const request = await getAdminRequest("admin-created@example.com", ["project-manager"]);

      jest.spyOn(Organisation, "findOne").mockResolvedValue(null);

      await expect(service.createNewUser(true, request)).rejects.toThrow("Organisation not found");
    });

    it("should fail when admin role does not exist", async () => {
      const request = await getAdminRequest("admin-created@example.com", ["not-a-role"]);
      const createdUser = await UserFactory.create();
      const organisation = { id: 888 } as Organisation;

      jest.spyOn(Organisation, "findOne").mockResolvedValue(organisation);
      jest.spyOn(User, "count").mockResolvedValue(0);
      jest.spyOn(User, "create").mockResolvedValue(createdUser);

      await expect(service.createNewUser(true, request)).rejects.toThrow(BadRequestException);
      expect(User.create).not.toHaveBeenCalled();
    });

    it("should fail validation for malformed admin payload", async () => {
      const request = await getAdminRequest("invalid-email", ["project-manager"]);
      request.organisationUuid = "";
      // @ts-expect-error test invalid payload
      request.phoneNumber = null;

      await expect(service.createNewUser(true, request)).rejects.toThrow(BadRequestException);
    });
  });
});
