import { Inject, Module, type OnModuleDestroy } from "@nestjs/common";
import { BirthdayDataAdapter } from "../birthdays/birthday-data.adapter.js";
import { BirthdaysModule } from "../birthdays/birthdays.module.js";
import { DatabaseModule } from "../database/database.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { NotificationConnectionsModule } from "./notification-connections.module.js";
import { NotificationPublisherService } from "./notification-publisher.service.js";
import { NotificationRuntimeService } from "./notification-runtime.service.js";
import { NotificationStatusService } from "./notification-status.service.js";
import { NotificationWorkEventBridgeService } from "./notification-work-event-bridge.service.js";
import { NotificationsController } from "./notifications.controller.js";
import { NotificationsService } from "./notifications.service.js";
import { OneBotHttpAdapter } from "./onebot-http.adapter.js";
import { WorkRemindersService } from "../work-reminders/work-reminders.service.js";
import { WorkRemindersController } from "../work-reminders/work-reminders.controller.js";

export { notificationConnectionProvider } from "./notification-connections.module.js";

class NotificationTransportLifecycle implements OnModuleDestroy {
  constructor(
    @Inject(OneBotHttpAdapter) private readonly adapter: OneBotHttpAdapter,
  ) {}
  onModuleDestroy() {
    this.adapter.close();
  }
}

@Module({
  imports: [
    DatabaseModule,
    JobsModule,
    NotificationConnectionsModule,
    BirthdaysModule,
  ],
  controllers: [NotificationsController, WorkRemindersController],
  providers: [
    {
      provide: OneBotHttpAdapter,
      inject: [BirthdayDataAdapter],
      useFactory: (source: BirthdayDataAdapter) =>
        new OneBotHttpAdapter({
          birthdayAvatarStrip: source.enabled
            ? source.renderReminderAvatars?.bind(source)
            : undefined,
        }),
    },
    NotificationTransportLifecycle,
    NotificationPublisherService,
    NotificationWorkEventBridgeService,
    NotificationsService,
    NotificationStatusService,
    NotificationRuntimeService,
    WorkRemindersService,
  ],
  exports: [
    NotificationPublisherService,
    NotificationRuntimeService,
    NotificationConnectionsModule,
    WorkRemindersService,
  ],
})
export class NotificationsModule {}
