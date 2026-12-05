import type { ExecutionShellSelection } from "@spark/contracts";

// The provider-visible embedded branch is already on by default; the execution layer injects the find()/grep() alias only in a session shell
// that explicitly supports POSIX shell functions.
const ENABLE_EMBEDDED_SEARCH_BASH_PRELUDE = true;

export function shouldInjectEmbeddedSearchBashPrelude(): boolean {
  return ENABLE_EMBEDDED_SEARCH_BASH_PRELUDE;
}

export function supportsEmbeddedSearchShellSelection(
  selection: ExecutionShellSelection | undefined,
): boolean {
  return selection?.dialect === "posix" || selection?.dialect === "git-bash";
}
