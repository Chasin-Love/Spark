import { constants } from "node:os";
import { Emitter, type Event } from "@spark/rpc";

interface CloseEventController {
  event: Event<number>;
  fire(code: number): void;
}

export function createCloseEventController(): CloseEventController {
  const emitter = new Emitter<number>();
  let closed = false;
  let closeCode = 0;

  const event: Event<number> = (listener) => {
    // a remote command can exit instantly, before the caller subscribes to onClose.
    // if the event only does "live dispatch" with no replay, waitForClose would wait forever, surfacing as a stuck connection.
    // replay the last close code to late subscribers here, avoiding the race losing the event.
    if (closed) {
      queueMicrotask(() => {
        listener(closeCode);
      });
      return { dispose() {} };
    }

    return emitter.event(listener);
  };

  const fire = (code: number) => {
    if (closed) {
      return;
    }
    closed = true;
    closeCode = code;
    emitter.fire(code);
    emitter.dispose();
  };

  return { event, fire };
}

/** failure value when no exit code is available, matching the exit code an OpenSSH client uses when it receives no exit-status. */
const UNKNOWN_REMOTE_EXIT_CODE = 255;

/**
 * Normalizes child_process / ssh2 exit arguments into one exit code.
 *
 * Bug cause: all three Backends were written as `code ?? 0`. When a process is killed by a signal, code is null,
 * and an ssh2 channel without exit-status closes with no code either, so downloads, extractions and
 * updates killed with kill -9 were all treated as successful. Follow shell convention here: 128 + signal number; 255 when there is no exit information at all.
 */
export function resolveRemoteExitCode(
  code: number | null | undefined,
  signal: string | null | undefined,
): number {
  if (typeof code === "number") {
    return code;
  }
  const signalNumber = signal
    ? constants.signals[signal as keyof typeof constants.signals]
    : undefined;
  return typeof signalNumber === "number" ? 128 + signalNumber : UNKNOWN_REMOTE_EXIT_CODE;
}
