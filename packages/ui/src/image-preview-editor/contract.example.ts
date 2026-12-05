import type { ImageComposerTarget } from "@/image-preview-editor/contract.js";
/** The recipient follows the existing attachment API; no send command may be called from here. */
export const exampleImageComposerTarget: ImageComposerTarget = {
  append: (file) => file.type === "image/png",
};
