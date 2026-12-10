import type { FileStat } from "@spark/shared";

/** Read port of the Host that owns the file. Paths keep that Host's semantics and are not converted to local paths. */
export interface FileCopySource {
  stat(params: { path: string }): Promise<Pick<FileStat, "type" | "size" | "mtimeMs">>;
  readFileRange(params: { path: string; offset: number; length: number }): Promise<Uint8Array>;
}
