export interface ImageComposerTarget {
  /** Goes through the existing attachment admission synchronously; returns false on rejection, without sending a message. */
  append: (file: File) => boolean;
}
export interface ImagePreviewSurfaceProps {
  src: string;
  alt: string;
  filename?: string;
  imageTestId?: string;
  onDownload: () => Promise<string | null>;
  downloading: boolean;
  onSaved: () => void;
  onNavigationGuardChange?: (guard: ((proceed: () => void) => void) | null) => void;
  onClose: () => void;
}
