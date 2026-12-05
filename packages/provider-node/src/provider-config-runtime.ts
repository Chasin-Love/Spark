import {
  ProviderConfigService,
  type ProviderConfigLayerSnapshot,
  type ProviderConfigLayerUpdate,
} from "@spark/provider";
import { NodeSparkBuiltinProviderConfigSource } from "./zcode-builtin-provider-config-source.js";
import {
  EndpointScopedSparkBuiltinSource,
  type EndpointScopedSparkBuiltinSourceOptions,
} from "./endpoint-scoped-zcode-builtin-source.js";
import {
  SparkBuiltinRemoteSynchronizer,
  type SparkBuiltinRemoteSynchronizerOptions,
  type SparkBuiltinRefreshResult,
} from "./zcode-builtin-remote-synchronizer.js";
import {
  NodePersonalProviderConfigRepository,
  type PersonalProviderConfigRecoveryEvent,
} from "./personal-provider-config-repository.js";

export interface NodeProviderConfigRuntimeOptions {
  readonly sparkBuiltinFilePath: string;
  readonly sparkBuiltinActiveFilePath?: string;
  readonly zcodeBuiltinRemote?: Omit<SparkBuiltinRemoteSynchronizerOptions, "source">;
  readonly zcodeBuiltinEnvironment?: Omit<
    EndpointScopedSparkBuiltinSourceOptions,
    "bundledFilePath"
  >;
  readonly onSparkBuiltinRefreshError?: (error: unknown) => void;
  readonly onPersonalConfigRecovery?: (event: PersonalProviderConfigRecoveryEvent) => void;
  readonly onPersonalConfigPollingError?: (error: unknown) => void;
  readonly personalFilePath: string;
  readonly personalPollingIntervalMs?: number | false;
  readonly importLegacy?: (
    zcodeBuiltin: ProviderConfigLayerSnapshot,
  ) => Promise<ProviderConfigLayerUpdate | null>;
  readonly watch?: boolean;
}

/** Assembles the Spark Built-in/Personal Config runtime boundary shared within one Node.js process. */
export class NodeProviderConfigRuntime {
  readonly configService: ProviderConfigService;
  readonly #sparkBuiltinSource:
    | NodeSparkBuiltinProviderConfigSource
    | EndpointScopedSparkBuiltinSource;
  readonly #personalRepository: NodePersonalProviderConfigRepository;
  readonly #remoteSynchronizer?: SparkBuiltinRemoteSynchronizer;
  readonly #onRemoteRefreshError?: (error: unknown) => void;
  #startPromise: Promise<void> | null = null;
  #disposed = false;
  readonly #checkListeners = new Set<() => Promise<void>>();
  #checkTimer: ReturnType<typeof setInterval> | null = null;
  #checkInFlight: Promise<void> | null = null;

  constructor(options: NodeProviderConfigRuntimeOptions) {
    this.#sparkBuiltinSource = options.zcodeBuiltinEnvironment
      ? new EndpointScopedSparkBuiltinSource({
          bundledFilePath: options.sparkBuiltinFilePath,
          ...options.zcodeBuiltinEnvironment,
        })
      : new NodeSparkBuiltinProviderConfigSource({
          bundledFilePath: options.sparkBuiltinFilePath,
          activeFilePath: options.sparkBuiltinActiveFilePath,
          watch: options.watch,
        });
    this.#remoteSynchronizer =
      options.zcodeBuiltinRemote &&
      this.#sparkBuiltinSource instanceof NodeSparkBuiltinProviderConfigSource
        ? new SparkBuiltinRemoteSynchronizer({
            source: this.#sparkBuiltinSource,
            ...options.zcodeBuiltinRemote,
          })
        : undefined;
    this.#onRemoteRefreshError = options.onSparkBuiltinRefreshError;
    this.#personalRepository = new NodePersonalProviderConfigRepository({
      filePath: options.personalFilePath,
      onRecovery: options.onPersonalConfigRecovery,
      onPollingError: options.onPersonalConfigPollingError,
      pollingIntervalMs: options.personalPollingIntervalMs,
      ...(options.importLegacy
        ? {
            importLegacy: async () => options.importLegacy!(await this.#sparkBuiltinSource.read()),
          }
        : {}),
    });
    this.configService = new ProviderConfigService({
      sparkBuiltinSource: this.#sparkBuiltinSource,
      personalRepository: this.#personalRepository,
    });
  }

  resolveSparkBuiltinActiveFilePath(): Promise<string> {
    return this.#sparkBuiltinSource instanceof NodeSparkBuiltinProviderConfigSource
      ? Promise.resolve(this.#sparkBuiltinSource.activeFilePath)
      : this.#sparkBuiltinSource.resolveActiveFilePath();
  }

  get personalRepository(): import("@spark/provider").PersonalProviderConfigRepository {
    return this.#personalRepository;
  }

  /** Recovers misaligned dependencies within the Environment's same periodic check, unblocked by download TTLs or failures. */
  onDidCheckSparkBuiltin(listener: () => Promise<void>): () => void {
    this.#checkListeners.add(listener);
    return () => this.#checkListeners.delete(listener);
  }

  start(): Promise<void> {
    if (this.#disposed) throw new Error("NodeProviderConfigRuntime is already disposed");
    if (this.#startPromise) return this.#startPromise;
    const startPromise = this.configService.read().then(() => {
      if (this.#disposed) return;
      void this.#checkBackground();
      // A Managed Worker has neither download config nor a recovery owner, so no periodic task is created.
      if (
        this.#remoteSynchronizer ||
        this.#sparkBuiltinSource instanceof EndpointScopedSparkBuiltinSource ||
        this.#checkListeners.size > 0
      ) {
        this.#checkTimer = setInterval(() => {
          void this.#checkBackground();
        }, 60_000);
        this.#checkTimer.unref?.();
      }
    });
    this.#startPromise = startPromise;
    void startPromise.catch(() => {
      if (this.#startPromise === startPromise) this.#startPromise = null;
    });
    return startPromise;
  }

  refreshSparkBuiltin(options?: { readonly force?: boolean }): Promise<SparkBuiltinRefreshResult> {
    if (this.#disposed) return Promise.resolve("disposed");
    if (this.#sparkBuiltinSource instanceof EndpointScopedSparkBuiltinSource) {
      return this.#sparkBuiltinSource.refresh(options);
    }
    return this.#remoteSynchronizer?.refresh(options) ?? Promise.resolve("skipped");
  }

  #checkBackground(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    if (this.#checkInFlight) return this.#checkInFlight;
    const check = Promise.allSettled([
      this.refreshSparkBuiltin(),
      ...[...this.#checkListeners].map((listener) => Promise.resolve().then(listener)),
    ])
      .then((results) => {
        if (this.#disposed) return;
        for (const result of results)
          if (result.status === "rejected") this.#onRemoteRefreshError?.(result.reason);
      })
      .finally(() => {
        if (this.#checkInFlight === check) this.#checkInFlight = null;
      });
    this.#checkInFlight = check;
    return check;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#checkTimer) clearInterval(this.#checkTimer);
    this.#checkTimer = null;
    this.#checkListeners.clear();
    this.#remoteSynchronizer?.dispose();
    this.configService.dispose();
    this.#personalRepository.dispose();
    this.#sparkBuiltinSource.dispose();
  }
}

export function createNodeProviderConfigRuntime(
  options: NodeProviderConfigRuntimeOptions,
): NodeProviderConfigRuntime {
  return new NodeProviderConfigRuntime(options);
}
