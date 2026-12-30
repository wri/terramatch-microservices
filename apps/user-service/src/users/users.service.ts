import { InjectQueue } from "@nestjs/bullmq";
import { BadRequestException, Injectable } from "@nestjs/common";
import { UserDto, UserMonitoringPartnerProjectLightDto } from "@terramatch-microservices/common/dto";
import { SendLoginDetailsEmail } from "@terramatch-microservices/common/email/send-login-details.email";
import { DocumentBuilder } from "@terramatch-microservices/common/util";
import { PaginatedQueryBuilder } from "@terramatch-microservices/common/util/paginated-query.builder";
import {
  Framework,
  FrameworkUser,
  PasswordReset,
  Project,
  ProjectUser,
  User
} from "@terramatch-microservices/database/entities";
import { Organisation } from "@terramatch-microservices/database/entities/organisation.entity";
import bcrypt from "bcryptjs";
import { Queue } from "bullmq";
import crypto from "node:crypto";
import { col, fn, Op } from "sequelize";
import { assertValidRoleCombination } from "@terramatch-microservices/database/constants/permissions";
import { UserQueryDto } from "./dto/user-query.dto";
import { UserUpdateAttributes } from "./dto/user-update.dto";
import { UserContext } from "@terramatch-microservices/common/contexts/user.context";
import { MediaService } from "@terramatch-microservices/common/media/media.service";

// Users changing their own password must prove they know the current one. Admins setting another
// user's password are not held to this.
const assertCurrentPassword = async ({ password }: User, currentPassword: string | undefined) => {
  if (currentPassword == null) {
    throw new BadRequestException("currentPassword is required to change your password");
  }
  if (password == null || !(await bcrypt.compare(currentPassword, password))) {
    throw new BadRequestException("currentPassword is incorrect");
  }
};

@Injectable()
export class UsersService {
  constructor(
    @InjectQueue("email") private readonly emailQueue: Queue,
    private readonly mediaService: MediaService
  ) {}

  /** The profile image of each of the given users, keyed by user id. */
  getProfileImages(users: User[]) {
    return this.mediaService.getLatestEmbeddedMedia(users, User.MEDIA.profileImage.dbCollection);
  }
  async getMonitoringPartnerProjectsByUserIds(userIds: number[]): Promise<Record<number, Project[]>> {
    const byUserId: Record<number, Project[]> = {};
    for (const id of userIds) {
      byUserId[id] = [];
    }
    if (userIds.length === 0) {
      return byUserId;
    }

    const links = await ProjectUser.findAll({
      where: { userId: { [Op.in]: userIds }, isManaging: false },
      attributes: ["userId", "projectId"]
    });
    if (links.length === 0) {
      return byUserId;
    }

    const projectIds = [...new Set(links.map(link => link.projectId))];
    const projects = await Project.findAll({
      where: { id: { [Op.in]: projectIds } },
      attributes: ["id", "uuid", "name"]
    });
    const projectById = new Map(projects.map(project => [project.id, project]));
    const seenByUser = new Map<number, Set<number>>();

    for (const link of links) {
      const project = projectById.get(link.projectId);
      if (project == null || project.uuid == null) {
        continue;
      }
      let seen = seenByUser.get(link.userId);
      if (seen == null) {
        seenByUser.set(link.userId, (seen = new Set()));
      }
      if (seen.has(project.id)) {
        continue;
      }
      seen.add(project.id);
      byUserId[link.userId].push(project);
    }

    for (const id of userIds) {
      byUserId[id].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
    }
    return byUserId;
  }

  async findMany(query: UserQueryDto) {
    const includes = [
      {
        association: "organisation",
        attributes: ["id", "uuid", "name"]
      },
      {
        association: "frameworks",
        attributes: ["id", "name", "slug"]
      }
    ];

    const builder = PaginatedQueryBuilder.forNumberPage(User, query.page, includes);

    if (query.search != null && query.search.trim() !== "") {
      const search = `%${query.search.trim()}%`;
      builder.where({
        [Op.or]: [
          { emailAddress: { [Op.like]: search } },
          { firstName: { [Op.like]: search } },
          { lastName: { [Op.like]: search } }
        ]
      });
    }

    if (query.role != null) {
      builder.where(fn("JSON_CONTAINS", col("User.roles"), JSON.stringify(query.role)));
    }

    if (query.isVerified != null) {
      builder.where({
        emailAddressVerifiedAt: {
          [query.isVerified ? Op.ne : Op.eq]: null
        }
      });
    }

    if (query.sort?.field != null) {
      const sortField = query.sort.field;
      const direction = query.sort.direction ?? "DESC";

      const directFields = [
        "createdAt",
        "firstName",
        "lastName",
        "emailAddress",
        "lastLoggedInAt",
        "emailAddressVerifiedAt"
      ];

      if (directFields.includes(sortField)) {
        builder.order([[sortField, direction]]);
      } else if (sortField === "organisationName") {
        builder.order([["organisation", "name", direction]]);
      } else if (sortField !== "id") {
        throw new BadRequestException(`Invalid sort field: ${query.sort.field}`);
      }
    } else {
      builder.order([["createdAt", "DESC"]]);
    }

    return {
      users: await builder.execute(),
      paginationTotal: await builder.paginationTotal()
    };
  }

  async addUsersToDocument(document: DocumentBuilder, users: User[]) {
    const monitoringByUser = await this.getMonitoringPartnerProjectsByUserIds(users.map(u => u.id));
    const profileImages = await this.getProfileImages(users);
    for (const user of users) {
      const userFrameworks = typeof user.myFrameworks === "function" ? await user.myFrameworks() : [];
      const monitoringPartnerProjects = (monitoringByUser[user.id] ?? []).map(
        project => new UserMonitoringPartnerProjectLightDto(project)
      );
      document.addData(
        user.uuid ?? "no-uuid",
        new UserDto(
          user,
          user.frameworks ?? [],
          userFrameworks,
          profileImages.get(user.id) ?? null,
          monitoringPartnerProjects
        )
      );
    }
    return document;
  }

  async update(user: User, update: UserUpdateAttributes) {
    if (update.password != null && user.id === UserContext.authenticatedUserId) {
      await assertCurrentPassword(user, update.currentPassword);
    }
    if (update.roles != null) {
      assertValidRoleCombination(update.roles);
    }
    let organisationEntity: Organisation | null = null;
    let frameworkEntities: Framework[] = [];
    if (update.organisationUuid != null) {
      organisationEntity = await Organisation.findOne({ where: { uuid: update.organisationUuid } });
      if (organisationEntity == null) {
        throw new BadRequestException("Organisation not found");
      }
    }
    if (update.directFrameworks != null) {
      frameworkEntities = await Framework.findAll({ where: { slug: update.directFrameworks } });
      if (frameworkEntities.length !== update.directFrameworks.length) {
        throw new BadRequestException("One or more frameworks not found");
      }
    }
    const newEmailAddress = update.emailAddress !== user.emailAddress ? update.emailAddress : null;
    if (newEmailAddress != null) {
      const inUse = (await User.count({ where: { emailAddress: newEmailAddress, id: { [Op.ne]: user.id } } })) > 0;
      if (inUse) {
        throw new BadRequestException("Email address is already in use");
      }
    }

    if (update.directFrameworks != null) {
      const userPreviousFrameworks = user.frameworks ?? [];
      const frameworksToDelete = userPreviousFrameworks.filter(
        framework => !frameworkEntities.some(entity => entity.id === framework.id)
      );
      const frameworksToAdd = frameworkEntities.filter(
        framework => !userPreviousFrameworks.some(previousFramework => previousFramework.id === framework.id)
      );

      if (frameworksToDelete.length > 0) {
        await FrameworkUser.destroy({
          where: { userId: user.id, frameworkId: { [Op.in]: frameworksToDelete.map(framework => framework.id) } }
        });
      }
      for (const framework of frameworksToAdd) {
        await FrameworkUser.findOrCreate({ where: { userId: user.id, frameworkId: framework.id } });
      }
    }

    if (update.password != null) {
      user.password = await bcrypt.hash(update.password, 10);
    }

    // An explicit null clears the organisation, while an absent value leaves it untouched.
    if (update.organisationUuid !== undefined) {
      user.organisationId = organisationEntity?.id ?? null;
      // Keep the preloaded association in sync so the response DTO reflects the change.
      user.organisation = organisationEntity;
    }
    user.firstName = update.firstName ?? user.firstName;
    user.lastName = update.lastName ?? user.lastName;
    user.emailAddress = update.emailAddress ?? user.emailAddress;
    user.jobRole = update.jobRole ?? user.jobRole;
    user.phoneNumber = update.phoneNumber ?? user.phoneNumber;
    user.country = update.country ?? user.country;
    user.locale = update.locale ?? user.locale;
    user.roles = update.roles ?? user.roles;

    return await user.save();
  }

  async delete(user: User): Promise<void> {
    await user.destroy();
  }

  async sendLoginDetails(emailAddress: string) {
    const user = await User.findOne({
      where: {
        [Op.and]: [{ emailAddress }, { password: { [Op.eq]: null } }]
      },
      attributes: ["id", "emailAddress", "locale", "firstName", "lastName"]
    });

    if (user == null || user.emailAddress == null) {
      return;
    }

    const token = crypto.randomBytes(32).toString("hex");
    await PasswordReset.create({ userId: user.id, token });

    await new SendLoginDetailsEmail({
      emailAddress: user.emailAddress,
      userName: user.fullName as string,
      token: token
    }).sendLater(this.emailQueue);
  }
}
