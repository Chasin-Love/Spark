import {
  ProviderRegistryService,
  MutableAccountProviderConfigSource,
  createFailClosedAccountProviderConfigSnapshot,
  type AccountProviderConfigSnapshot,
  type ProviderSource,
} from "@spark/provider";
import {
  NodeProviderConfigRuntime,
  type NodeProviderConfigRuntimeOptions,
} from "./provider-config-runtime.js";

export interface NodeProviderRegistryRuntimeOptions extends NodeProviderConfigRuntimeOptions {
  readonly accountSource?: ProviderSource<AccountProviderConfigSnapshot>;
  readonly createAccountSource?: (
    configService: NodeProviderConfigRuntime["configService"],
  ) => ProviderSource<AccountProviderConfigSnapshot>;
}

/** Config + Registry lifecycle shared within one Node.js process. */
export class NodeProviderRegistryRuntime {
  readonly configService: NodeProviderConfigRuntime["configService"];
  readonly registryService: ProviderRegistryService;
  readonly #configRuntime: NodeProviderConfigRuntime;
  readonly #accountSource: ProviderSource<AccountProviderConfigSnapshot>;
  #disposed = false;

  constructor(options: NodeProviderRegistryRuntimeOptions) {
    this.#configRuntime = new NodeProviderConfigRuntime(options);
    this.configService = this.#configRuntime.configService;
    this.#accountSource =
      options.createAccountSource?.(this.configService) ??
      options.accountSource ??
      new MutableAccountProviderConfigSource();
    this.registryService = new ProviderRegistryService({
      configSource: this.configService,
      accountSource: this.#accountSource,
    });
  }

  async start(): Promise<void> {
    this.#assertNotDisposed();
    await this.#configRuntime.start();
    if (this.#accountSource instanceof MutableAccountProviderConfigSource) {
      const account = await this.#accountSource.read();
      if (account.basedOnSparkBuiltinRevision === "uninitialized") {
        this.#accountSource.replace(
          createFailClosedAccountProviderConfigSnapshot(await this.configService.read()),
          "initial-fail-closed",
        );
      }
    }
    return this.registryService.start();
  }

  get personalRepository(): NodeProviderConfigRuntime["personalRepository"] {
    return this.#configRuntime.personalRepository;
  }

  onDidCheckSparkBuiltin(listener: () => Promise<void>): () => void {
    return this.#configRuntime.onDidCheckSparkBuiltin(listener);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.registryService.dispose();
    this.#configRuntime.dispose();
  }

  #assertNotDisposed(): void {
    if (this.#disposed) throw new Error("NodeProviderRegistryRuntime is already disposed");
  }
}

export function createNodeProviderRegistryRuntime(
  options: NodeProviderRegistryRuntimeOptions,
): NodeProviderRegistryRuntime {
  return new NodeProviderRegistryRuntime(options);
}
