import type { TuiSubmitPromptResult } from "@spark/tui";
import type { CommandCenterDeps, TuiSubmitOptions } from "../types.js";

type ParsedExpertCommand =
  | {
      action: "resume" | "status" | "stop";
      runId?: string;
      yolo?: boolean;
    }
  | {
      action: "start";
      task: string;
      yolo?: boolean;
    };

export async function handleExpertCommand(
  args: string,
  deps: CommandCenterDeps,
  options: TuiSubmitOptions,
): Promise<TuiSubmitPromptResult> {
  const app = await deps.getApp();
  const parsed = parseExpertCommandArgs(args);

  if (parsed.action === "status") {
    if (!app.expertWorkflowStatus) {
      return {
        mode: deps.getMode?.(),
        response: "Expert workflow is not available in this client.",
      };
    }
    const result = await app.expertWorkflowStatus({
      abortSignal: options.abortSignal,
      runId: parsed.runId,
    });
    return {
      mode: deps.getMode?.(),
      response: result.response,
      traceId: result.traceId ?? app.traceId,
    };
  }

  if (parsed.action === "stop") {
    if (!app.stopExpertWorkflow) {
      return {
        mode: deps.getMode?.(),
        response: "Expert workflow is not available in this client.",
      };
    }
    const result = await app.stopExpertWorkflow({
      abortSignal: options.abortSignal,
      runId: parsed.runId,
    });
    return {
      mode: deps.getMode?.(),
      response: result.response,
      traceId: result.traceId ?? app.traceId,
    };
  }

  if (parsed.action === "resume") {
    if (!app.resumeExpertWorkflow) {
      return {
        mode: deps.getMode?.(),
        response: "Expert workflow is not available in this client.",
      };
    }
    if (deps.setMode && parsed.yolo) {
      await deps.setMode("yolo");
    }
    const result = await app.resumeExpertWorkflow({
      abortSignal: options.abortSignal,
      onEvent: options.onEvent,
      runId: parsed.runId,
    });
    return {
      mode: deps.getMode?.(),
      response: result.response,
      traceId: result.traceId ?? app.traceId,
    };
  }

  if (!app.runExpertWorkflow) {
    return {
      mode: deps.getMode?.(),
      response: "Expert workflow is not available in this client.",
    };
  }
  // Permission mode is never raised silently: yolo only on an explicit --yolo flag.
  if (deps.setMode && parsed.yolo) {
    await deps.setMode("yolo");
  }
  const task = parsed.action === "start" ? parsed.task : "";
  const result = await app.runExpertWorkflow(
    {
      task,
    },
    {
      abortSignal: options.abortSignal,
      onEvent: options.onEvent,
    },
  );
  return {
    mode: deps.getMode?.(),
    response: result.response,
    traceId: result.traceId ?? app.traceId,
  };
}

function parseExpertCommandArgs(args: string): ParsedExpertCommand {
  let trimmed = args.trim();
  let yolo = false;
  const flag = /^--yolo(\s+|$)/i.exec(trimmed);
  if (flag) {
    yolo = true;
    trimmed = trimmed.slice(flag[0].length).trim();
  }
  if (trimmed.length === 0) {
    return { action: "status" };
  }

  const firstWhitespace = trimmed.search(/\s/);
  const first = firstWhitespace === -1 ? trimmed : trimmed.slice(0, firstWhitespace);
  const rest = firstWhitespace === -1 ? "" : trimmed.slice(firstWhitespace + 1).trim();
  const action = first.toLowerCase();

  if (action === "status" || action === "resume") {
    return {
      action,
      runId: rest || undefined,
      yolo,
    };
  }
  if (action === "stop" || action === "cancel") {
    return {
      action: "stop",
      runId: rest || undefined,
    };
  }

  return {
    action: "start",
    task: trimmed,
    yolo,
  };
}
