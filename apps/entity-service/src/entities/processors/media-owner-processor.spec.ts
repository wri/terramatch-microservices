import { NotFoundException } from "@nestjs/common";
import {
  MediaOwnerType,
  MEDIA_OWNER_MODELS,
  MEDIA_OWNER_MODEL_LARAVEL_TYPES,
  EntityMediaOwnerClass,
  MediaOwnerModel
} from "@terramatch-microservices/database/constants/media-owners";
import { getBaseEntityByLaravelTypeAndId, MediaOwnerProcessor } from "./media-owner-processor";
import { DataTypes } from "sequelize";
import { Project, Site, User } from "@terramatch-microservices/database/entities";
import { UserFactory } from "@terramatch-microservices/database/factories";

describe("MediaOwnerProcessor", () => {
  const FAKE_UUID = "fake-uuid";
  const MODEL_KEY: MediaOwnerType = "projects";
  let FakeModel: jest.Mocked<EntityMediaOwnerClass<MediaOwnerModel>>;
  let originalModel: EntityMediaOwnerClass<MediaOwnerModel>;

  beforeEach(() => {
    FakeModel = class FakeModel {} as jest.Mocked<EntityMediaOwnerClass<MediaOwnerModel>>;
    FakeModel.getAttributes = jest.fn();
    FakeModel.findOne = jest.fn();
    originalModel = MEDIA_OWNER_MODELS[MODEL_KEY];
    MEDIA_OWNER_MODELS[MODEL_KEY] = FakeModel;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    MEDIA_OWNER_MODELS[MODEL_KEY] = originalModel;
  });

  describe("getBaseEntity", () => {
    it("should find and return the base entity with intersected attributes", async () => {
      FakeModel.getAttributes.mockReturnValue({
        id: { type: DataTypes.INTEGER },
        frameworkKey: { type: DataTypes.STRING },
        projectId: { type: DataTypes.INTEGER },
        extra: { type: DataTypes.STRING }
      });
      const baseEntity = { id: 1, uuid: FAKE_UUID, frameworkKey: "fk", projectId: 2 } as unknown as MediaOwnerModel;
      FakeModel.findOne.mockResolvedValue(baseEntity);

      const processor = new MediaOwnerProcessor(MODEL_KEY as MediaOwnerType, FAKE_UUID, FakeModel);
      const result = await processor.getBaseEntity();

      expect(FakeModel.findOne).toHaveBeenCalledWith({
        where: { uuid: FAKE_UUID },
        attributes: ["id", "frameworkKey", "projectId"]
      });
      expect(result).toBe(baseEntity);
    });

    it("should throw NotFoundException when no entity is found", async () => {
      FakeModel.getAttributes.mockReturnValue({
        id: { type: DataTypes.INTEGER },
        frameworkKey: { type: DataTypes.STRING },
        projectId: { type: DataTypes.INTEGER }
      });
      FakeModel.findOne.mockResolvedValue(null);

      const processor = new MediaOwnerProcessor(MODEL_KEY as MediaOwnerType, FAKE_UUID, FakeModel);
      await expect(processor.getBaseEntity()).rejects.toThrow(NotFoundException);
      await expect(processor.getBaseEntity()).rejects.toThrow(
        `Base entity not found: [${FakeModel.name}, ${FAKE_UUID}]`
      );
    });

    it("should memoize the base entity after the first call", async () => {
      FakeModel.getAttributes.mockReturnValue({
        id: { type: DataTypes.INTEGER },
        frameworkKey: { type: DataTypes.STRING },
        projectId: { type: DataTypes.INTEGER }
      });
      const baseEntity = { id: 1, uuid: FAKE_UUID } as unknown as MediaOwnerModel;
      FakeModel.findOne.mockResolvedValue(baseEntity);

      const processor = new MediaOwnerProcessor(MODEL_KEY as MediaOwnerType, FAKE_UUID, FakeModel);
      const first = await processor.getBaseEntity();
      const second = await processor.getBaseEntity();

      expect(first).toBe(second);
      expect(FakeModel.findOne).toHaveBeenCalledTimes(1);
    });
  });
});

describe("getBaseEntityByLaravelTypeAndId", () => {
  const LARAVEL_TYPE = Project.LARAVEL_TYPE;
  let FakeModel: jest.Mocked<EntityMediaOwnerClass<MediaOwnerModel>>;
  let originalModel: EntityMediaOwnerClass<MediaOwnerModel>;

  beforeEach(() => {
    FakeModel = class FakeModel {} as jest.Mocked<EntityMediaOwnerClass<MediaOwnerModel>>;
    FakeModel.getAttributes = jest.fn();
    FakeModel.findOne = jest.fn();
    originalModel = MEDIA_OWNER_MODEL_LARAVEL_TYPES[LARAVEL_TYPE];
    MEDIA_OWNER_MODEL_LARAVEL_TYPES[LARAVEL_TYPE] = FakeModel;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    MEDIA_OWNER_MODEL_LARAVEL_TYPES[LARAVEL_TYPE] = originalModel;
  });

  it("throws if the owner is unknown", async () => {
    await expect(getBaseEntityByLaravelTypeAndId("unknown", 1)).rejects.toThrow("Media owner type invalid: unknown");
  });

  it("throws if the model is not found", async () => {
    await expect(getBaseEntityByLaravelTypeAndId(Site.LARAVEL_TYPE, -1)).rejects.toThrow(
      "Base entity not found: [Site, -1]"
    );
  });

  it("should find and return the base entity with intersected attributes", async () => {
    FakeModel.getAttributes.mockReturnValue({
      id: { type: DataTypes.INTEGER },
      frameworkKey: { type: DataTypes.STRING },
      projectId: { type: DataTypes.INTEGER }
    });
    FakeModel.findOne.mockResolvedValue({ id: 1, uuid: "project-uuid", frameworkKey: "fk" } as unknown as Project);
    const model = await getBaseEntityByLaravelTypeAndId(LARAVEL_TYPE, 1);
    expect(FakeModel.findOne).toHaveBeenCalledWith({
      where: { id: 1 },
      attributes: ["id", "frameworkKey", "projectId"]
    });
    expect(model).toEqual({ id: 1, uuid: "project-uuid", frameworkKey: "fk" });
  });
});

describe("user media owners", () => {
  it("finds a user by uuid with the attributes its policy needs", async () => {
    const user = await UserFactory.create();
    const processor = new MediaOwnerProcessor("users", user.uuid as string, User);

    expect(await processor.getBaseEntity()).toMatchObject({ id: user.id, uuid: user.uuid, organisationId: null });
  });

  it("finds a user by laravel type and id", async () => {
    const user = await UserFactory.create();

    expect(await getBaseEntityByLaravelTypeAndId(User.LARAVEL_TYPE, user.id)).toMatchObject({ uuid: user.uuid });
  });

  it("treats a user without a uuid as not found", async () => {
    const user = await UserFactory.create();
    await User.update({ uuid: null }, { where: { id: user.id } });

    await expect(getBaseEntityByLaravelTypeAndId(User.LARAVEL_TYPE, user.id)).rejects.toThrow(NotFoundException);
  });
});
