// v68 (his ask): a local profile - his name and his photo at the bottom of the
// sidebar, like an account holder, without any account, sign-in or network.
// Everything lives in this one localStorage key, on this machine only.
import { useSyncExternalStore } from "react";

export interface LocalProfile {
  name: string;
  /** Data URL of the photo, downscaled on pick. Empty string = no photo. */
  photoDataUrl: string;
}

export const LOCAL_PROFILE_STORAGE_KEY = "spark.localProfile";
const LOCAL_PROFILE_CHANGED_EVENT = "spark-local-profile-changed";

const EMPTY_PROFILE: LocalProfile = { name: "", photoDataUrl: "" };

export function readLocalProfile(): LocalProfile {
  try {
    const raw = window.localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY);
    if (!raw) return EMPTY_PROFILE;
    const parsed = JSON.parse(raw) as Partial<LocalProfile> | null;
    return {
      name: typeof parsed?.name === "string" ? parsed.name : "",
      photoDataUrl: typeof parsed?.photoDataUrl === "string" ? parsed.photoDataUrl : "",
    };
  } catch {
    return EMPTY_PROFILE;
  }
}

export function writeLocalProfile(next: LocalProfile): void {
  const clean: LocalProfile = { name: next.name.trim(), photoDataUrl: next.photoDataUrl };
  try {
    if (!clean.name && !clean.photoDataUrl) {
      window.localStorage.removeItem(LOCAL_PROFILE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LOCAL_PROFILE_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // A full or blocked storage must never break the app; the sidebar just keeps the old look.
    return;
  }
  window.dispatchEvent(new Event(LOCAL_PROFILE_CHANGED_EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(LOCAL_PROFILE_CHANGED_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(LOCAL_PROFILE_CHANGED_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

let cachedRaw: string | null | undefined;
let cachedProfile: LocalProfile = EMPTY_PROFILE;
function getSnapshot(): LocalProfile {
  const raw = window.localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY);
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedProfile = readLocalProfile();
  }
  return cachedProfile;
}

export function useLocalProfile(): LocalProfile {
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_PROFILE);
}

// Downscale a picked photo to a small square data URL: the sidebar avatar is 32px,
// so 128px covers 4x displays without bloating localStorage.
export function downscaleProfilePhoto(file: File, size = 128): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no 2d context");
        // Centre-crop to a square, then draw scaled.
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolvePromise(canvas.toDataURL("image/png"));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("not an image"));
    };
    img.src = url;
  });
}
