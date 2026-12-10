export interface E2ERendererBridgeRootHooks {
  beforeAll: () => Promise<void>;
}

export function createE2ERendererBridgeRootHooks(
  runPreflight: () => Promise<void>,
  readBeforeSessionError: () => unknown = () => null,
): E2ERendererBridgeRootHooks {
  return {
    // Bug root cause: WDIO config hooks resolve after recording an ordinary exception, unable to stop a bad session from running cases.
    // Use Mocha's native root hook, making a preflight rejection a real root-hook failure.
    async beforeAll() {
      const beforeSessionError = readBeforeSessionError();
      if (beforeSessionError !== null) {
        throw new Error(
          `e2e-before-session infra failure: ${formatErrorMessage(beforeSessionError)}`,
          beforeSessionError instanceof Error ? { cause: beforeSessionError } : undefined,
        );
      }
      await runPreflight();
    },
  };
}

function formatErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
