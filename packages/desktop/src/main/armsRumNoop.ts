/**
 * F3 (Spark): the ARMS RUM SDK is dropped from the desktop build.
 *
 * Spark never configures an ARMS endpoint (SPARK_ARMS_RUM_ENDPOINT stays empty), so the SDK
 * was never even initialized here; every reporting call site was already inert. This no-op
 * facade keeps those call sites compiling and running unchanged without shipping the ARMS
 * dependency, its pnpm patch, or the @babel/runtime packaging workaround the SDK forced into
 * electron-builder.config.js and scripts/bundle.mjs.
 *
 * The shape mirrors exactly what the main process used: init / sendCustom / sendEvent /
 * setConfig / getConfig / instrumentTRPC, plus client.useReporter (wrapped by
 * appARMSBootstrap.patchReporterForStartupDelivery when an endpoint is configured).
 * Unit tests keep their own richer mock in packages/desktop/test/mocks/armsRumElectronStub.ts.
 */

/** Matches the reporter shape appARMSBootstrap wraps via wrapStartupReporterRequest. */
export interface ArmsRumReporterLike {
  request: (context: unknown, bundle: { events?: unknown[] }) => unknown;
}

export interface ArmsRumClientLike {
  useReporter: (reporter: ArmsRumReporterLike) => void;
}

function noop(): void {}

const armsRumNoop = {
  init: async (_options?: unknown): Promise<void> => {},
  sendCustom: (_payload?: unknown): void => {},
  sendEvent: (_payload?: unknown): void => {},
  setConfig: (_key: string, _value?: unknown): void => {},
  /** The SDK returned its live config; with no SDK there is none, so env is simply absent. */
  getConfig: (): { env?: unknown } => ({}),
  instrumentTRPC: <T>(instance: T): T => instance,
  client: {
    useReporter: noop as (reporter: ArmsRumReporterLike) => void,
  } as ArmsRumClientLike,
};

export default armsRumNoop;
