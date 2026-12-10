"use client";

import { useEffect, useId, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { cn } from "@/components/lib/utils.js";
import { formatRunningWorkDuration } from "@/lib/workDuration.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import {
  LOADER_CYCLE_MS,
  loaderFrame,
  loaderMorph,
  staticLoaderDots,
  type LoaderDot,
} from "./chat-loading-yinyang.js";

export interface ChatLoadingProps extends ComponentPropsWithoutRef<"div"> {
  loading: boolean;
  initialElapsedMs?: number;
  size?: "default" | "sm";
}

// The sphere morphs into the Spark yin-yang (dots, two tones). All maths lives in
// chat-loading-yinyang.ts so it can be tested; this component only applies the result.
export function ChatLoadingOrbs() {
  const groupRef = useRef<SVGGElement>(null);
  const glowRef = useRef<SVGCircleElement>(null);
  const gradientId = useId();
  useEffect(() => {
    const dots = Array.from(groupRef.current?.querySelectorAll("circle") ?? []);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frameId = 0;
    let startedAt = performance.now();
    const apply = (frameDots: readonly LoaderDot[], glow: number) => {
      dots.forEach((dot, index) => {
        const item = frameDots[index];
        if (!item) return;
        dot.setAttribute("cx", item[0].toFixed(2));
        dot.setAttribute("cy", item[1].toFixed(2));
        dot.setAttribute("r", item[2].toFixed(2));
        dot.setAttribute("opacity", item[3].toFixed(2));
      });
      glowRef.current?.setAttribute("opacity", glow.toFixed(2));
    };
    const frame = (now: number) => {
      const elapsed = (now - startedAt) % LOADER_CYCLE_MS;
      const morph = loaderMorph(elapsed);
      apply(loaderFrame(now, elapsed), 0.03 + 0.11 * morph);
      frameId = window.requestAnimationFrame(frame);
    };
    const updateMotion = () => {
      window.cancelAnimationFrame(frameId);
      if (reducedMotion.matches) {
        apply(staticLoaderDots(), 0.12);
      } else {
        startedAt = performance.now();
        frameId = window.requestAnimationFrame(frame);
      }
    };
    updateMotion();
    reducedMotion.addEventListener("change", updateMotion);
    return () => {
      window.cancelAnimationFrame(frameId);
      reducedMotion.removeEventListener("change", updateMotion);
    };
  }, []);
  const initial = staticLoaderDots();
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      className="size-5 shrink-0 overflow-visible text-foreground"
    >
      <defs>
        <radialGradient id={gradientId}>
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.4" />
          <stop offset="70%" stopColor="currentColor" stopOpacity="0.08" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle ref={glowRef} cx="10" cy="10" r="11.5" fill={`url(#${gradientId})`} opacity="0.2" />
      <g
        ref={groupRef}
        fill="currentColor"
        style={{
          filter:
            "drop-shadow(0 0 0.4px color-mix(in srgb, currentColor 32%, transparent)) drop-shadow(0 0 1.4px color-mix(in srgb, currentColor 14%, transparent))",
        }}
      >
        {initial.map((item, index) => (
          <circle key={index} cx={item[0]} cy={item[1]} r={item[2]} opacity={item[3]} />
        ))}
      </g>
    </svg>
  );
}

export function ChatLoading({
  loading,
  initialElapsedMs = 0,
  className,
  size: _size,
  ...props
}: ChatLoadingProps) {
  const { intl, locale } = useSparkIntl();
  const [elapsedMs, setElapsedMs] = useState(initialElapsedMs);
  const baselineRef = useRef<{ elapsedMs: number; startedAt: number } | null>(null);
  useEffect(() => {
    if (!loading) {
      baselineRef.current = null;
      return;
    }
    const now = performance.now();
    const previous = baselineRef.current;
    baselineRef.current = {
      elapsedMs: Math.max(
        initialElapsedMs,
        previous ? previous.elapsedMs + now - previous.startedAt : 0,
      ),
      startedAt: now,
    };
  }, [loading, initialElapsedMs]);
  useEffect(() => {
    if (!loading) return;
    // Frequently changing upstream durations used to cancel the timer over and over, starving the callback; the calibration baseline is separated from the refresh lifecycle.
    const tick = () => {
      const baseline = baselineRef.current;
      if (baseline) setElapsedMs(baseline.elapsedMs + performance.now() - baseline.startedAt);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [loading]);
  if (!loading) return null;
  return (
    <div
      role="status"
      aria-label={intl.formatMessage({ id: "common.loading" })}
      data-forge-chat-loading-animate="true"
      {...props}
      className={cn("inline-flex w-fit items-center gap-2", className)}
    >
      {/* Keeps the same 16px icon slot as the summary, so text alignment does not change when the animation is swapped. */}
      <span data-chat-loading-icon className="flex size-4 shrink-0 items-center justify-center">
        <ChatLoadingOrbs />
      </span>
      <span className="animated-gradient-text animated-gradient-text-foreground text-ui-base font-normal motion-reduce:animate-none!">
        {intl.formatMessage({ id: "chat.loading.working" })}
      </span>
      <span
        aria-hidden="true"
        className="font-mono text-ui-caption tabular-nums text-foreground-subtle"
      >
        {formatRunningWorkDuration(
          elapsedMs,
          (descriptor) => intl.formatMessage(descriptor),
          locale,
        )}
      </span>
    </div>
  );
}
