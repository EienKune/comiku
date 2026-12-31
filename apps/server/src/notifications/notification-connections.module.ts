import { Module } from "@nestjs/common";
import { ENVIRONMENT, type Environment } from "../config/environment.js";
import { NotificationConnectionRegistry } from "./notification-connections.js";

// Explicit environment injection keeps offline OpenAPI exports and synthetic
// application construction independent from the machine's private bot config.
export const notificationConnectionProvider = {
  provide: NotificationConnectionRegistry,
  inject: [ENVIRONMENT],
  useFactory: (environment: Environment) =>
    new NotificationConnectionRegistry({
      env: environment.notifications
        ? {
            ...process.env,
            NOTIFICATIONS_ENABLED: String(environment.notifications.enabled),
            NOTIFICATION_CONNECTIONS_FILE:
              environment.notifications.connectionsFile,
          }
        : {},
    }),
};

// Reminder scheduling and delivery share a registry without importing each other.
@Module({
  providers: [notificationConnectionProvider],
  exports: [NotificationConnectionRegistry],
})
export class NotificationConnectionsModule {}
