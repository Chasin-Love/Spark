import { useEffect, useRef } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";

export function useAnimatedResizablePanel({
  open,
  animateWidth = false,
  expandedSize,
  rememberExpandedSize = false,
  resizeOnInitialVisibleMount = true,
}: {
  open: boolean;
  animateWidth?: boolean;
  expandedSize?: string;
  rememberExpandedSize?: boolean;
  resizeOnInitialVisibleMount?: boolean;
}) {
  const panelRef = useRef<PanelImperativeHandle | null>(null);
  const panelElementRef = useRef<HTMLDivElement | null>(null);
  const expandedSizeRef = useRef(expandedSize);
  const hasHandledVisibilityRef = useRef(false);
  // Visibility is still derived from the original toggle; the animation manages only transient styles, no second toggle state.
  const isVisible = open;

  useEffect(() => {
    expandedSizeRef.current = expandedSize;
  }, [expandedSize]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      return;
    }

    if (!hasHandledVisibilityRef.current) {
      hasHandledVisibilityRef.current = true;
      if (isVisible && !resizeOnInitialVisibleMount) {
        // The sidebar's PanelGroup already persists width via layoutId.
        // If this resized to the default on first visible mount, it would overwrite the width the user saved by dragging last time.
        return;
      }
    }

    const element = panelElementRef.current;
    const transition =
      animateWidth && element && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? prepareWidthTransition(element)
        : undefined;
    // Size transitions run only for toggles, keeping window resizes and drags from triggering animation.
    // When the Panel first mounts, react-resizable-panels registers constraints in an internal effect.
    // If we call collapse/expand in the same beat, it occasionally runs before constraint registration finishes, triggering
    // a "Panel constraints not found" crash. Deferred one frame here, so the panel registers before size commands run.
    const rafId = window.requestAnimationFrame(() => {
      const groupWidth =
        transition && element
          ? Array.from(
              element.parentElement!.querySelectorAll<HTMLElement>(":scope > [data-panel]"),
            ).reduce((width, panel) => width + panel.offsetWidth, 0)
          : 0;
      const previousSize = panel.getSize().asPercentage;
      if (isVisible) {
        const nextExpandedSize = expandedSizeRef.current;
        if (nextExpandedSize) {
          panel.resize(nextExpandedSize);
        } else {
          panel.expand();
        }
      } else {
        if (rememberExpandedSize) {
          const currentSize = panel.getSize().asPercentage;
          if (Number.isFinite(currentSize) && currentSize > 0) {
            expandedSizeRef.current = `${currentSize}%`;
          }
        }
        panel.collapse();
      }
      if (transition && element) {
        // getSize's percentage is the Panel owner's target value, while the pixel value is the animating DOM width.
        // Lock expanded content to the target ratio, keeping Tabs/terminal from being squeezed into rewrapping during collapse or a quick reversal.
        const targetSize = isVisible ? panel.getSize().asPercentage : previousSize;
        element.style.setProperty(
          "--side-pane-content-width",
          `${(groupWidth * targetSize) / 100}px`,
        );
        transition.settle();
      }
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      transition?.dispose();
    };
  }, [animateWidth, isVisible, rememberExpandedSize, resizeOnInitialVisibleMount]);

  return {
    panelRef,
    panelElementRef,
    isVisible,
  };
}

const WIDTH_TRANSITION_CLASSES = [
  "transition-[flex-grow]",
  "duration-200",
  "ease-out",
  "motion-reduce:transition-none",
];

function prepareWidthTransition(element: HTMLElement) {
  let active = true;
  let frame = 0;
  element.classList.add(...WIDTH_TRANSITION_CLASSES);
  const dispose = () => {
    if (!active) return;
    active = false;
    window.cancelAnimationFrame(frame);
    element.classList.remove(...WIDTH_TRANSITION_CLASSES);
    element.style.removeProperty("--side-pane-content-width");
  };
  return {
    dispose,
    settle() {
      // Read the real transition after the Panel's target layout commits; completion, cancellation and zero-change all clean up,
      // without guessing the end by a 200ms timer, and an old animation's completion callback must not clean up a new round's styles.
      frame = window.requestAnimationFrame(() => {
        const animations = element
          .getAnimations()
          .filter(
            (animation) =>
              animation instanceof CSSTransition && animation.transitionProperty === "flex-grow",
          );
        void Promise.allSettled(animations.map((animation) => animation.finished)).then(dispose);
      });
    },
  };
}
