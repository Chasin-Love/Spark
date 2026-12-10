import { app, BrowserWindow, Notification } from "electron";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import type { TaskNotificationPayload } from "@spark/shared";
import {
  extensionNotificationPayloadSchema,
  type ExtensionNotificationClick,
  type NotificationsShowResult,
} from "@spark/shared/extension-host";
import { formatZodError, PlatformChannels, taskNotificationPayloadSchema } from "@spark/shared";

const TASK_NOTIFICATION_DEDUPE_WINDOW_MS = 3000;
const MAX_ACTIVE_TASK_NOTIFICATIONS = 100;
const recentTaskNotificationTimestamps = new Map<string, number>();
const activeTaskNotifications = new Set<Notification>();

function isAnyAppWindowFocused() {
  return BrowserWindow.getAllWindows().some(
    (window) => !window.isDestroyed() && window.isFocused(),
  );
}

function shouldSuppressDuplicateTaskNotification(
  taskId: string,
  status: TaskNotificationPayload["status"],
  requestId?: string,
) {
  const now = Date.now();

  for (const [key, timestamp] of recentTaskNotificationTimestamps) {
    if (now - timestamp > TASK_NOTIFICATION_DEDUPE_WINDOW_MS) {
      recentTaskNotificationTimestamps.delete(key);
    }
  }

  // elicitation_request, like permission_request, stands for one concrete human-blocking request.
  // If dedupe still keyed on taskId, a task's consecutive AskUserQuestion / plan confirmation would lose the second notification within 3 seconds.
  const dedupeTarget =
    status === "permission_request" || status === "elicitation_request"
      ? requestId?.trim() || taskId
      : taskId;
  const dedupeKey = `${status}:${dedupeTarget}`;
  const lastTimestamp = recentTaskNotificationTimestamps.get(dedupeKey);
  if (lastTimestamp != null && now - lastTimestamp < TASK_NOTIFICATION_DEDUPE_WINDOW_MS) {
    return true;
  }

  recentTaskNotificationTimestamps.set(dedupeKey, now);
  return false;
}

function retainTaskNotification(notification: Notification) {
  activeTaskNotifications.add(notification);

  if (activeTaskNotifications.size <= MAX_ACTIVE_TASK_NOTIFICATIONS) {
    return;
  }

  const oldestNotification = activeTaskNotifications.values().next().value;
  if (oldestNotification) {
    activeTaskNotifications.delete(oldestNotification);
  }
}

function releaseTaskNotification(notification: Notification) {
  activeTaskNotifications.delete(notification);
}

export function getActiveTaskNotificationCountForTest() {
  return activeTaskNotifications.size;
}

export function resetActiveTaskNotificationsForTest() {
  activeTaskNotifications.clear();
  recentTaskNotificationTimestamps.clear();
}

export function focusTaskNotificationWindow(senderWindow: BrowserWindow) {
  if (senderWindow.isMinimized()) {
    senderWindow.restore();
  }

  if (!senderWindow.isVisible()) {
    senderWindow.show();
  }

  // On macOS, when a notification is clicked and the window was hidden/minimized, restore the window first, then activate the app,
  // and only then focus the BrowserWindow; otherwise app.focus reaches the foreground with no window to show and the later focus may be ignored by the system.
  if (process.platform === "darwin") {
    app.dock?.show();
    app.show();
    app.focus({ steal: true });
  }

  senderWindow.focus();
}

export function dispatchTaskNotification(options: {
  event: IpcMainEvent | IpcMainInvokeEvent;
  payload: unknown;
  logger: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
}): boolean {
  const result = taskNotificationPayloadSchema.safeParse(options.payload);
  if (!result.success) {
    options.logger.warn("[show-task-notification] invalid payload:", formatZodError(result.error));
    return false;
  }

  if (!Notification.isSupported()) {
    options.logger.warn("[show-task-notification] notification is not supported on this platform");
    return false;
  }

  if (isAnyAppWindowFocused()) {
    return false;
  }

  const { taskId, status, requestId, title, body } = result.data;
  const notificationTitle = title.trim();
  const notificationBody = body.trim();
  if (!notificationTitle || !notificationBody) {
    // The main process has no renderer current-language context, so it cannot fall back to generating Chinese notification copy here.
    // Notification copy must be generated i18n-side by the renderer and passed in; when missing, refuse to show outright, avoiding Chinese hardcoded text popping up on an English UI.
    options.logger.warn("[show-task-notification] missing localized notification copy", {
      taskId,
      status,
      hasTitle: Boolean(notificationTitle),
      hasBody: Boolean(notificationBody),
    });
    return false;
  }

  if (shouldSuppressDuplicateTaskNotification(taskId, status, requestId)) {
    return false;
  }

  const senderWindow = BrowserWindow.fromWebContents(options.event.sender);
  const notification = new Notification({
    title: notificationTitle,
    body: notificationBody,
    silent: true,
  });

  // If an Electron native Notification exists only in a function-local variable, the system notification still shows,
  // but the main-process JS object may be collected before the user clicks, losing the click listener.
  // Hold the object explicitly here and release it after click/close, guaranteeing "notification exists" and "clickable to summon" share one lifecycle.
  retainTaskNotification(notification);

  notification.once("click", () => {
    releaseTaskNotification(notification);

    if (!senderWindow || senderWindow.isDestroyed()) {
      options.logger.warn("[show-task-notification] click ignored: sender window is gone", {
        taskId,
      });
      return;
    }

    focusTaskNotificationWindow(senderWindow);
    senderWindow.webContents.send(PlatformChannels.TaskNotificationClick, taskId);
    options.logger.info("[show-task-notification] notification click handled", {
      taskId,
      windowId: senderWindow.id,
    });
  });
  notification.once("close", () => {
    releaseTaskNotification(notification);
  });

  notification.show();
  options.event.sender.send(PlatformChannels.TaskNotificationSound);
  return true;
}

/**
 * Extension system notifications (docs/plugins/extension-host.md section 18.1 H8). The Window Host has checked the tier, the detail-page switch and the quota;
 * the Renderer has checked the settings page's system-notification switch and prefixed the title with the plugin name. Here only judgments Main knows:
 * do not show while any window is focused (focused); do not show when the platform does not support it (unsupported). Plugins may not customize icon, sound or buttons:
 * use the default icon, silent, and do not play the task notification's sound. On click, restore and focus the requesting window and hand the view back to it to open.
 * The log records only the plugin id and the result, never the title or body.
 */
export function dispatchExtensionNotification(options: {
  event: IpcMainInvokeEvent;
  payload: unknown;
  logger: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
}): NotificationsShowResult {
  const parsed = extensionNotificationPayloadSchema.safeParse(options.payload);
  if (!parsed.success) {
    options.logger.warn(
      "[show-extension-notification] invalid payload:",
      formatZodError(parsed.error),
    );
    return { shown: false, reason: "unsupported" };
  }
  const { pluginId, title, body, viewId } = parsed.data;
  if (!Notification.isSupported()) {
    options.logger.info("[show-extension-notification] skipped", {
      pluginId,
      reason: "unsupported",
    });
    return { shown: false, reason: "unsupported" };
  }
  if (isAnyAppWindowFocused()) {
    options.logger.info("[show-extension-notification] skipped", { pluginId, reason: "focused" });
    return { shown: false, reason: "focused" };
  }
  const senderWindow = BrowserWindow.fromWebContents(options.event.sender);
  const notification = new Notification({ title, body, silent: true });
  // Same as task notifications: hold the object explicitly, avoiding collection before the user clicks and losing the click listener.
  retainTaskNotification(notification);
  notification.once("click", () => {
    releaseTaskNotification(notification);
    if (!senderWindow || senderWindow.isDestroyed()) {
      options.logger.warn("[show-extension-notification] click ignored: window is gone", {
        pluginId,
      });
      return;
    }
    focusTaskNotificationWindow(senderWindow);
    const click: ExtensionNotificationClick = { pluginId, ...(viewId ? { viewId } : {}) };
    senderWindow.webContents.send(PlatformChannels.ExtensionNotificationClick, click);
    options.logger.info("[show-extension-notification] click handled", {
      pluginId,
      view: Boolean(viewId),
    });
  });
  notification.once("close", () => releaseTaskNotification(notification));
  notification.show();
  options.logger.info("[show-extension-notification] shown", { pluginId, view: Boolean(viewId) });
  return { shown: true };
}
