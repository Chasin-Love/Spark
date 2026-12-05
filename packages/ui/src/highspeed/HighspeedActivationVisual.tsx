import { memo, useCallback, useEffect, useState } from "react";
import { FloatingParticles } from "@/components/ui/floating-particles.js";
import { HighSpeedDiffusionCanvas } from "@/v4/highspeed/HighSpeedDiffusionCanvas.js";

type HighspeedVisualPhase = "diffusing" | "handoff" | "stable";

const HIGHSPEED_HANDOFF_FALLBACK_MS = 1_000;

/**
 * Renders only the visual layer of the Highspeed input shell; activation eligibility, validity period and model are still decided by the external card snapshot.
 */
export const HighspeedComposerBackground = memo(function HighspeedComposerBackground({
  animated,
  onModelTransitionStart,
}: {
  /**
   * Whether this is an activation entrance newly hit by a draw. A restored entrance mounts directly from stable and does not mount the spreading Canvas;
   * the entrance mode takes effect only on mount, and the host uses cardId as the key.
   */
  animated: boolean;
  onModelTransitionStart: () => void;
}) {
  const [phase, setPhase] = useState<HighspeedVisualPhase>(animated ? "diffusing" : "stable");
  const handleHandoffStart = useCallback(() => setPhase("handoff"), []);
  const handleDiffusionComplete = useCallback(() => setPhase("stable"), []);

  useEffect(() => {
    if (phase !== "handoff") return;
    // Bug root cause: when the window goes to the background or the Renderer is busy, the Canvas opacity transitionend may be lost,
    // and the animation state would stay at handoff forever, so the purple border and shadow that take effect only in stable disappear together.
    // The normal path is still closed out exactly by transitionend; the timeout only pushes a state machine that lost the event to the stable state.
    const fallbackTimer = window.setTimeout(handleDiffusionComplete, HIGHSPEED_HANDOFF_FALLBACK_MS);
    return () => window.clearTimeout(fallbackTimer);
  }, [handleDiffusionComplete, phase]);

  return (
    <div
      data-testid="highspeed-composer-background"
      data-phase={phase}
      aria-hidden="true"
      className="highspeed-composer-background pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
    >
      {phase !== "stable" ? (
        <HighSpeedDiffusionCanvas
          onModelTransitionStart={onModelTransitionStart}
          onHandoffStart={handleHandoffStart}
          onComplete={handleDiffusionComplete}
        />
      ) : null}
      <FloatingParticles className="highspeed-particle-layer z-0" settled={!animated} />
    </div>
  );
});
