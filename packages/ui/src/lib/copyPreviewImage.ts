import { readBoundedImageBlob } from "@/lib/imagePreviewDownload.js";

export function copyPreviewImage(image: HTMLImageElement): Promise<void> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard?.write ||
    typeof ClipboardItem === "undefined"
  ) {
    return Promise.reject(new Error("Image clipboard is unavailable"));
  }
  if (!image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) {
    return Promise.reject(new Error("Preview image is not loaded"));
  }
  const png = (async () => {
    let source = image;
    let objectUrl: string | undefined;
    try {
      const url = new URL(image.currentSrc || image.src, window.location.href);
      if (
        (url.protocol === "https:" || url.protocol === "http:") &&
        url.origin !== window.location.origin
      ) {
        // A cross-origin <img> can display but pollutes the canvas. Copy only the bounded bytes CORS allows reading,
        // and do not modify the original image's crossorigin attribute, so a preview that could display is not broken.
        const blob = await readBoundedImageBlob(url.href);
        objectUrl = URL.createObjectURL(blob);
        source = new Image();
        source.src = objectUrl;
        await source.decode();
      }
      if (source.naturalWidth * source.naturalHeight > 32_000_000)
        throw new Error("Image exceeds clipboard canvas limit");
      const canvas = document.createElement("canvas");
      canvas.width = source.naturalWidth;
      canvas.height = source.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Image canvas is unavailable");
      context.drawImage(source, 0, 0);
      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed"))),
          "image/png",
        ),
      );
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  })();
  // Safari may lose user activation after an async conversion; submit the Promise-carrying ClipboardItem inside the click stack.
  return navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}
