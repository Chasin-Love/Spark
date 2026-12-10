import type { FileCopySource } from "@/file-menu/contract.js";

/** The existing fileService already satisfies the read contract, so no second copy of file state is needed. */
export function fileCopySourceExample(source: FileCopySource): FileCopySource {
  return source;
}
