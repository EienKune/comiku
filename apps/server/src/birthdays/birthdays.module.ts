import { BirthdayDataAdapter } from "./birthday-data.adapter.js";
import { BaBirthdayDataAdapter } from "./adapters/ba/ba-birthday-data.adapter.js";
import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { NotificationConnectionsModule } from "../notifications/notification-connections.module.js";
import { BirthdaysController } from "./birthdays.controller.js";
import { BirthdaysService } from "./birthdays.service.js";
import { BirthdayReminderService } from "./birthday-reminder.service.js";

@Module({
  imports: [DatabaseModule, JobsModule, NotificationConnectionsModule],
  controllers: [BirthdaysController],
  providers: [
    { provide: BirthdayDataAdapter, useClass: BaBirthdayDataAdapter },
    BirthdaysService,
    BirthdayReminderService,
  ],
  exports: [BirthdayDataAdapter, BirthdaysService, BirthdayReminderService],
})
export class BirthdaysModule {}
