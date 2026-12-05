import type { ComposerToolbarLayoutContract } from "@/composer-toolbar-layout/contract.js";

/** The layout function is provided by an existing entry point, introducing no second observer or state. */
export function exampleComposerToolbarLayout(
  contract: ComposerToolbarLayoutContract,
  root: HTMLElement,
): void {
  contract.fit(root);
}
