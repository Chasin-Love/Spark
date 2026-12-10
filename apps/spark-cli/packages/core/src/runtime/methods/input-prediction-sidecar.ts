// Input prediction sidecar (phone remote control ghost hint): generate candidates from the recent session context + an optional draft,
// for use by the v4 read-only query v4/conversation/inputPrediction. For the spec see
// docs/web-remote-control/mobile-input-prediction.md。
//
// This file holds only prompts, pure functions and one orchestration shell; the model execution surface is injected by the caller
// (bootstrap via app.generateWorkspaceText, querySource=input_prediction), and unit tests do not depend on the runtime.
import {
  INPUT_PREDICTION_MAX_CANDIDATES,
  INPUT_PREDICTION_MAX_TEXT_CHARS,
} from "@spark/shared/zcode-protocol-v4";

export const INPUT_PREDICTION_QUERY_SOURCE = "input_prediction";

/** Upper limit for one model call on the CLI side. A late ghost hint has no value, so it is shorter than the 60s of general auxiliary generation. */
export const INPUT_PREDICTION_MODEL_TIMEOUT_MS = 20_000;
/** Context assembly: the last 6 rounds (full user input + assistant final reply truncated to 800 characters). */
export const INPUT_PREDICTION_CONTEXT_TURNS = 6;
export const INPUT_PREDICTION_ASSISTANT_MAX_CHARS = 800;
/** Total context budget (characters); when exceeded, truncate from the oldest. */
export const INPUT_PREDICTION_CONTEXT_MAX_CHARS = 6_000;
/** Decision threshold: show only when the top candidate confidence >= 0.80 (better none than a bad one). */
export const INPUT_PREDICTION_CONFIDENCE_THRESHOLD = 0.8;
/** When the draft is empty, predict the "next input"; at least 2 rounds of real user input are needed. */
export const INPUT_PREDICTION_NEXT_INPUT_MIN_TURNS = 2;
/** When the draft is non-empty, predict the continuation; at least 1 round of real user input is needed. */
export const INPUT_PREDICTION_DRAFT_MIN_TURNS = 1;
/** Dedupe looks only at the last 2 real user inputs: what the user just sent is not predicted again. */
const RECENT_USER_INPUT_DEDUPE_COUNT = 2;

export interface InputPredictionTurnContext {
  /** The full real user input. */
  userText: string;
  /** The assistant final reply of this round; null when there is no reply. */
  assistantText: string | null;
}

export interface InputPredictionCandidate {
  text: string;
  confidence: number;
}

export interface InputPredictionOutcome {
  decision: "show" | "suppress_below_threshold" | "suppress_no_context";
  candidates: InputPredictionCandidate[];
  topConfidence: number;
}

export type InputPredictionModelMessage = { role: "system" | "user"; content: string };

export type InputPredictionModelCall = (
  messages: InputPredictionModelMessage[],
  options: { abortSignal: AbortSignal; querySource: string },
) => Promise<{ text: string }>;

const OUTPUT_FORMAT_RULE = `- Output exactly one JSON object: no markdown code fences, no extra text:
{"candidates":[{"text":"...","confidence":0.0},{"text":"...","confidence":0.0},{"text":"...","confidence":0.0}]}`;

const CONFIDENCE_RULE = `- Each candidate carries a confidence (0 to 1 decimal): how sure you are the user would really write this. Spread the three confidences apart; calibration beats optimism, so give a low score when unsure.`;

// Empty draft: predict the next complete input.
const NEXT_INPUT_SYSTEM_PROMPT = `You are an input predictor. Given the multi-turn conversation context below, predict the next input this user is likely to send.

This is a prediction task, not a conversation. Never answer, execute, or continue the conversation; only output predictions.

Rules:
- Generate exactly 3 candidates, ordered by confidence, highest first.
- Each candidate is one line the user themselves would say (a follow-up question, instruction, confirmation, etc.), a single line of at most ${INPUT_PREDICTION_MAX_TEXT_CHARS} characters, in the user's language, not phrased like an assistant reply.
${CONFIDENCE_RULE}
${OUTPUT_FORMAT_RULE}`;

// Non-empty draft: predict the part to follow after the draft.
const DRAFT_SYSTEM_PROMPT = `You are an input completer. Given the multi-turn conversation context below and the draft the user is typing, predict what the user will write next after the draft.

This is a completion task, not a conversation. Never answer, execute, or continue the conversation; only output completions.

Rules:
- Generate exactly 3 candidates, ordered by confidence, highest first.
- text contains only the new content appended after the end of the draft; do not repeat the draft itself; a single line of at most ${INPUT_PREDICTION_MAX_TEXT_CHARS} characters, in the draft's language.
- If the draft ends mid-word, start text from the remainder of that word.
${CONFIDENCE_RULE}
${OUTPUT_FORMAT_RULE}`;

/** Draft normalization: pure whitespace counts as no draft. */
export function normalizeInputPredictionDraft(draft: string | undefined): string {
  return draft && draft.trim().length > 0 ? draft : "";
}

/** The minimum number of real user input rounds the current mode needs. */
export function inputPredictionMinTurns(draft: string): number {
  return draft.length > 0 ? INPUT_PREDICTION_DRAFT_MIN_TURNS : INPUT_PREDICTION_NEXT_INPUT_MIN_TURNS;
}

/** Assemble context: the last N rounds, user full text + assistant truncated, with the total budget truncated from the oldest. */
export function buildInputPredictionContext(
  turns: readonly InputPredictionTurnContext[],
  options?: { maxTurns?: number; assistantMaxChars?: number; totalMaxChars?: number },
): string {
  const maxTurns = options?.maxTurns ?? INPUT_PREDICTION_CONTEXT_TURNS;
  const assistantMaxChars = options?.assistantMaxChars ?? INPUT_PREDICTION_ASSISTANT_MAX_CHARS;
  const totalMaxChars = options?.totalMaxChars ?? INPUT_PREDICTION_CONTEXT_MAX_CHARS;
  const blocks = turns.slice(-maxTurns).map((turn) => {
    const assistant = turn.assistantText ?? "";
    const bounded =
      assistant.length > assistantMaxChars ? `${assistant.slice(0, assistantMaxChars)}…` : assistant;
    return `User: ${turn.userText}\nAssistant: ${bounded || "(no reply)"}`;
  });
  const text = blocks.join("\n\n");
  // Keep the latest context: when over budget, drop the oldest part.
  return text.length > totalMaxChars ? text.slice(text.length - totalMaxChars) : text;
}

/** Model input: system prompt + user context (draft mode appends the draft). */
export function buildInputPredictionMessages(
  turns: readonly InputPredictionTurnContext[],
  draft: string,
): InputPredictionModelMessage[] {
  const context = buildInputPredictionContext(turns);
  if (draft.length === 0) {
    return [
      { role: "system", content: NEXT_INPUT_SYSTEM_PROMPT },
      { role: "user", content: context },
    ];
  }
  return [
    { role: "system", content: DRAFT_SYSTEM_PROMPT },
    { role: "user", content: `${context}\n\n[Draft the user is typing]\n${draft}` },
  ];
}

/** JSON cleaning tolerance: strip think segments, code fences, trailing commas, and explanatory text before and after. */
export function parseInputPredictionResponse(raw: string): InputPredictionCandidate[] | null {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const parsed = tryParseCandidates(withoutThinking) ?? tryParseCandidates(stripJsonArtifacts(withoutThinking));
  if (!parsed) return null;
  const cleaned = parsed.filter(
    (candidate) => candidate.text.length > 0 && Number.isFinite(candidate.confidence),
  );
  return cleaned.length > 0 ? cleaned : null;
}

function tryParseCandidates(text: string): InputPredictionCandidate[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const candidates = (parsed as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return null;
  const result: InputPredictionCandidate[] = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const { text, confidence } = candidate as { text?: unknown; confidence?: unknown };
    if (typeof text === "string" && typeof confidence === "number") {
      result.push({ text, confidence });
    }
  }
  return result;
}

function stripJsonArtifacts(text: string): string {
  const fenced = text.match(/^```[ \t]*(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i);
  let candidate = (fenced?.[1] ?? text).trim().replace(/,\s*([}\]])/g, "$1");
  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  if (first >= 0 && last > first) candidate = candidate.slice(first, last + 1);
  return candidate;
}

/**
 * Converge the candidate from the model into "the text that follows the draft":
 * - make it single-line;
 * - when the model repeated the draft, strip the draft prefix;
 * - trim both ends when there is no draft, and only the end when there is a draft (a space at the start of a continuation is meaningful),
 *   but when the draft ends with whitespace the continuation no longer starts with whitespace;
 * - truncate to the limit: the wire format counts by UTF-16 length (zod .max), and truncation does not split a surrogate pair.
 */
export function toInputPredictionSuffix(rawText: string, draft: string): string {
  let text = rawText.replace(/[\r\n]+/g, " ");
  if (draft.length === 0) {
    text = text.trim();
  } else {
    const trimmedDraft = draft.trimEnd();
    if (text.startsWith(draft)) text = text.slice(draft.length);
    else if (trimmedDraft.length > 0 && text.startsWith(trimmedDraft)) {
      text = text.slice(trimmedDraft.length);
    }
    text = text.trimEnd();
    if (/\s$/.test(draft)) text = text.trimStart();
  }
  if (text.length <= INPUT_PREDICTION_MAX_TEXT_CHARS) return text;
  let bounded = "";
  for (const codePoint of text) {
    if (bounded.length + codePoint.length > INPUT_PREDICTION_MAX_TEXT_CHARS) break;
    bounded += codePoint;
  }
  return bounded.trimEnd();
}

/**
 * Post-filter + decision:
 * - not enough rounds -> suppress_no_context;
 * - converge to the continuation text, and drop whitespace-only;
 * - drop if equal to one of the last 2 real user inputs (by full text, case/whitespace insensitive);
 * - among candidates with the same text keep only the one with higher confidence;
 * - take the top 3 by confidence descending; top >= threshold -> show, otherwise suppress_below_threshold.
 */
export function decideInputPrediction(input: {
  rawCandidates: readonly InputPredictionCandidate[];
  draft: string;
  recentUserInputs: readonly string[];
  turnCount: number;
  threshold?: number;
}): InputPredictionOutcome {
  const { draft } = input;
  if (input.turnCount < inputPredictionMinTurns(draft)) {
    return { decision: "suppress_no_context", candidates: [], topConfidence: 0 };
  }
  const threshold = input.threshold ?? INPUT_PREDICTION_CONFIDENCE_THRESHOLD;
  const recent = new Set(
    input.recentUserInputs.slice(-RECENT_USER_INPUT_DEDUPE_COUNT).map(normalizeForDedupe),
  );
  const byKey = new Map<string, InputPredictionCandidate>();
  for (const candidate of input.rawCandidates) {
    const confidence = Math.min(1, Math.max(0, candidate.confidence));
    const text = toInputPredictionSuffix(candidate.text, draft);
    if (text.trim().length === 0) continue;
    const key = normalizeForDedupe(draft + text);
    if (recent.has(key)) continue;
    const existing = byKey.get(key);
    if (!existing || existing.confidence < confidence) byKey.set(key, { text, confidence });
  }
  const candidates = Array.from(byKey.values())
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, INPUT_PREDICTION_MAX_CANDIDATES);
  const topConfidence = candidates[0]?.confidence ?? 0;
  return {
    decision:
      candidates.length > 0 && topConfidence >= threshold ? "show" : "suppress_below_threshold",
    candidates,
    topConfidence,
  };
}

/** Dedupe normalization: lowercase + remove all whitespace. */
function normalizeForDedupe(text: string): string {
  return text.toLowerCase().replace(/\s+/g, "");
}

/**
 * Orchestration shell: one auxiliary model call. Timeout and external cancel are merged into one signal;
 * even if the model execution surface does not respond to the signal in time, stop waiting immediately when the signal fires.
 * Failures are thrown upward, and the caller decides on degradation (errors are not swallowed here).
 */
export async function generateInputPredictionCandidates(input: {
  turns: readonly InputPredictionTurnContext[];
  draft: string;
  callModel: InputPredictionModelCall;
  abortSignal?: AbortSignal;
  timeoutMs?: number;
}): Promise<InputPredictionCandidate[] | null> {
  const timeoutSignal = AbortSignal.timeout(input.timeoutMs ?? INPUT_PREDICTION_MODEL_TIMEOUT_MS);
  const abortSignal = input.abortSignal
    ? AbortSignal.any([input.abortSignal, timeoutSignal])
    : timeoutSignal;
  const result = await raceAbort(
    input.callModel(buildInputPredictionMessages(input.turns, input.draft), {
      abortSignal,
      querySource: INPUT_PREDICTION_QUERY_SOURCE,
    }),
    abortSignal,
  );
  return parseInputPredictionResponse(result.text);
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
