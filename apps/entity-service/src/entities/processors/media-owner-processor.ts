import {
  EntityMediaOwnerClass,
  MEDIA_OWNER_MODEL_LARAVEL_TYPES,
  MEDIA_OWNER_MODELS,
  MediaOwnerModel,
  MediaOwnerType
} from "@terramatch-microservices/database/constants/media-owners";
import { intersection } from "lodash";
import { BadRequestException, NotFoundException } from "@nestjs/common";

const BASE_MODEL_ATTRIBUTES = [
  "id",
  "uuid",
  "frameworkKey",
  "projectId",
  "siteId",
  "nurseryId",
  "organisationId",
  "createdBy"
];

/** A media owner with a uuid, so its media can be addressed through the API. */
export type AddressableMediaOwner = MediaOwnerModel & { uuid: string };

// Users are the only media owners whose uuid column is nullable. A legacy user without a uuid can't be
// addressed through the API, so treat it as not found rather than sending a null owner uuid to the client.
const requireUuid = (model: MediaOwnerModel, description: string): AddressableMediaOwner => {
  if (model.uuid == null) throw new NotFoundException(`Base entity has no uuid: ${description}`);
  return model as AddressableMediaOwner;
};

export class MediaOwnerProcessor {
  constructor(
    private readonly mediaOwnerType: MediaOwnerType,
    private readonly mediaOwnerUuid: string,
    private readonly mediaOwnerModel: EntityMediaOwnerClass<MediaOwnerModel>
  ) {}

  private _baseEntity: AddressableMediaOwner;
  async getBaseEntity(): Promise<AddressableMediaOwner> {
    if (this._baseEntity != null) return this._baseEntity;

    const attributes = intersection(BASE_MODEL_ATTRIBUTES, Object.keys(this.mediaOwnerModel.getAttributes()));

    const mediaOwnerClass = MEDIA_OWNER_MODELS[this.mediaOwnerType];
    const model = await mediaOwnerClass.findOne({ where: { uuid: this.mediaOwnerUuid }, attributes });

    if (model == null) {
      throw new NotFoundException(`Base entity not found: [${this.mediaOwnerModel.name}, ${this.mediaOwnerUuid}]`);
    }

    return (this._baseEntity = requireUuid(model, `[${this.mediaOwnerModel.name}, ${this.mediaOwnerUuid}]`));
  }
}

export const getBaseEntityByLaravelTypeAndId = async (laravelType: string, mediaOwnerId: number) => {
  const mediaOwnerModel = MEDIA_OWNER_MODEL_LARAVEL_TYPES[laravelType];
  if (mediaOwnerModel == null) {
    throw new BadRequestException(`Media owner type invalid: ${laravelType}`);
  }
  const attributes = intersection(BASE_MODEL_ATTRIBUTES, Object.keys(mediaOwnerModel.getAttributes()));
  const model = await mediaOwnerModel.findOne({ where: { id: mediaOwnerId }, attributes });
  if (model == null) {
    throw new NotFoundException(`Base entity not found: [${mediaOwnerModel.name}, ${mediaOwnerId}]`);
  }
  return requireUuid(model, `[${mediaOwnerModel.name}, ${mediaOwnerId}]`);
};
