import {
  extractAssistantDirectives,
  findAssistantDirectivePrefixStart,
  findMarkdownCodeRanges,
  findUnclosedAssistantDirectiveStart,
} from "@/lib/assistantDirectiveParser.js";

export type SparkFileCitationPreviewKind = "docx" | "xlsx" | "pptx" | "pdf" | "video" | "audio";

export interface SparkFileCitation {
  artifactKind?: string;
  end: number;
  path: string;
  purpose?: string;
  raw: string;
  start: number;
}

export interface SparkFileCitationDirective {
  artifactKind?: string;
  end: number;
  path?: string;
  purpose?: string;
  raw: string;
  start: number;
}

export interface SparkFileCitationProjection {
  visibleText: string;
}

const ARTIFACT_KIND_TO_PREVIEW_KIND: Readonly<
  Record<string, Exclude<SparkFileCitationPreviewKind, "pdf">>
> = {
  audio: "audio",
  document: "docx",
  presentation: "pptx",
  video: "video",
  workbook: "xlsx",
};
const PREVIEW_EXTENSION_TO_KIND: Readonly<Record<string, SparkFileCitationPreviewKind>> = {
  ".docx": "docx",
  ".flac": "audio",
  ".m4a": "audio",
  ".m4v": "video",
  ".mov": "video",
  ".mp3": "audio",
  ".mp4": "video",
  ".ogg": "audio",
  ".opus": "audio",
  ".pdf": "pdf",
  ".pptx": "pptx",
  ".xlsx": "xlsx",
  ".wav": "audio",
  ".webm": "video",
  ".weba": "audio",
};
/**
 * The canonical directive name is `spark-file-citation`.
 * LEGACY COMPAT: the previous name `forge-file-citation` in saved conversations is normalized to the
 * canonical name before parsing. Both names have 5 letters before the dash, so offsets do not move.
 */
export function normalizeFileCitationDirectiveName(content: string): string {
  return content.replace(/(:{1,3})forge-file-citation(?=\{)/giu, "$1spark-file-citation");
}

const SPARK_FILE_CITATION_DIRECTIVE_NAME = "spark-file-citation";
const SPARK_FILE_CITATION_SINGLE_COLON_PREFIX_LENGTH = ":spark".length;
const SPARK_FILE_CITATION_SYNTAX = {
  allowSingleColon: true,
  allowSmartQuotes: true,
  allowTripleColon: true,
} as const;

export function extractSparkFileCitationDirectives(rawContent: string): SparkFileCitationDirective[] {
  const content = normalizeFileCitationDirectiveName(rawContent);
  return extractAssistantDirectives(
    content,
    SPARK_FILE_CITATION_DIRECTIVE_NAME,
    SPARK_FILE_CITATION_SYNTAX,
  ).map((directive) => ({
    start: directive.start,
    end: directive.end,
    raw: directive.raw,
    ...(directive.parameters?.path?.trim() ? { path: directive.parameters.path.trim() } : {}),
    ...(directive.parameters?.purpose !== undefined
      ? { purpose: directive.parameters.purpose }
      : {}),
    ...(directive.parameters?.artifact_kind !== undefined
      ? { artifactKind: directive.parameters.artifact_kind }
      : {}),
  }));
}

export function extractSparkFileCitations(content: string): SparkFileCitation[] {
  return extractSparkFileCitationDirectives(content).flatMap((directive) =>
    directive.path
      ? [
          {
            ...directive,
            path: directive.path,
          },
        ]
      : [],
  );
}

/**
 * Hides an unclosed citation only at the streaming tail. A complete citation continues to be handed to the remark plugin to project as a body link,
 * and whether a card is generated is still decided by the terminal-state row gate. If abnormal model output has already broken to a new line and continued the body, the original text is kept, to avoid
 * one instruction missing a `}` swallowing all of the following answer; protocol samples inside code blocks also do not take part in hiding.
 */
export function projectSparkFileCitations(
  rawContent: string,
  options: { streaming: boolean },
): SparkFileCitationProjection {
  const content = normalizeFileCitationDirectiveName(rawContent);
  if (!options.streaming || !content) return { visibleText: content };

  const protectedRanges = findMarkdownCodeRanges(content);
  const unclosedStart = findUnclosedAssistantDirectiveStart(
    content,
    SPARK_FILE_CITATION_DIRECTIVE_NAME,
    protectedRanges,
    SPARK_FILE_CITATION_SYNTAX,
  );
  if (unclosedStart === null) {
    const prefixStart = findAssistantDirectivePrefixStart(
      content,
      ["code-comment", SPARK_FILE_CITATION_DIRECTIVE_NAME],
      protectedRanges,
      {
        minimumSingleColonPrefixLength: SPARK_FILE_CITATION_SINGLE_COLON_PREFIX_LENGTH,
        singleColonDirectiveNames: [SPARK_FILE_CITATION_DIRECTIVE_NAME],
        tripleColonDirectiveNames: [SPARK_FILE_CITATION_DIRECTIVE_NAME],
      },
    );
    return prefixStart === null
      ? { visibleText: content }
      : { visibleText: content.slice(0, prefixStart) };
  }

  return {
    visibleText: content.slice(0, unclosedStart),
  };
}

function inferPreviewKindFromPath(path: string): SparkFileCitationPreviewKind | null {
  const normalizedPath = path.trim().toLowerCase();
  for (const [extension, kind] of Object.entries(PREVIEW_EXTENSION_TO_KIND)) {
    if (normalizedPath.endsWith(extension)) return kind;
  }
  return null;
}

export function resolveSparkFileCitationPreviewKind(params: {
  artifactKind?: string;
  path: string;
}): SparkFileCitationPreviewKind | null {
  const inferredKind = inferPreviewKindFromPath(params.path);
  if (params.artifactKind === undefined) return inferredKind;

  const artifactKind = ARTIFACT_KIND_TO_PREVIEW_KIND[params.artifactKind.trim().toLowerCase()];
  return artifactKind && artifactKind === inferredKind ? artifactKind : null;
}
