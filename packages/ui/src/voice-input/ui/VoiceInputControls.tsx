import { memo, useEffect, useState } from "react";
import { MicIcon } from "lucide-react";
import {
  TID_V4_COMPOSER_VOICE_INPUT,
  TID_V4_COMPOSER_VOICE_PERMISSION_GUIDE,
  TID_V4_COMPOSER_VOICE_PERMISSION_OPEN_SETTINGS,
  TID_V4_COMPOSER_VOICE_PERMISSION_REAUTHORIZE,
  TID_V4_COMPOSER_VOICE_PERMISSION_RELAUNCH,
  TID_V4_COMPOSER_VOICE_WAVEFORM,
} from "@spark/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
} from "@/components/ui/popover.js";
import { Spinner } from "@/components/ui/spinner.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type {
  ComposerVoiceInput,
  MicrophonePermissionGuide,
  VoiceInputState,
} from "@/voice-input/contract.js";

const TITLE_IDS: Record<VoiceInputState, string> = {
  idle: "voiceInput.button.start",
  requesting: "voiceInput.button.connecting",
  recording: "voiceInput.button.stop",
  finishing: "voiceInput.button.recognizing",
};

// 10 bars of 3px with 4px gaps, plus left and right padding, about 82px, no more than 3 times the button (28px).
const DOT_COUNT = 10;
const SILENT_LEVELS: readonly number[] = Array.from({ length: DOT_COUNT }, () => 0);

/** Peak level -> 0..1: 0 below -50 dBFS, 1 above -10 dBFS. */
function levelOf(peak: number): number {
  if (peak <= 0) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(peak) + 50) / 40));
}

/**
 * Volume waveform: each bar is the peak of one 100ms audio chunk, new data enters from the right; when silent it is a 3px dot.
 * The color takes the Voice Input Recording token of DESIGN.md (the sky color family), and the two themes each adapt.
 * State is updated only inside this component, and the Composer does not re-render with the volume.
 */
const VoiceInputWaveform = memo(function VoiceInputWaveform(props: {
  active: boolean;
  subscribeLevel: ComposerVoiceInput["subscribeLevel"];
}) {
  const { active, subscribeLevel } = props;
  const [levels, setLevels] = useState(SILENT_LEVELS);
  useEffect(() => {
    if (!active) return;
    const unsubscribe = subscribeLevel((peak) =>
      setLevels((previous) => [...previous.slice(1), levelOf(peak)]),
    );
    return () => {
      unsubscribe();
      setLevels(SILENT_LEVELS);
    };
  }, [active, subscribeLevel]);
  return (
    <span
      aria-hidden
      data-testid={TID_V4_COMPOSER_VOICE_WAVEFORM}
      data-voice-active-dots={levels.filter((level) => level > 0).length}
      className="flex h-3.5 items-center gap-1 pr-1 pl-3"
    >
      {levels.map((level, index) => (
        <span
          key={index}
          className="w-0.75 rounded-full bg-voice-input-wave transition-[height] duration-100 ease-out motion-reduce:transition-none"
          style={{ height: `${3 + 11 * level}px` }}
        />
      ))}
    </span>
  );
});

/**
 * The content of the microphone permission guidance overlay (docs/chat/composer-voice-input.md "Permission guidance overlay").
 * mac: open system settings + re-authorize; if a restart is still needed after the reset, only restart Spark is offered. Windows: only open system settings.
 */
function MicrophonePermissionGuideContent(props: { guide: MicrophonePermissionGuide }) {
  const { guide } = props;
  const { intl } = useSparkIntl();
  const restart = guide.phase === "restart-required";
  const mac = guide.os === "mac";
  return (
    <PopoverContent
      side="top"
      align="end"
      className="w-80 gap-3"
      data-testid={TID_V4_COMPOSER_VOICE_PERMISSION_GUIDE}
      data-voice-permission-phase={guide.phase ?? undefined}
      // Neither opening nor closing moves focus: focus and the cursor stay in the input box, consistent with the microphone button not stealing focus.
      onOpenAutoFocus={(event) => event.preventDefault()}
      onCloseAutoFocus={(event) => event.preventDefault()}
    >
      <PopoverHeader>
        <PopoverTitle>
          {intl.formatMessage({
            id: restart ? "voiceInput.permission.restartTitle" : "voiceInput.permission.title",
          })}
        </PopoverTitle>
        <PopoverDescription className="text-ui-sm">
          {intl.formatMessage({
            id: restart
              ? "voiceInput.permission.restartDescription"
              : `voiceInput.permission.description.${guide.os}`,
          })}
        </PopoverDescription>
      </PopoverHeader>
      <div className="flex flex-wrap justify-end gap-2">
        {restart ? (
          <Button
            type="button"
            size="sm"
            data-testid={TID_V4_COMPOSER_VOICE_PERMISSION_RELAUNCH}
            onClick={guide.relaunch}
          >
            {intl.formatMessage({ id: "voiceInput.permission.relaunch" })}
          </Button>
        ) : (
          <>
            <Button
              type="button"
              size="sm"
              variant={mac ? "outline" : "default"}
              data-testid={TID_V4_COMPOSER_VOICE_PERMISSION_OPEN_SETTINGS}
              onClick={guide.openSettings}
            >
              {intl.formatMessage({ id: "voiceInput.action.openPrivacySettings" })}
            </Button>
            {mac ? (
              <Button
                type="button"
                size="sm"
                disabled={guide.busy}
                data-testid={TID_V4_COMPOSER_VOICE_PERMISSION_REAUTHORIZE}
                onClick={guide.reauthorize}
              >
                {guide.busy ? <Spinner className="size-3.5" /> : null}
                {intl.formatMessage({ id: "voiceInput.permission.reauthorize" })}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </PopoverContent>
  );
}

/**
 * The voice input entry of the Composer's right toolbar, located to the left of the send / stop button.
 * When idle it is a microphone button; while recording it expands into a light blue capsule: a blue waveform on the left, a blue stop square on the right (sky color family tokens).
 * The outer container is always rendered, the button does not remount on state switches, and keyboard focus stays on the button.
 * Expand animation: the outer layer of the waveform is a single-column grid, the column width transitions from 0fr to 1fr, and the capsule expands from the button to the left,
 * while the background color and opacity fade in (200ms ease-out). The model selector on the left shifts left smoothly with the width, without jumping.
 */
export const VoiceInputButton = memo(function VoiceInputButton(props: {
  state: VoiceInputState;
  onToggle: () => void;
  subscribeLevel: ComposerVoiceInput["subscribeLevel"];
  permissionGuide: MicrophonePermissionGuide;
  /** The currently effective shortcut label; an empty string when unassigned, and not shown */
  shortcut: string;
  /** Disabled when the input box is unavailable (docs/chat/composer-voice-input.md "Scope") */
  disabled: boolean;
}) {
  const { intl } = useSparkIntl();
  const title = intl.formatMessage({ id: TITLE_IDS[props.state] });
  const active = props.state !== "idle";
  const guide = props.permissionGuide;
  return (
    <Popover
      open={guide.available && guide.phase !== null}
      onOpenChange={(open) => {
        if (!open) guide.close();
      }}
    >
      <PopoverAnchor asChild>
        <span
          className={
            "flex shrink-0 items-center rounded-full transition-colors duration-200 ease-out motion-reduce:transition-none " +
            (active ? "bg-voice-input-surface" : "")
          }
        >
          <span
            data-voice-pill-expanded={active}
            className={
              "grid transition-[grid-template-columns,opacity] duration-200 ease-out motion-reduce:transition-none " +
              (active ? "grid-cols-[1fr] opacity-100" : "grid-cols-[0fr] opacity-0")
            }
          >
            <span className="min-w-0 overflow-hidden">
              {active ? (
                <VoiceInputWaveform
                  active={props.state === "recording"}
                  subscribeLevel={props.subscribeLevel}
                />
              ) : null}
            </span>
          </span>
          <ControlHintTooltip title={title} shortcut={props.shortcut || undefined}>
            <Button
              type="button"
              variant="ghost"
              size="icon-md"
              data-testid={TID_V4_COMPOSER_VOICE_INPUT}
              data-voice-state={props.state}
              aria-label={title}
              aria-pressed={active}
              disabled={props.disabled}
              // While recognizing it waits for the server result and does not respond to clicks; aria-disabled keeps the hover hint.
              aria-disabled={props.state === "finishing" || undefined}
              // Pressing the button does not steal input box focus: the voice text is written at the original cursor, and the user can also keep typing directly to stop voice input.
              onMouseDown={(event) => event.preventDefault()}
              onClick={props.state === "finishing" ? undefined : props.onToggle}
              className="shrink-0 rounded-full"
            >
              {props.state === "idle" ? (
                <MicIcon className="size-4" />
              ) : props.state === "recording" ? (
                <span className="size-2.5 rounded-[3px] bg-voice-input-wave" />
              ) : (
                <Spinner className="size-4" />
              )}
              <span className="sr-only">{title}</span>
            </Button>
          </ControlHintTooltip>
        </span>
      </PopoverAnchor>
      <MicrophonePermissionGuideContent guide={guide} />
    </Popover>
  );
});
