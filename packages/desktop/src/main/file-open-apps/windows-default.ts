import { win32 } from "node:path";
import type { NativeFileApplication } from "./contract.js";

export interface WindowsDefaultAssociation {
  progId?: string | null;
  appId?: string | null;
  executable?: string | null;
}
export interface WindowsFileApplication extends NativeFileApplication {
  progId?: string | null;
  appId?: string | null;
}

const identifier = (value: unknown): string =>
  typeof value === "string" ? value.trim().toLowerCase() : "";
const executable = (value: unknown): string =>
  typeof value === "string" && win32.isAbsolute(value) ? win32.normalize(value).toLowerCase() : "";

/** Use only the Shell's effective default identity; never treat a raw UserChoice or display name as the effective default. */
export function applyWindowsDefaultAssociation(
  applications: readonly WindowsFileApplication[],
  association?: WindowsDefaultAssociation | null,
): NativeFileApplication[] {
  let candidates = [...applications];
  let selectedKey = "";
  if (association) {
    const comparisons = [
      {
        expected: identifier(association.progId),
        actual: (app: WindowsFileApplication) => identifier(app.progId),
      },
      {
        expected: identifier(association.appId),
        actual: (app: WindowsFileApplication) => identifier(app.appId),
      },
      {
        expected: executable(association.executable),
        actual: (app: WindowsFileApplication) => executable(app.key),
      },
    ];
    for (const comparison of comparisons) {
      if (!comparison.expected) continue;
      const matching = candidates.filter((app) => comparison.actual(app) === comparison.expected);
      if (!matching.length) continue;
      candidates = matching;
      const keys = new Set(matching.map((app) => executable(app.key) || identifier(app.key)));
      if (keys.size === 1) {
        selectedKey = [...keys][0]!;
        break;
      }
    }
  }
  // Handlers like SVG's Edge have no exe path, and comparing only exe used to miss the mark; ProgID/AppID recognizes them.
  // Also drop stale input markers; when it cannot be uniquely confirmed, rather leave the default unmarked than fall back to a same-named app or a leftover UserChoice.
  return applications.map((app) => ({
    ...app,
    isDefault: Boolean(selectedKey && (executable(app.key) || identifier(app.key)) === selectedKey),
  }));
}
