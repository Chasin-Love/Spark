import type { Terminal } from "@xterm/xterm";

/** Phone 229 input is committed by the native input event, to avoid competing with xterm's timed textarea reads. */
export function attachTerminalMobileInput(term: Terminal, isWindowsDesktop: boolean) {
  const root = term.element;
  const textarea = term.textarea;
  const mobile =
    /Android|iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isWindowsDesktop || !mobile || !root || !textarea)
    return { handleKeyEvent: () => true, dispose() {} };

  let ownsInput = false;
  let composition: "idle" | "active" | "committing" = "idle";
  const reset = () => {
    ownsInput = false;
  };
  const handleKeyEvent = (event: KeyboardEvent) => {
    // A keypress with a character is sent by xterm; hand the transaction back, to avoid the following newline input sending Enter once more.
    if (event.type === "keypress" && (event.charCode || event.which)) reset();
    if (event.type !== "keydown") return true;
    ownsInput =
      event.keyCode === 229 &&
      !event.isComposing &&
      composition === "idle" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey;
    // Keep xterm's keyDownSeen, for the original input dedup after compositionend;
    // only stop 229 from starting the timed read. The corresponding plain input is committed exclusively in the capture below.
    // No preventDefault, keeping the browser's native behavior of updating the textarea.
    return !ownsInput;
  };
  const submit = (event: Event, text: string) => {
    ownsInput = false;
    event.stopPropagation();
    textarea.value = "";
    // Reuse onData's only write chain, so that after a keep-alive remount the current PTY connection is still used.
    term.input(text, true);
  };
  const onInput = (event: Event) => {
    const input = event as InputEvent;
    if (event.target !== textarea || !ownsInput || composition !== "idle" || input.isComposing)
      return;
    if (input.inputType === "insertText" && input.data) submit(event, input.data);
    // A phone Enter key may produce only 229 + insertLineBreak; after taking over 229 the Enter semantics must be completed here.
    else if (input.inputType === "insertLineBreak") submit(event, "\r");
    else if (input.inputType === "deleteContentBackward") submit(event, "\x7f");
    else if (input.inputType === "deleteContentForward") submit(event, "\x1b[3~");
    else reset();
  };
  const onBeforeInput = (event: Event) => {
    const input = event as InputEvent;
    if (event.target !== textarea || !ownsInput || composition !== "idle" || input.isComposing)
      return;
    // Committed text is not left in the hidden textarea; a native delete in an empty textarea may produce no input,
    // so the delete is consumed in beforeinput, to avoid swallowing the terminal backspace.
    if (input.inputType === "deleteContentBackward" || input.inputType === "deleteContentForward") {
      event.preventDefault();
      submit(event, input.inputType === "deleteContentBackward" ? "\x7f" : "\x1b[3~");
    }
  };
  const onCompositionStart = () => {
    composition = "active";
    reset();
  };
  const onCompositionEnd = (event: CompositionEvent) => {
    // xterm reads the textarea in the round after compositionend. Until it emits onData, the
    // original composition chain still holds the input, to avoid the immediately following 229 character clearing Chinese text not yet committed.
    composition = event.data ? "committing" : "idle";
  };
  const compositionCommit = term.onData((data) => {
    // The PTY's status queries are also answered via onData, and an ESC control response must not be treated as a Chinese commit.
    if (composition === "committing" && getPlainTerminalInputText(data)) composition = "idle";
  });
  root.addEventListener("beforeinput", onBeforeInput, true);
  root.addEventListener("input", onInput, true);
  textarea.addEventListener("compositionstart", onCompositionStart);
  textarea.addEventListener("compositionend", onCompositionEnd);
  textarea.addEventListener("blur", reset);
  textarea.addEventListener("paste", reset);
  return {
    handleKeyEvent,
    dispose() {
      compositionCommit.dispose();
      root.removeEventListener("beforeinput", onBeforeInput, true);
      root.removeEventListener("input", onInput, true);
      textarea.removeEventListener("compositionstart", onCompositionStart);
      textarea.removeEventListener("compositionend", onCompositionEnd);
      textarea.removeEventListener("blur", reset);
      textarea.removeEventListener("paste", reset);
    },
  };
}

export interface PendingTerminalInputFallback {
  handled: boolean;
  text: string;
}

export interface TerminalInputFallbackKeydownCandidate {
  kind: "text" | "imeCommit";
  text: string | null;
  eventTimeStamp: number;
  recordedAt: number;
}

export interface TerminalInputFallbackHandledData {
  consumed: boolean;
  data: string;
  keydownEventTimeStamp: number;
  kind: "text" | "imeCommit" | "recentData";
  recordedAt: number;
}

export function createPendingTerminalInputFallback(text: string): PendingTerminalInputFallback {
  return {
    handled: false,
    text,
  };
}

function isPlainTerminalInputData(data: string): boolean {
  // Control input such as arrow keys produces ESC sequences, for example "\x1b[D".
  // Ordinary characters in these sequences must not take part in the composed input fallback matching, otherwise real text still to be filled in might be misjudged as handled.
  return Array.from(data).every((char) => {
    const code = char.codePointAt(0);
    return code !== undefined && code >= 0x20 && code !== 0x7f;
  });
}

function getPlainTerminalInputText(data: string): string | null {
  if (data.includes("\u001b")) {
    return null;
  }

  let text = "";
  for (const char of Array.from(data)) {
    const code = char.codePointAt(0);
    if (code !== undefined && code >= 0x20 && code !== 0x7f) {
      text += char;
    }
  }

  return text.length > 0 ? text : null;
}

function getHandledFallbackData(params: {
  candidate: TerminalInputFallbackKeydownCandidate;
  data: string;
}): string | null {
  if (params.candidate.kind === "imeCommit") {
    // When a third-party input method such as Sogou commits a candidate word with Enter, xterm's onData may merge the Chinese and
    // the Enter control character in the same chunk (for example "Chinese text\r"). Judging the whole chunk as non-plain would make
    // the later textarea input fallback write the Chinese once more; here printable text is extracted only on the IME commit key path.
    return getPlainTerminalInputText(params.data);
  }

  if (!isPlainTerminalInputData(params.data) || params.candidate.text !== params.data) {
    return null;
  }

  return params.data;
}

export function createTerminalInputFallbackKeydownCandidate(params: {
  eventTimeStamp: number;
  key: string;
  now: number;
}): TerminalInputFallbackKeydownCandidate | null {
  if (params.key === "Enter" || params.key === "Process") {
    // Third-party Chinese input methods such as Sogou on Windows often commit candidate words with Enter/Process.
    // At that time xterm may already have emitted the Chinese through onData, and then the textarea input still holds the same composed text;
    // here the commit key timestamp is kept, so that the later plain onData can be deduped against the input of the same beat, avoiding another fallback write.
    return {
      eventTimeStamp: params.eventTimeStamp,
      kind: "imeCommit",
      recordedAt: params.now,
      text: null,
    };
  }

  if (params.key.length !== 1 || !isPlainTerminalInputData(params.key)) {
    return null;
  }

  return {
    eventTimeStamp: params.eventTimeStamp,
    kind: "text",
    recordedAt: params.now,
    text: params.key,
  };
}

export function markTerminalInputFallbackHandled(
  pending: readonly PendingTerminalInputFallback[],
  data: string,
): void {
  const handledText = isPlainTerminalInputData(data) ? data : getPlainTerminalInputText(data);
  if (!handledText) {
    return;
  }

  let remainingData = handledText;
  for (const item of pending) {
    if (item.handled || item.text.length === 0) {
      continue;
    }
    const index = remainingData.indexOf(item.text);
    if (index === -1) {
      continue;
    }
    item.handled = true;
    remainingData = remainingData.slice(0, index) + remainingData.slice(index + item.text.length);
  }
}

export function recordTerminalInputFallbackHandledData(params: {
  candidate: TerminalInputFallbackKeydownCandidate | null;
  data: string;
  history: readonly TerminalInputFallbackHandledData[];
  maxAgeMs: number;
  now: number;
}): {
  history: TerminalInputFallbackHandledData[];
  usedCandidate: boolean;
} {
  const retainedHistory = params.history.filter(
    (item) => params.now - item.recordedAt <= params.maxAgeMs,
  );
  const candidate = params.candidate;
  if (!candidate || params.now - candidate.recordedAt > params.maxAgeMs) {
    return {
      history: retainedHistory,
      usedCandidate: false,
    };
  }

  const data = getHandledFallbackData({ candidate, data: params.data });
  if (!data) {
    return {
      history: retainedHistory,
      usedCandidate: false,
    };
  }

  return {
    history: [
      ...retainedHistory,
      {
        consumed: false,
        data,
        keydownEventTimeStamp: candidate.eventTimeStamp,
        kind: candidate.kind,
        recordedAt: params.now,
      },
    ],
    usedCandidate: true,
  };
}

export function recordTerminalInputFallbackRecentData(params: {
  data: string;
  history: readonly TerminalInputFallbackHandledData[];
  maxAgeMs: number;
  now: number;
}): TerminalInputFallbackHandledData[] {
  // When Sogou input method commits a candidate word, xterm may first write the Chinese through onData, and only afterwards dispatch
  // the textarea composed input; this path has no stable keydown candidate, and can only dedup with a very short window of recentData.
  const retainedHistory = params.history.filter(
    (item) => params.now - item.recordedAt <= params.maxAgeMs,
  );
  const data = isPlainTerminalInputData(params.data)
    ? params.data
    : getPlainTerminalInputText(params.data);
  if (!data) {
    return retainedHistory;
  }

  return [
    ...retainedHistory,
    {
      consumed: false,
      data,
      keydownEventTimeStamp: params.now,
      kind: "recentData",
      recordedAt: params.now,
    },
  ];
}

export function consumeTerminalInputFallbackHandledData(params: {
  history: readonly TerminalInputFallbackHandledData[];
  inputEventTimeStamp: number;
  maxAgeMs: number;
  maxInputDelayMs: number;
  now: number;
  pending: PendingTerminalInputFallback;
}): void {
  const matched = params.history.find(
    (item) =>
      !item.consumed &&
      params.now - item.recordedAt <= params.maxAgeMs &&
      params.pending.text === item.data &&
      (item.kind === "recentData"
        ? params.now - item.recordedAt <= params.maxInputDelayMs
        : params.inputEventTimeStamp >= item.keydownEventTimeStamp &&
          params.inputEventTimeStamp - item.keydownEventTimeStamp <=
            (item.kind === "imeCommit" ? params.maxAgeMs : params.maxInputDelayMs)),
  );
  if (!matched) {
    return;
  }

  matched.consumed = true;
  params.pending.handled = true;
}

export function resolveTerminalInputFallbackAction(params: {
  pending: PendingTerminalInputFallback;
  textareaValue: string;
}): {
  shouldClearTextarea: boolean;
  shouldWrite: boolean;
} {
  const hasTextareaValue = params.textareaValue.length > 0;
  const shouldWrite = !params.pending.handled && hasTextareaValue;
  return {
    shouldClearTextarea: hasTextareaValue && (params.pending.handled || shouldWrite),
    shouldWrite,
  };
}
