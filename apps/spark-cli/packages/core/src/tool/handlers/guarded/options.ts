import type { CommandWord } from "./word.js";

export type OptionArity = "flag" | "value" | "optional";
export type OptionTable = Readonly<Record<string, OptionArity>>;
export interface ParsedOptions {
  flags: string[];
  operands: CommandWord[];
  unsupported: boolean;
}

/**
 * The scan policy must be declared explicitly by the caller; there is no default.
 * - ordering: wrapper/pre-arguments stop at the first operand; the target command itself allows options and operands interleaved.
 * - unknown: a wrapper hitting an unknown option cannot guess where the real command starts, so it can only abort;
 *   the target command's existence rules (rm -rf, --delete, --force) do not lapse because of one more unknown word;
 *   continue only marks unsupported, consumes no next word, enters no flags, letting the caller converge "hit first".
 */
export interface OptionScanPolicy {
  ordering: "stop-at-operand" | "interspersed";
  unknown: "abort" | "continue";
}

export const WRAPPER_SCAN: OptionScanPolicy = {
  ordering: "stop-at-operand",
  unknown: "abort",
};
export const COMMAND_SCAN: OptionScanPolicy = {
  ordering: "interspersed",
  unknown: "continue",
};

/** Bounded option grammar: first consume the argument values of declared arity; unknown options get no arity guess. */
export function parseOptions(
  words: CommandWord[],
  table: OptionTable,
  policy: OptionScanPolicy,
): ParsedOptions {
  const result: ParsedOptions = { flags: [], operands: [], unsupported: false };
  let ended = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (!ended && !word.dynamic && word.value === "--") {
      ended = true;
      continue;
    }
    if (ended || word.dynamic || !word.value.startsWith("-") || word.value === "-") {
      result.operands.push(word);
      if (policy.ordering === "stop-at-operand") {
        result.operands.push(...words.slice(i + 1));
        break;
      }
      continue;
    }
    const long = word.value.startsWith("--");
    const equals = word.value.indexOf("=");
    const names = long
      ? [equals < 0 ? word.value : word.value.slice(0, equals)]
      : Array.from(word.value.slice(1), (c) => `-${c}`);
    for (let n = 0; n < names.length; n++) {
      const name = names[n]!;
      const arity = table[name];
      const attached = long ? equals >= 0 : n < names.length - 1;
      // Root cause (2026-09-17 review): unknown options used to return directly, discarding the already-recognized -r/-f in `rm -rfx`,
      // and the whole command fell back to silent YOLO execution. abort is now reserved for wrapper/pre-arguments.
      if (!arity || (arity === "flag" && long && attached)) {
        result.unsupported = true;
        if (policy.unknown === "abort") return result;
        continue;
      }
      result.flags.push(name);
      if (arity === "value" && !attached) {
        if (!words[++i]) result.unsupported = true;
      }
      if (arity !== "flag") break;
    }
  }
  return result;
}

export function optionTable(flags: string, values = "", optional = ""): OptionTable {
  return Object.fromEntries([
    ...flags
      .split(/\s+/)
      .filter(Boolean)
      .map((name) => [name, "flag"]),
    ...values
      .split(/\s+/)
      .filter(Boolean)
      .map((name) => [name, "value"]),
    ...optional
      .split(/\s+/)
      .filter(Boolean)
      .map((name) => [name, "optional"]),
  ]);
}

export function enabled(flags: string[], yes: string[], no: string[] = []): boolean {
  let result = false;
  for (const flag of flags) {
    if (yes.includes(flag)) result = true;
    if (no.includes(flag)) result = false;
  }
  return result;
}

/** Hit-first: return the rule on a reliable hit; else unsupported if an unknown option was met; else supported-without-hit. */
export function settleRule(
  rule: string | false,
  parsed: Pick<ParsedOptions, "unsupported">,
): string | false | undefined {
  return rule || (parsed.unsupported ? undefined : false);
}
