import { decodeFilePathUriEscapes, isAbsoluteFilePath, joinFilePath } from "@/lib/path.js";
import { stripBalancedAssistantPathQuotes } from "@/lib/assistantPathQuotes.js";

/** One line range inside a file link (1-based; keeps the written start/end lines verbatim; validation and clipping happen when the preview opens). */
export interface MarkdownFileLinkLineRange {
  startLine: number;
  endLine: number;
}

interface ParsedMarkdownFileLink {
  path: string;
  /** The start line of the first range; kept for callers that care only about a single line. lineRanges is the sole source of line-number info. */
  lineNumber: number | null;
  columnNumber: number | null;
  /** `:42` → [42-42]; `:30-35`, `#L30-L35` → [30-35]; `:30,40-42` → [30-30, 40-42]. An empty array when there is no line number. */
  lineRanges: MarkdownFileLinkLineRange[];
}

export interface MarkdownFileLinkResolveOptions {
  /** The user Home reported by the current workspace Host; the Renderer never reads the local Home itself. */
  homePath?: string;
}

const LINE_AND_COLUMN_SUFFIX_RE = /^(?<path>.+):(?<line>\d+):(?<column>\d+)$/;
// `:42`, `:30-35`, `:30,40`, `:30-35,40-42`: parsed as line numbers only when the whole suffix consists of digits, `-` and ``,`,
// so a Windows drive letter `C:/a.ts` and other ordinary filenames containing colons never hit.
const LINE_RANGES_SUFFIX_RE = /^(?<path>.+):(?<ranges>\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)$/;
// Bugfix: `#L30-L35` used to take only the start line, the end line was dropped, and the preview highlighted only line 30; here the end line is captured too.
const HASH_LINE_SUFFIX_RE = /^(?<path>.+)#L(?<line>\d+)(?:-L?(?<endLine>\d+))?$/i;
const FILE_URL_PROTOCOL_RE = /^file:\/\//i;
const HARDEN_SAFE_WINDOWS_ABSOLUTE_PATH_RE = /^\/[a-zA-Z]:\//;
const COMMON_UNIX_ABSOLUTE_ROOT_SEGMENTS = new Set([
  "Applications",
  "Library",
  "System",
  "Users",
  "Volumes",
  "bin",
  "boot",
  "dev",
  "etc",
  "home",
  "lib",
  "lib64",
  "media",
  "mnt",
  "opt",
  "private",
  "proc",
  "root",
  "run",
  "sbin",
  "srv",
  "sys",
  "tmp",
  "usr",
  "var",
]);

function isWorkspaceRelativeFileHref(href: string): boolean {
  return href.startsWith("./");
}

function normalizeHomeRelativePath(path: string): string | null {
  if (path.startsWith("./~/") || path.startsWith("./~\\")) {
    return path.slice(2);
  }
  return /^~[\\/]/.test(path) ? path : null;
}

function isHomeRelativeFilePath(path: string): boolean {
  return normalizeHomeRelativePath(path) !== null;
}

function isUnsupportedNamedHomePath(path: string): boolean {
  return /^~[^\\/]+[\\/]/.test(path);
}

function resolveHomeRelativeFilePath(path: string, homePath: string | undefined): string | null {
  const homeRelativePath = normalizeHomeRelativePath(path);
  if (!homeRelativePath || !homePath || !isAbsoluteFilePath(homePath)) {
    return null;
  }

  const separator = homePath.includes("\\") && !homePath.includes("/") ? "\\" : "/";
  return joinFilePath(homePath, homeRelativePath.slice(2).replace(/[\\/]/g, separator));
}

function isBareWorkspaceRelativeFileHref(href: string): boolean {
  if (
    !href ||
    href.startsWith("/") ||
    href.startsWith("#") ||
    href.startsWith("../") ||
    /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(href)
  ) {
    return false;
  }

  return href.includes("/") || href.includes("\\");
}

function isAbsoluteMarkdownFileHref(rawHref: string, normalizedHref: string): boolean {
  return (
    isAbsoluteFilePath(rawHref) ||
    isAbsoluteFilePath(normalizedHref) ||
    normalizedHref.startsWith("//")
  );
}

function isLikelyUnixAbsoluteFilePath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//")) {
    return false;
  }

  const firstSegment = path.slice(1).split("/")[0];
  return Boolean(firstSegment && COMMON_UNIX_ABSOLUTE_ROOT_SEGMENTS.has(firstSegment));
}

function isPathInsideWorkspaceRoot(path: string, workspacePath: string): boolean {
  const normalizedPath = path.replace(/\\/g, "/").replace(/\/$/, "");
  const normalizedWorkspacePath = workspacePath.replace(/\\/g, "/").replace(/\/$/, "");
  return (
    normalizedPath === normalizedWorkspacePath ||
    normalizedPath.startsWith(`${normalizedWorkspacePath}/`)
  );
}

function parseFileUrlPath(path: string): string | null {
  if (!FILE_URL_PROTOCOL_RE.test(path)) {
    return null;
  }

  try {
    const url = new URL(path);
    if (url.protocol !== "file:") {
      return null;
    }

    const decodedPathname = decodeFilePathUriEscapes(url.pathname);
    if (/^\/[a-zA-Z]:\//.test(decodedPathname)) {
      return decodedPathname.slice(1);
    }

    if (url.hostname && url.hostname !== "localhost") {
      return `//${url.hostname}${decodedPathname}`;
    }

    return decodedPathname;
  } catch {
    return null;
  }
}

function normalizeMarkdownFilePath(path: string): string {
  return parseFileUrlPath(path) ?? decodeFilePathUriEscapes(path);
}

export function normalizeWorkspaceRelativeFilePath(relativePath: string): string | null {
  const segments: string[] = [];
  for (const segment of relativePath.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (segments.length === 0) {
        // Checking only whether the path starts with ../ is not enough: nested climbs escape the workspace after joining.
        // Here, before the Renderer issues stat/checkFilesExist, a cross-platform lexical normalization is done, and a root underflow is rejected outright.
        return null;
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }

  return segments.join("/");
}

function resolveContainedWorkspaceRelativePath(
  workspacePath: string,
  relativePath: string,
): string | null {
  const normalizedRelativePath = normalizeWorkspaceRelativeFilePath(relativePath);
  if (normalizedRelativePath === null) return null;

  const separator = workspacePath.includes("\\") && !workspacePath.includes("/") ? "\\" : "/";
  return joinFilePath(workspacePath, normalizedRelativePath.replaceAll("/", separator));
}

function parseLineRangesSuffix(ranges: string): MarkdownFileLinkLineRange[] {
  return ranges.split(",").map((segment) => {
    const [start, end] = segment.split("-");
    const startLine = Number.parseInt(start!, 10);
    return { startLine, endLine: end === undefined ? startLine : Number.parseInt(end, 10) };
  });
}

function withLineRanges(
  path: string,
  lineRanges: MarkdownFileLinkLineRange[],
  columnNumber: number | null = null,
): ParsedMarkdownFileLink {
  return {
    path: normalizeMarkdownFilePath(path),
    lineNumber: lineRanges[0]?.startLine ?? null,
    columnNumber,
    lineRanges,
  };
}

export function parseMarkdownFileLinkTarget(href: string): ParsedMarkdownFileLink {
  // Decoded once, only at the path normalization stage; an early decode at the entry would turn `%2520` into `%20`,
  // which normalizeMarkdownFilePath would then decode into a space, breaking a literal percent-escape inside a filename.
  const normalizedHref = stripBalancedAssistantPathQuotes(href).replace(/\\/g, "/");
  const withHashLineMatch = normalizedHref.match(HASH_LINE_SUFFIX_RE);
  if (withHashLineMatch?.groups) {
    const { path, line, endLine } = withHashLineMatch.groups;
    if (path && line) {
      const startLine = Number.parseInt(line, 10);
      return withLineRanges(path, [
        { startLine, endLine: endLine ? Number.parseInt(endLine, 10) : startLine },
      ]);
    }
  }

  const withLineAndColumnMatch = normalizedHref.match(LINE_AND_COLUMN_SUFFIX_RE);
  if (withLineAndColumnMatch?.groups) {
    const { path, line, column } = withLineAndColumnMatch.groups;
    if (path && line && column) {
      const startLine = Number.parseInt(line, 10);
      return withLineRanges(path, [{ startLine, endLine: startLine }], Number.parseInt(column, 10));
    }
  }

  // Bugfix: `a.ts:30-35` used to miss the single-line regex, and the whole `a.ts:30-35` was treated as the filename, so the file would not open.
  const withLineRangesMatch = normalizedHref.match(LINE_RANGES_SUFFIX_RE);
  if (withLineRangesMatch?.groups) {
    const { path, ranges } = withLineRangesMatch.groups;
    if (path && ranges) {
      return withLineRanges(path, parseLineRangesSuffix(ranges));
    }
  }

  return withLineRanges(normalizedHref, []);
}

export function resolveMarkdownFileLink(
  workspacePath: string | undefined,
  href: string,
  options: MarkdownFileLinkResolveOptions = {},
): ParsedMarkdownFileLink | null {
  // A local file link in a chat message may now be either a workspace-relative path like `./src/app.ts`
  // or an absolute path + line number like `/abs/path/app.ts:30`.
  // Treating a leading `/` as a workspace subpath would have an absolute path re-prefixed with the workspace,
  // and `:30` would mix into the filename too. Here the optional line number is split off first, then "relative path" and "absolute path" are parsed separately.
  const parsedTarget = parseMarkdownFileLinkTarget(href);

  if (isUnsupportedNamedHomePath(parsedTarget.path)) {
    return null;
  }

  const homePath = resolveHomeRelativeFilePath(parsedTarget.path, options.homePath);
  if (isHomeRelativeFilePath(parsedTarget.path)) {
    return homePath
      ? {
          ...parsedTarget,
          path: homePath,
        }
      : null;
  }

  if (HARDEN_SAFE_WINDOWS_ABSOLUTE_PATH_RE.test(parsedTarget.path)) {
    // `/C:/...` is only the internal format for bypassing harden inside the Windows Markdown rendering pipeline.
    // The old guard treated only a drive-letter workspace as Windows, missing the UNC that the unified path utilities already support.
    // A Windows workspace may be a drive letter or a backslash UNC; a Unix path starting with `/` must still be rejected.
    if (!workspacePath || workspacePath.startsWith("/") || !isAbsoluteFilePath(workspacePath)) {
      return null;
    }
    return {
      ...parsedTarget,
      path: parsedTarget.path.slice(1),
    };
  }

  if (
    isWorkspaceRelativeFileHref(parsedTarget.path) ||
    isBareWorkspaceRelativeFileHref(parsedTarget.path)
  ) {
    if (!workspacePath) {
      return null;
    }

    const relativePath = isWorkspaceRelativeFileHref(parsedTarget.path)
      ? parsedTarget.path.slice(2)
      : parsedTarget.path;
    if (!relativePath) {
      return null;
    }

    const containedPath = resolveContainedWorkspaceRelativePath(workspacePath, relativePath);
    if (!containedPath) return null;

    return {
      ...parsedTarget,
      path: containedPath,
    };
  }

  if (
    workspacePath &&
    parsedTarget.path.startsWith("/") &&
    !isLikelyUnixAbsoluteFilePath(parsedTarget.path)
  ) {
    // Remote workspaces commonly have non-system roots like `/workspace` or `/repo`.
    // If the link is already inside the current workspace, it must not be joined again as a Markdown-root-relative path.
    if (isPathInsideWorkspaceRoot(parsedTarget.path, workspacePath)) {
      return parsedTarget;
    }
    // Streamdown/rehype-harden normalizes `./flappy.html` into `/flappy.html`.
    // Here a leading `/` means a markdown-root-relative link, not the system root; otherwise it would wrongly go stat `/flappy.html`.
    const containedPath = resolveContainedWorkspaceRelativePath(
      workspacePath,
      parsedTarget.path.slice(1),
    );
    if (!containedPath) return null;
    return {
      ...parsedTarget,
      path: containedPath,
    };
  }

  if (isAbsoluteMarkdownFileHref(href, parsedTarget.path)) {
    return parsedTarget;
  }

  return null;
}
