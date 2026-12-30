import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { SequelizeModule } from "@nestjs/sequelize";
import { SequelizeConfigService } from "./sequelize-config.service";
import { EventEmitter2, EventEmitterModule } from "@nestjs/event-emitter";
import { Model } from "sequelize-typescript";
import { Media, PolygonGeometry } from "./entities";
import { UserDataModelDeleteEvent, UserDataModelUpdateEvent } from "./types/user-model";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    SequelizeModule.forRootAsync({
      useClass: SequelizeConfigService,
      imports: [ConfigModule.forRoot({ isGlobal: true })]
    }),
    EventEmitterModule.forRoot()
  ]
})
export class DatabaseModule {
  /**
   * This is made statically available _only_ for use in the database model classes and their
   * direct dependencies. Doing it this way is a bit of an anti-pattern, but our DB layer does
   * not support NestJS dependency injection in a way that would give access to this event emitter
   * in model code.
   */
  private static eventEmitter?: EventEmitter2;

  constructor(readonly eventEmitter: EventEmitter2) {
    DatabaseModule.eventEmitter = eventEmitter;
  }

  static async emitStatusUpdated(model: Model, previousStatus: string | null) {
    await this.eventEmitter?.emitAsync("database.statusUpdated", model, previousStatus);
  }

  static async emitMediaDeleted(media: Media) {
    await this.eventEmitter?.emitAsync(`database.mediaDeleted`, media);
  }

  static async emitPolygonUpdated(polygon: PolygonGeometry) {
    await this.eventEmitter?.emitAsync(`database.polygonUpdated`, polygon);
  }

  static async emitUserDataModelUpdated(event: UserDataModelUpdateEvent) {
    await this.eventEmitter?.emitAsync(`database.userDataModelUpdated`, event);
  }

  static async emitUserDataModelDeleted(event: UserDataModelDeleteEvent) {
    await this.eventEmitter?.emitAsync(`database.userDataModelDeleted`, event);
  }
}
