/**
 * The protocol RPC seam of workspace prepare.
 *
 * Reason for splitting out: useWorkspacePrepare.ts keeps only the lightweight, unit-testable decision entry points;
 * here only the workspace presentation is read (mode/slash commands); model-selection facts are provided by the target Host View.
 */
import type { ISparkSessionService } from "@spark/services";
import { type SparkProvider, type SparkWorkspacePrepareResult } from "@spark/shared";
import { getChatErrorMessage } from "@/lib/chatPrepareError.js";
import { logger } from "@/logger.js";
import { sparkWorkspacePresentationToConfigOptions } from "@/lib/sparkSessionProjection.js";

export async function prepareWorkspaceWithSparkSessionService(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  provider: SparkProvider;
  sparkSessionService: Pick<ISparkSessionService, "readWorkspacePresentation">;
}): Promise<SparkWorkspacePrepareResult> {
  const startedAt = Date.now();
  logger.info("[zcode-workspace-presentation] workspace prepare start", {
    workspacePath: params.workspacePath,
    workspaceIdentity: params.workspaceIdentity ?? null,
    provider: params.provider,
  });

  let presentation: Awaited<ReturnType<ISparkSessionService["readWorkspacePresentation"]>>;
  try {
    presentation = await params.sparkSessionService.readWorkspacePresentation({
      workspacePath: params.workspacePath,
      workspaceIdentity: params.workspaceIdentity,
    });
  } catch (error) {
    logger.warn("[zcode-workspace-presentation] readWorkspacePresentation failed", {
      workspacePath: params.workspacePath,
      workspaceIdentity: params.workspaceIdentity ?? null,
      provider: params.provider,
      durationMs: Date.now() - startedAt,
      error: getChatErrorMessage(error),
    });
    throw error;
  }

  const readPresentationDurationMs = Date.now() - startedAt;
  const configOptions = sparkWorkspacePresentationToConfigOptions(presentation.mode);
  const totalDurationMs = Date.now() - startedAt;
  logger.info("[zcode-workspace-presentation] readWorkspacePresentation done", {
    workspacePath: params.workspacePath,
    workspaceIdentity: params.workspaceIdentity ?? null,
    provider: params.provider,
    readPresentationDurationMs,
    totalDurationMs,
    configOptionsCount: configOptions.length,
    modeCurrent: presentation.mode,
  });

  return {
    workspacePath: params.workspacePath,
    preparedSessionId: "",
    version: "ZCode Protocol/1",
    provider: params.provider,
    configOptions,
    slashCommands: presentation.slashCommands,
  };
}
