import type {
  CapabilityContext,
  CapabilityDisposable,
  ExtensionCapabilityTable,
  LocallyWrappedCapabilityId,
} from "#src/extension-host/capabilities.js";
import type { ResolvedScope, ScopeInput, SlotItemPatch } from "#src/extension-host/slots.js";
import type { ViewDefinition, ViewServerFactory } from "#src/extension-host/views.js";

// ExtensionContext (docs/plugins/extension-host.md sections 7.1 and 7.4) is the only definition:
// the extension process runtime pins it with `satisfies ExtensionContext`; the P3 type package is exported from here.

export type Disposable = CapabilityDisposable;

/** The arguments the host passes to the extension when a command is executed. The scope is checked and filled in by the Window Host. */
export interface CommandCall {
  scope: ResolvedScope;
  /**
   * The arguments a slot passes to a command: composer.mention is `{ query }` (section 16.6), and the command returns an array of candidates.
   * A click on composer.status has no arguments, and the return value is ignored.
   */
  args?: Readonly<Record<string, unknown>>;
}

/** The local part of ctx: completed inside the extension process, not going through the Window Host. */
export interface ExtensionLocalContext {
  readonly extension: {
    readonly id: string;
    readonly version: string;
    readonly path: string;
    /** The plugin's persistent data directory (section 18.1 H6): the CLI's `data/<plugin id>`, created before activation and kept after plugin updates. */
    readonly dataPath: string;
  };
  readonly log: {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
  readonly commands: {
    register(id: string, run: (call: CommandCall) => unknown): Disposable;
  };
  readonly slots: {
    update(itemId: string, patch: SlotItemPatch, scope?: ScopeInput): void;
  };
  readonly views: {
    /** Form one passes a ViewDefinition (a host helper); form two passes a factory returning an McpServer (section 8). */
    register(id: string, view: ViewDefinition | ViewServerFactory): Disposable;
    /** Capability views.open: asks the Renderer to open a view and waits for the receipt. When the id is not declared, it throws not-declared within this process. */
    open(id: string, scope?: ScopeInput): Promise<void>;
  };
}

/** The local part + the capability part derived from the capability table (except locally wrapped capabilities, see LOCALLY_WRAPPED_CAPABILITIES). */
export type ExtensionContext = ExtensionLocalContext &
  CapabilityContext<Omit<ExtensionCapabilityTable, LocallyWrappedCapabilityId>>;

/** The shape of the plugin entry module. */
export interface ExtensionModule {
  activate(ctx: ExtensionContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
