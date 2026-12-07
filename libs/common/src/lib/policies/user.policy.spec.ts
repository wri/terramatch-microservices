import { Test } from "@nestjs/testing";
import { PolicyService } from "./policy.service";
import { expectCan, expectCannot } from "./policy.service.spec";
import { User } from "@terramatch-microservices/database/entities";
import { UserFactory } from "@terramatch-microservices/database/factories";
import { mockUserContext } from "../util/testing";

describe("UserPolicy", () => {
  let service: PolicyService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [PolicyService]
    }).compile();

    service = await module.resolve(PolicyService);

    mockUserContext({ userId: 123 });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
  });

  describe("profile image files", () => {
    const FILE_ACTIONS = ["uploadFiles", "updateFiles", "deleteFiles"];

    it("allows managing your own files", async () => {
      await expectCan(service, FILE_ACTIONS, await UserFactory.build({ id: 123 }));
    });

    it("disallows managing another user's files", async () => {
      jest.spyOn(User, "findOne").mockResolvedValue(null);
      await expectCannot(service, FILE_ACTIONS, await UserFactory.build({ id: 456 }));
    });

    it("allows managing any user's files as users-manage", async () => {
      mockUserContext({ userId: 123, permissions: ["users-manage"] });
      await expectCan(service, FILE_ACTIONS, await UserFactory.build({ id: 456 }));
    });

    it("allows managing any user's files as a verified admin", async () => {
      const verifiedAdminUser = new User();
      verifiedAdminUser.emailAddressVerifiedAt = new Date();
      verifiedAdminUser.roles = ["admin-terrafund"];
      jest.spyOn(User, "findOne").mockResolvedValue(verifiedAdminUser);

      await expectCan(service, FILE_ACTIONS, await UserFactory.build({ id: 456 }));
    });
  });

  it("allows reading any user as admin", async () => {
    mockUserContext({ userId: 123, permissions: ["users-manage"] });
    await expectCan(service, "read", new User());
  });

  it("allows reading all users as admin", async () => {
    mockUserContext({ userId: 123, permissions: ["users-manage"] });
    await expectCan(service, "readAll", User);
  });

  it("allows creating users as admin", async () => {
    mockUserContext({ userId: 123, permissions: ["users-manage"] });
    await expectCan(service, "create", User);
  });

  it("disallows creating users as non-admin", async () => {
    await expectCannot(service, "create", User);
  });

  it("disallows reading other users as non-admin", async () => {
    await expectCannot(service, "read", new User());
  });

  it("allows reading own user as non-admin", async () => {
    await expectCan(service, "read", await UserFactory.build({ id: 123 }));
  });

  it("allows updating any user as admin", async () => {
    mockUserContext({ userId: 123, permissions: ["users-manage"] });
    await expectCan(service, "update", new User());
  });

  it("disallows updating other users as non-admin", async () => {
    await expectCannot(service, "update", new User());
  });

  it("allows updating own user as non-admin", async () => {
    await expectCan(service, "update", await UserFactory.build({ id: 123 }));
  });

  it("allows updating access attributes of any user as admin", async () => {
    mockUserContext({ userId: 123, permissions: ["users-manage"] });
    await expectCan(service, "updateAccess", await UserFactory.build({ id: 123 }));
    await expectCan(service, "updateAccess", new User());
  });

  it("disallows updating access attributes of own user as non-admin", async () => {
    await expectCannot(service, "updateAccess", await UserFactory.build({ id: 123 }));
  });

  it("allows updating roles with users-access-manage", async () => {
    mockUserContext({ userId: 123, permissions: ["users-manage", "users-access-manage"] });
    await expectCan(service, "updateRoles", new User());
  });

  it("disallows updating roles with only users-manage", async () => {
    mockUserContext({ userId: 123, permissions: ["users-manage"] });
    await expectCannot(service, "updateRoles", new User());
  });

  it("disallows updating own roles as non-admin", async () => {
    await expectCannot(service, "updateRoles", await UserFactory.build({ id: 123 }));
  });

  it("allows verify any user with users-manage", async () => {
    mockUserContext({ userId: 123, permissions: ["users-manage"] });
    await expectCan(service, "verify", new User());
  });

  it("disallows verify other users as non-admin", async () => {
    await expectCannot(service, "verify", await UserFactory.build({ id: 999 }));
  });

  it("allows verify own user as non-admin", async () => {
    await expectCan(service, "verify", await UserFactory.build({ id: 123 }));
  });

  it("allows verify any user for verified admin without users-manage", async () => {
    const verifiedAdminUser = new User();
    (verifiedAdminUser as unknown as { emailAddressVerifiedAt: Date | null }).emailAddressVerifiedAt = new Date();
    verifiedAdminUser.roles = ["admin-terrafund"];

    jest.spyOn(User, "findOne").mockResolvedValue(verifiedAdminUser);

    await expectCan(service, "verify", new User());
  });

  it("disallows updating access attributes for verified admin without users-manage", async () => {
    const verifiedAdminUser = new User();
    (verifiedAdminUser as unknown as { emailAddressVerifiedAt: Date | null }).emailAddressVerifiedAt = new Date();
    verifiedAdminUser.roles = ["admin-terrafund"];

    jest.spyOn(User, "findOne").mockResolvedValue(verifiedAdminUser);

    await expectCannot(service, "updateAccess", new User());
  });

  it("allows reading all users for verified admin without users-manage", async () => {
    const verifiedAdminUser = new User();
    (verifiedAdminUser as unknown as { emailAddressVerifiedAt: Date | null }).emailAddressVerifiedAt = new Date();
    verifiedAdminUser.roles = ["admin-terrafund"];

    jest.spyOn(User, "findOne").mockResolvedValue(verifiedAdminUser);

    await expectCan(service, "readAll", User);
  });

  it("allows updating any user for verified admin without users-manage", async () => {
    const verifiedAdminUser = new User();
    (verifiedAdminUser as unknown as { emailAddressVerifiedAt: Date | null }).emailAddressVerifiedAt = new Date();
    verifiedAdminUser.roles = ["admin-terrafund"];

    jest.spyOn(User, "findOne").mockResolvedValue(verifiedAdminUser);

    await expectCan(service, "update", new User());
  });

  it("disallows verify any user when admin role is unverified", async () => {
    const unverifiedAdminUser = new User();
    (unverifiedAdminUser as unknown as { emailAddressVerifiedAt: Date | null }).emailAddressVerifiedAt = null;
    unverifiedAdminUser.roles = ["admin-terrafund"];

    jest.spyOn(User, "findOne").mockResolvedValue(unverifiedAdminUser);

    await expectCannot(service, "verify", await UserFactory.build({ id: 999 }));
  });

  it("disallows verify any user when verified user has no admin role", async () => {
    const verifiedNonAdminUser = new User();
    (verifiedNonAdminUser as unknown as { emailAddressVerifiedAt: Date | null }).emailAddressVerifiedAt = new Date();
    verifiedNonAdminUser.roles = ["project-manager"];

    jest.spyOn(User, "findOne").mockResolvedValue(verifiedNonAdminUser);

    await expectCannot(service, "verify", await UserFactory.build({ id: 999 }));
  });

  it("disallows verify any user when authenticated user is not found", async () => {
    jest.spyOn(User, "findOne").mockResolvedValue(null);

    await expectCannot(service, "verify", await UserFactory.build({ id: 999 }));
  });

  it("allows deleting any user as users-manage", async () => {
    mockUserContext({ userId: 123, permissions: ["users-manage"] });
    await expectCan(service, "delete", new User());
  });

  it("disallows deleting users as non-admin", async () => {
    await expectCannot(service, "delete", new User());
    await expectCannot(service, "delete", await UserFactory.build({ id: 123 }));
  });

  it("allows deleting any user for verified admin without users-manage", async () => {
    const verifiedAdminUser = new User();
    (verifiedAdminUser as unknown as { emailAddressVerifiedAt: Date | null }).emailAddressVerifiedAt = new Date();
    verifiedAdminUser.roles = ["admin-terrafund"];

    jest.spyOn(User, "findOne").mockResolvedValue(verifiedAdminUser);

    await expectCan(service, "delete", new User());
  });
});
