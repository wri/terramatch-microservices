import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthGuard } from "./guards";
import { JwtModule } from "@nestjs/jwt";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { PolicyService } from "./policies/policy.service";
import { LocalizationService } from "./localization/localization.service";
import { EmailService } from "./email/email.service";
import { MediaService } from "./media/media.service";
import { SlackService } from "./slack/slack.service";
import { DatabaseModule } from "@terramatch-microservices/database";
import { isReadReplicaProcess } from "@terramatch-microservices/database/sequelize-config.service";
import { getWorker } from "@terramatch-microservices/database/util/worker";
import { TransifexApiModule } from "@terramatch-microservices/transifex-api";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { EventService } from "./events/event.service";
import { BullModule } from "@nestjs/bullmq";
import { EmailProcessor } from "./email/email.processor";
import { TemplateService } from "./templates/template.service";
import { ReportGenerationService } from "./tasks/report-generation-service";
import { AnalyticsEventService } from "./analytics/analytics-events.service";
import { AnalyticsProcessor } from "./analytics/analytics.processor";
import { FileService } from "./file/file.service";
import { CsvExportService } from "./export/csv-export.service";
import { GreenhouseNotificationProcessor } from "./notifications/greenhouse-notification.processor";
import { GreenhouseNotificationService } from "./notifications/greenhouse-notification.service";
import { UserContextMiddleware } from "./middleware/user-context.middleware";
import { GwcTileInvalidationService } from "./gwc/gwc-tile-invalidation.service";
import { ProductEventService } from "./product-events/product-event.service";
import { USER_DATA_PUSH_QUEUE, UserDataPushService } from "./userDataPush/user-data-push.service";

export const QUEUES = ["email", "analytics", "entities", "greenhouse", USER_DATA_PUSH_QUEUE];
const IS_REPL = process.env["REPL"] === "true";
// Shared queue jobs (emails, notifications, analytics) are usually queued right after a write and
// read that data back, so a process reading from the lagging replica leaves them to the other services.
// A worker deployment only processes its own queue.
const RUN_SHARED_PROCESSORS = !IS_REPL && getWorker() == null && !isReadReplicaProcess();

@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule.forRoot({ isGlobal: true })],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>("JWT_SECRET")
      })
    }),
    ConfigModule.forRoot({
      isGlobal: true
    }),
    DatabaseModule,
    TransifexApiModule,
    // Event Emitter is used for sending lightweight messages about events typically from the DB
    // layer to processes that want to hear about specific types of DB updates.
    EventEmitterModule.forRoot(),
    // BullMQ is used for scheduling tasks that should not happen in the context of a typical API
    // request (like sending en email).
    BullModule.forRootAsync({
      imports: [ConfigModule.forRoot({ isGlobal: true })],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        connection: {
          host: configService.get("REDIS_HOST"),
          port: configService.get("REDIS_PORT"),
          prefix: "terramatch-microservices",
          // Use TLS in AWS
          ...(process.env["NODE_ENV"] !== "development" ? { tls: {} } : null)
        }
      })
    }),
    ...QUEUES.map(name => BullModule.registerQueue({ name }))
  ],
  providers: [
    PolicyService,
    { provide: APP_GUARD, useClass: AuthGuard },
    EmailService,
    LocalizationService,
    FileService,
    MediaService,
    TemplateService,
    SlackService,
    EventService,
    ReportGenerationService,
    AnalyticsEventService,
    CsvExportService,
    GreenhouseNotificationService,
    UserContextMiddleware,
    GwcTileInvalidationService,
    ProductEventService,
    UserDataPushService,

    ...(RUN_SHARED_PROCESSORS ? [GreenhouseNotificationProcessor, EmailProcessor, AnalyticsProcessor] : [])
  ],
  exports: [
    PolicyService,
    JwtModule,
    EmailService,
    LocalizationService,
    FileService,
    MediaService,
    TemplateService,
    SlackService,
    ReportGenerationService,
    AnalyticsEventService,
    EventService,
    CsvExportService,
    GreenhouseNotificationService,
    TransifexApiModule,
    GwcTileInvalidationService,
    ProductEventService
  ]
})
export class CommonModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(UserContextMiddleware).forRoutes("*");
  }
}
