import taskNotificationPopUrl from "@/assets/notification-sounds/task-notification-pop.mp3";
import { isTaskNotificationSoundEnabled } from "@/lib/taskNotificationPreferences.js";

let taskNotificationAudio: HTMLAudioElement | null = null;

function getTaskNotificationAudio(): HTMLAudioElement | null {
  if (typeof Audio === "undefined") {
    return null;
  }

  if (!taskNotificationAudio) {
    taskNotificationAudio = new Audio(taskNotificationPopUrl);
    taskNotificationAudio.preload = "auto";
  }

  return taskNotificationAudio;
}

export async function playTaskNotificationSound(): Promise<void> {
  // Both Desktop and Web asynchronously trigger sound playback after "the notification has been shown";
  // if the sound sub-switch were no longer checked here, turning off the sound in settings would still let the runtime keep beeping,
  // which would look like the setting had no effect. Closing the final decision at the player entry keeps all callers consistent.
  if (!isTaskNotificationSoundEnabled()) {
    return;
  }

  const audio = getTaskNotificationAudio();
  if (!audio) {
    return;
  }

  try {
    // When the same Audio instance is reused repeatedly in background notifications, if it is not first returned to the start,
    // a new round of notification often stays silent because it is still in the end state of the last playback.
    // The playback position is explicitly reset here, and the autoplay-restriction exception is swallowed, so a sound failure does not in turn affect the main notification path.
    audio.pause();
    audio.currentTime = 0;
    await audio.play();
  } catch {
    // The sound effect is an enhancement, and a playback failure does not interrupt the main notification flow.
  }
}
