import { useLayoutEffect, useRef } from "react";

function toolbarOverflow(root: HTMLElement): number {
  const available = root.querySelector<HTMLElement>("[data-composer-leading-actions]");
  const content = root.querySelector<HTMLElement>("[data-composer-leading-content]");
  if (!available || !content) return 0;
  const trailing = root.querySelector<HTMLElement>("[data-composer-trailing-actions]");
  const contentWidth = content.getBoundingClientRect().width;
  const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 12;
  return Math.max(
    0,
    contentWidth - available.getBoundingClientRect().width,
    trailing
      ? contentWidth +
          trailing.getBoundingClientRect().width +
          gap -
          root.getBoundingClientRect().width
      : 0,
  );
}

/**
 * Owns only the DOM layout projection; permission, Plan and CUA business state are still managed by the existing hooks.
 * iconOnly: a single-row input has no fixed toolbar width to measure, so it goes straight to the last level in the same order (icons only).
 */
export function fitComposerToolbar(root: HTMLElement, { iconOnly = false } = {}) {
  const available = root.querySelector<HTMLElement>("[data-composer-leading-actions]");
  const content = root.querySelector<HTMLElement>("[data-composer-leading-content]");
  if (!available || !content) return;
  const controls = root.querySelectorAll<HTMLElement>("[data-composer-collapse-priority]");
  // Measure from the full layout every time, to keep each button's independent observer from fighting for space, and to also cover language and async entry changes.
  delete root.dataset.composerModelIcon;
  delete root.dataset.composerProviderCompact;
  for (const control of controls) delete control.dataset.composerCompact;
  const overflow = iconOnly ? () => Number.POSITIVE_INFINITY : () => toolbarOverflow(root);
  // The extension slot (composer.status) collapses first; after that four levels collapse the Computer, mode, Plan and think text in turn, and the verdicts must not be merged.
  for (const priority of ["extension", "0", "1", "2", "3"]) {
    if (overflow() <= 0) return;
    for (const control of controls) {
      if (control.dataset.composerCollapsePriority === priority) {
        control.dataset.composerCompact = "true";
      }
    }
  }
  if (overflow() <= 0) return;
  // The merged entry keeps the green bar at the last level, and does not enter the old standalone Think's stage of dropping the green bar.
  if (root.querySelector("[data-composer-combined-model]")) {
    root.dataset.composerModelIcon = "true";
    return;
  }
  if (root.querySelector(".composer-provider-prefix")) {
    root.dataset.composerProviderCompact = "true";
  }
  if (overflow() <= 0) return;
  const thought = root.querySelector<HTMLElement>("[data-composer-thought-control]");
  if (thought) thought.dataset.composerCompact = "icon";
  // Re-measure after think drops the green bar; if only this much width is missing, keep the full model name.
  if (overflow() <= 0) return;
  root.dataset.composerModelIcon = "true";
}

export function useComposerToolbarFit({ iconOnly = false } = {}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const update = () => {
      if (iconOnly) {
        fitComposerToolbar(root, { iconOnly });
        return;
      }
      if (!root.parentElement || root.getBoundingClientRect().width <= 0) return;
      // Every width change in the panel animation notifies the observer; when the full layout already fits, cloning/inserting a copy only adds style recalculation.
      // An existing compressed state must keep measuring the full copy, so it can expand correctly when space returns or language or model changes.
      if (
        !root.dataset.composerModelIcon &&
        !root.dataset.composerProviderCompact &&
        !root.querySelector("[data-composer-compact]") &&
        toolbarOverflow(root) <= 0
      )
        return;
      // Try expanding on an invisible copy, to avoid real buttons shifting back and forth during measurement, losing hover or closing a Tooltip.
      const probe = root.cloneNode(true) as HTMLElement;
      probe.setAttribute("aria-hidden", "true");
      probe.inert = true;
      Object.assign(probe.style, {
        position: "absolute",
        visibility: "hidden",
        pointerEvents: "none",
        width: `${root.getBoundingClientRect().width}px`,
        left: "0",
        top: "0",
      });
      root.parentElement.append(probe);
      try {
        fitComposerToolbar(probe);
        for (const key of ["composerModelIcon", "composerProviderCompact"]) {
          if (probe.dataset[key]) root.dataset[key] = probe.dataset[key];
          else delete root.dataset[key];
        }
        const live = root.querySelectorAll<HTMLElement>("[data-composer-collapse-priority]");
        const measured = probe.querySelectorAll<HTMLElement>("[data-composer-collapse-priority]");
        live.forEach((control, index) => {
          if (measured[index]?.dataset.composerCompact) {
            control.dataset.composerCompact = measured[index].dataset.composerCompact;
          } else delete control.dataset.composerCompact;
        });
      } finally {
        probe.remove();
      }
    };
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    const observe = () => {
      resize?.disconnect();
      resize?.observe(root);
      for (const element of root.querySelectorAll<HTMLElement>(
        "[data-composer-leading-actions], [data-composer-leading-content], [data-composer-trailing-actions]",
      ))
        resize?.observe(element);
      update();
    };
    // Do not observe the layout attribute itself, to prevent writing data-composer-compact from causing recursive measurement.
    const mutations = new MutationObserver(observe);
    mutations.observe(root, { childList: true, subtree: true, characterData: true });
    observe();
    return () => {
      resize?.disconnect();
      mutations.disconnect();
    };
  }, [iconOnly]);
  return ref;
}
