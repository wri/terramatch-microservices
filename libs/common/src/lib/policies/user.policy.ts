import { User } from "@terramatch-microservices/database/entities";
import { UserPermissionsPolicy } from "./user-permissions.policy";

export class UserPolicy extends UserPermissionsPolicy {
  async addRules() {
    if (this.permissions.includes("users-manage")) {
      this.builder.can(
        [
          "read",
          "readAll",
          "create",
          "update",
          "updateAccess",
          "verify",
          "delete",
          "uploadFiles",
          "updateFiles",
          "deleteFiles"
        ],
        User
      );
    }

    if (this.permissions.includes("users-access-manage")) {
      this.builder.can("updateRoles", User);
    }

    if (await this.isVerifiedAdmin()) {
      this.builder.can(["readAll", "update", "verify", "delete", "uploadFiles", "updateFiles", "deleteFiles"], User);
    }

    // Users may update their own profile, but not the attributes that control their access: changing
    // frameworks or organisation requires "updateAccess", and changing roles requires "updateRoles".
    this.builder.can(["read", "update", "verify", "uploadFiles", "updateFiles", "deleteFiles"], User, {
      id: this.userId
    });
  }

  protected _isVerifiedAdmin?: boolean;
  protected async isVerifiedAdmin(): Promise<boolean> {
    if (this._isVerifiedAdmin != null) return this._isVerifiedAdmin;

    const user = await User.findOne({
      where: { id: this.userId },
      attributes: ["emailAddressVerifiedAt", "roles"]
    });

    if (user == null) return (this._isVerifiedAdmin = false);

    const hasAdminRole = user.roles.some(role => role.startsWith("admin-"));
    const isEmailVerified = user.emailAddressVerifiedAt != null;

    return (this._isVerifiedAdmin = hasAdminRole && isEmailVerified);
  }
}
