import { z } from "zod";
import { extensionLocalIdSchema } from "#src/extension-host/manifest.js";

// The capability notifications.show (docs/plugins/extension-host.md section 18.1 H8): a plugin asks the host to show a system notification.
// Not showing is not an error: it returns shown: false with a reason. The host prefixes the title with the plugin name; custom icons, sounds, buttons or reply boxes are not allowed.

export const NOTIFICATION_TITLE_MAX_LENGTH = 64;
export const NOTIFICATION_BODY_MAX_LENGTH = 240;
/** Limits: 1 per 60 seconds per plugin and 20 per local calendar day; only notifications actually shown are counted. */
export const NOTIFICATION_MIN_INTERVAL_MS = 60_000;
export const NOTIFICATION_DAILY_LIMIT = 20;

export const notificationsShowInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(NOTIFICATION_TITLE_MAX_LENGTH),
  body: z.string().trim().min(1).max(NOTIFICATION_BODY_MAX_LENGTH),
  /** The view opened after a click: the local id of a view declared in this plugin's manifest. When absent it only focuses the window. */
  target: z.strictObject({ view: extensionLocalIdSchema }).optional(),
});
export type NotificationsShowInput = z.infer<typeof notificationsShowInputSchema>;

/**
 * Reasons for not showing: muted means the details page switch is off; rate-limited means over the limit; disabled means the system notification switch on the settings page is off;
 * focused means the window is in the foreground; unsupported means the platform cannot show it (Web, mobile remote control, unsupported system).
 */
export const notificationSkipReasonSchema = z.enum([
  "muted",
  "rate-limited",
  "disabled",
  "focused",
  "unsupported",
]);
export type NotificationSkipReason = z.infer<typeof notificationSkipReasonSchema>;

export const notificationsShowResultSchema = z.strictObject({
  shown: z.boolean(),
  reason: notificationSkipReasonSchema.optional(),
});
export type NotificationsShowResult = z.infer<typeof notificationsShowResultSchema>;

/** An extension notification the Renderer hands to Main through preload (the title already prefixed with the plugin name). */
export const extensionNotificationPayloadSchema = z.strictObject({
  pluginId: z.string().min(1),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(NOTIFICATION_BODY_MAX_LENGTH),
  /** The global id of the view opened after a click (`<pluginId>/<viewId>`). */
  viewId: z.string().min(1).optional(),
});
export type ExtensionNotificationPayload = z.infer<typeof extensionNotificationPayloadSchema>;

/** The user clicked an extension notification: Main sends it back to the window that made the request. */
export const extensionNotificationClickSchema = z.strictObject({
  pluginId: z.string().min(1),
  viewId: z.string().min(1).optional(),
});
export type ExtensionNotificationClick = z.infer<typeof extensionNotificationClickSchema>;
