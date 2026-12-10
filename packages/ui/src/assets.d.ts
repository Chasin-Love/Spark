declare module "*.css";
declare module "*.mp3";
declare module "*.png";
declare module "*.svg";
declare module "*.webp";

// Vite's `?url` asset import (e.g. the pdf.js worker), returning the bundled asset URL string.
declare module "*?url" {
  const src: string;
  export default src;
}
