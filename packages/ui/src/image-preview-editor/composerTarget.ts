import type { ImageComposerTarget } from "@/image-preview-editor/contract.js";
const REQUEST_TARGET = "spark:image-preview-composer-target";
interface TargetRequest {
  target: ImageComposerTarget | null;
}
/** Captures the current recipient synchronously. It must not be looked up again after the async export finishes, or it could be appended to another session. */
export function captureImageComposerTarget(
  events: EventTarget = window,
): ImageComposerTarget | null {
  const detail: TargetRequest = { target: null };
  events.dispatchEvent(new CustomEvent<TargetRequest>(REQUEST_TARGET, { detail }));
  return detail.target;
}
export function registerImageComposerTarget(
  target: ImageComposerTarget,
  events: EventTarget = window,
): () => void {
  let active = true;
  const receive = (event: Event) => {
    const request = (event as CustomEvent<TargetRequest>).detail;
    if (request.target) return;
    request.target = { append: (file) => active && target.append(file) };
  };
  events.addEventListener(REQUEST_TARGET, receive);
  return () => {
    active = false;
    events.removeEventListener(REQUEST_TARGET, receive);
  };
}
