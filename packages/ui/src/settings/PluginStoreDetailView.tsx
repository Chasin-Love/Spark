/* eslint-disable max-lines -- The store detail page organizes hero/example prompts/component sections/info area/advanced collapse into one coherent page, aligned 1:1 with the screenshot. */
import { useState, type ReactNode } from "react";
import {
  Anchor,
  ArrowRight,
  Bot,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  MessagesSquare,
  RefreshCw,
  Server,
  Terminal,
  TriangleAlert,
  WandSparkles,
  Maximize2,
  RotateCcw,
} from "lucide-react";
import type { SparkPluginComponentKind, SparkPluginsDescribeResult } from "@spark/shared";
import {
  EXTENSION_GRANTS,
  normalizeGrants,
  type ExtensionGrant,
} from "@spark/shared/extension-host";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog.js";
import { resolvePluginUiSurfaceTitle } from "@/plugin-ui/index.js";
import { ExtensionPermissionsSection } from "@/extension-slots/index.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { PluginStoreAvatar } from "@/settings/PluginStoreAvatar.js";
import { ThemeHeroVisual } from "@/openWorkspacePageThemeHero.js";
import documentsIconUrl from "@/assets/document-skill-icons/documents@2x.png";
import pdfIconUrl from "@/assets/document-skill-icons/pdf@2x.png";
import spreadsheetsIconUrl from "@/assets/document-skill-icons/spreadsheets@2x.png";
import {
  PluginStoreInstallButton,
  PluginStoreItemMenu,
  PluginStorePaidPlanBadge,
  PluginStoreOpenUiButton,
  PluginStoreTrustButton,
  PluginStoreTrustPendingBadge,
  PluginStoreUpdateButton,
  type PluginStoreActions,
} from "@/settings/PluginStoreCard.js";
import {
  isItemBusy,
  isStoreItemInstallBlocked,
  isTrustedImageUrl,
  isUiPluginItem,
  KNOWN_CATEGORY_LABEL_IDS,
  resolveItemDescription,
  resolveStoreCategory,
  resolveItemDisplayName,
  resolveLocalizedList,
  type StorePluginItem,
} from "@/settings/pluginStoreListing.js";
import {
  buildInstalledPluginDisplayGroups,
  describeResultToDisplayGroups,
} from "@/settings/pluginManagedResourceGroups.js";
import type { PluginComponentDisplayGroup } from "@/settings/PluginComponentGroups.js";
import type { PluginDescribeEntry } from "@/store/pluginManagementStore.js";

// The component section order matches the screenshot: MCP servers -> Skills -> Commands -> Subagents -> Hooks.
const SECTION_ORDER: SparkPluginComponentKind[] = ["mcp", "skill", "command", "agent", "hook"];

const SECTION_TITLE_IDS: Record<SparkPluginComponentKind, string> = {
  mcp: "settings.plugins.store.section.mcp",
  skill: "settings.plugins.store.section.skills",
  command: "settings.plugins.store.section.commands",
  agent: "settings.plugins.store.section.agents",
  hook: "settings.plugins.store.section.hooks",
};

// Shares the same icon semantics as each resource settings list, to avoid the detail page using similar icons that cause inconsistent recognition.
const SECTION_ICONS: Record<SparkPluginComponentKind, typeof Server> = {
  mcp: Server,
  skill: WandSparkles,
  command: Terminal,
  agent: Bot,
  hook: Anchor,
};

type ExamplePromptDocumentIcon = "documents" | "pdf" | "spreadsheets";

const EXAMPLE_PROMPT_DOCUMENT_ICON_URLS: Record<ExamplePromptDocumentIcon, string> = {
  documents: documentsIconUrl,
  pdf: pdfIconUrl,
  spreadsheets: spreadsheetsIconUrl,
};

export function resolveExamplePromptDocumentIcon(prompt: string): ExamplePromptDocumentIcon {
  if (/\bpdf\b/iu.test(prompt)) {
    return "pdf";
  }
  if (/\b(?:csv|xlsx|excel)\b/iu.test(prompt)) {
    return "spreadsheets";
  }
  return "documents";
}

export function PluginStoreDetailView({
  item,
  actions,
  describeEntry,
  onRetryDescribe,
  onUsePrompt,
  advanced,
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  describeEntry?: PluginDescribeEntry;
  onRetryDescribe: () => void;
  /** Try: a standard new task prefilled with the canonical Plugin reference + example prompt (not sent automatically); if not installed, guide the install first. */
  onUsePrompt: (item: StorePluginItem, prompt: string) => void;
  /** Advanced collapsed area (rootPath/Hook details/config items), injected by the parent only when installed and runtime info exists. */
  advanced?: ReactNode;
}) {
  const { intl, locale } = useSparkIntl();
  const displayName = resolveItemDisplayName(item, locale);
  const description = resolveItemDescription(item, locale);
  const heroImage = item.listing?.heroImage;
  const examplePrompts =
    resolveLocalizedList(locale, item.listing?.examplePrompts, item.listing?.examplePromptsI18n) ??
    [];
  const describeMetadata =
    describeEntry?.status === "loaded" ? describeEntry.data?.metadata : undefined;

  const componentGroups: PluginComponentDisplayGroup[] = item.info
    ? buildInstalledPluginDisplayGroups(item.info)
    : describeEntry?.status === "loaded" && describeEntry.data
      ? describeResultToDisplayGroups(describeEntry.data)
      : [];
  const orderedGroups = SECTION_ORDER.map((kind) =>
    componentGroups.find((group) => group.kind === kind),
  ).filter((group): group is PluginComponentDisplayGroup => group !== undefined);
  const componentsLoading = !item.info && (describeEntry?.status ?? "loading") === "loading";
  const componentsFailed = !item.info && describeEntry?.status === "error";

  return (
    <div className="space-y-8" data-testid="plugin-store-detail" data-plugin-id={item.id}>
      {/* Header: after the large icon, the display name is on the same row as the menu/primary button; the intro and source hint start on a new row. */}
      <div className="space-y-3">
        <PluginStoreAvatar item={item} className="size-16 rounded-2xl" iconClassName="size-6" />
        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-3"
          data-testid="plugin-store-title-actions"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="min-w-0 break-words text-ui-xl font-medium text-foreground">
              {displayName}
            </h1>
            <PluginStorePaidPlanBadge item={item} />
            <PluginStoreTrustPendingBadge item={item} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PluginStoreTrustButton item={item} actions={actions} size="lg" />
            <PluginStoreUpdateButton item={item} actions={actions} size="lg" />
            {item.installed ? (
              <>
                <PluginStoreItemMenu
                  item={item}
                  actions={actions}
                  triggerVariant="outline"
                  triggerSize="icon-lg"
                />
                {/* The top Try and the example prompts share the same canonical construction; an empty prompt means only prefill the Plugin mention. */}
                {/* Only the in-conversation right-side marketplace provides onOpenUi; the main navigation details keep "Try now" for ordinary plugins. */}
                {isUiPluginItem(item) && actions.onOpenUi ? (
                  <PluginStoreOpenUiButton item={item} actions={actions} size="lg" />
                ) : (
                  <Button
                    type="button"
                    variant="default"
                    size="lg"
                    data-testid="plugin-store-try-now"
                    data-plugin-id={item.id}
                    onClick={() => onUsePrompt(item, "")}
                  >
                    <MessagesSquare className="size-3.5" aria-hidden="true" />
                    {intl.formatMessage({ id: "settings.plugins.store.tryNow" })}
                  </Button>
                )}
              </>
            ) : (
              <>
                <PluginStoreInstallButton item={item} actions={actions} size="lg" />
              </>
            )}
          </div>
        </div>
        {description ? (
          <p data-testid="plugin-store-description" className="text-ui-base text-foreground-subtle">
            {description}
          </p>
        ) : null}
        {item.orphaned ? (
          <p
            data-testid="plugin-store-source-degraded"
            data-plugin-id={item.id}
            className="flex items-center gap-1.5 text-ui-base text-warning"
          >
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.plugins.store.sourceMissing" })}
          </p>
        ) : null}
        {isStoreItemInstallBlocked(item) ? (
          <p
            data-testid="plugin-store-extension-incompatible"
            data-plugin-id={item.id}
            className="flex items-center gap-1.5 text-ui-base text-warning"
          >
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.plugins.store.extension.incompatibleHint" })}
          </p>
        ) : null}
      </div>

      {/* Hero area: example prompt capsules stacked vertically over the banner image; no image but prompts -> a plain capsule list; neither -> not rendered. */}
      {isTrustedImageUrl(heroImage) || examplePrompts.length > 0 ? (
        <HeroSection
          item={item}
          displayName={displayName}
          examplePrompts={examplePrompts}
          heroImage={heroImage}
          onUsePrompt={onUsePrompt}
        />
      ) : null}

      {/* Component section: installed items use the authoritative enumeration (SparkPluginInfo.components), and candidates are pulled on demand through plugins/describe. */}
      {componentsLoading ? (
        <div
          className="flex items-center gap-2 py-2 text-ui-base text-foreground-subtle"
          data-testid="plugin-store-components-loading"
        >
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          <span>
            {intl.formatMessage({ id: "settings.plugins.marketplace.componentsLoading" })}
          </span>
        </div>
      ) : componentsFailed ? (
        <div
          className="flex items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-ui-base text-foreground-subtle"
          data-testid="plugin-store-components-error"
        >
          <span>{intl.formatMessage({ id: "settings.plugins.marketplace.componentsError" })}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="plugin-store-components-retry"
            onClick={onRetryDescribe}
          >
            <RefreshCw className="size-3" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.plugins.marketplace.componentsRetry" })}
          </Button>
        </div>
      ) : (
        orderedGroups.map((group) => <ComponentSection key={group.kind} group={group} />)
      )}

      {/* Info area: listing first, with the manifest (runtime/describe) as fallback; a row with no value is omitted entirely (ADR-0001). */}
      <InfoSection item={item} describeMetadata={describeMetadata} />

      {/* Extension session permissions (§17.7): rendered only when declared by the manifest or already granted; only the desktop local Host has an authorization facade.
          When not installed, the same place shows the pre-install extension description (plugin-publishing.md §4.4), viewing only the catalog's extension summary. */}
      {item.installed ? (
        <ExtensionPermissionsSection pluginId={item.id} />
      ) : (
        <PluginStoreExtensionNotice item={item} />
      )}

      {isUiPluginItem(item) ? (
        <section data-testid="plugin-store-ui-capability" className="space-y-2">
          <h2 className="text-ui-lg font-semibold">
            {intl.formatMessage({ id: "settings.plugins.store.ui.capability" })}
          </h2>
          {item.info?.uiSurfaces?.map((surface) => (
            <p key={surface.id} className="text-ui-base text-foreground-subtle">
              {resolvePluginUiSurfaceTitle(surface.title, locale)}
            </p>
          ))}
        </section>
      ) : null}
      {actions.onResetConfig ? (
        <Button
          variant="outline"
          data-testid="plugin-store-reset-config"
          disabled={isItemBusy(item, actions)}
          onClick={() => actions.onResetConfig?.(item.id)}
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.plugins.scope.restoreUserDefault" })}
        </Button>
      ) : null}

      {advanced}
    </div>
  );
}

function HeroSection({
  item,
  displayName,
  examplePrompts,
  heroImage,
  onUsePrompt,
}: {
  item: StorePluginItem;
  displayName: string;
  examplePrompts: string[];
  heroImage: string | undefined;
  onUsePrompt: (item: StorePluginItem, prompt: string) => void;
}) {
  const { intl } = useSparkIntl();
  const [heroFailed, setHeroFailed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const showHeroImage = isTrustedImageUrl(heroImage) && !heroFailed;
  const prompts = examplePrompts.map((prompt) => {
    const documentIcon = resolveExamplePromptDocumentIcon(prompt);
    return (
      <button
        key={prompt}
        type="button"
        data-testid="plugin-store-example-prompt"
        data-plugin-id={item.id}
        // On the colored Hero, uniformly use the dark translucent pill from the reference image, and do not switch to a normal card depending on whether a background image exists.
        className="group/prompt flex w-fit max-w-2xl items-center gap-2.5 rounded-3xl bg-black/75 px-3.5 py-2.5 text-left text-ui-base text-white shadow-lg backdrop-blur-md transition-colors hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        onClick={() => onUsePrompt(item, prompt)}
      >
        <img
          src={EXAMPLE_PROMPT_DOCUMENT_ICON_URLS[documentIcon]}
          alt=""
          aria-hidden="true"
          className="size-7 shrink-0 object-contain"
        />
        <span className="shrink-0 font-medium text-white/70">{displayName}</span>
        <span className="min-w-0 whitespace-normal">{prompt}</span>
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white/15 transition-colors group-hover/prompt:bg-white/25"
        >
          <ArrowRight className="size-4" />
        </span>
      </button>
    );
  });

  if (!showHeroImage && prompts.length === 0) return null;

  return (
    <Dialog open={previewOpen && showHeroImage} onOpenChange={setPreviewOpen}>
      <div
        className="relative min-h-72 overflow-hidden rounded-xl sm:aspect-[3/1] sm:min-h-0"
        data-testid="plugin-store-hero"
      >
        <ThemeHeroVisual className="pointer-events-none absolute inset-0" />
        {showHeroImage ? (
          <img
            src={heroImage}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="absolute inset-0 size-full select-none object-cover opacity-80"
            onError={() => setHeroFailed(true)}
          />
        ) : null}
        <div
          className="absolute inset-0 bg-black/15"
          data-testid="plugin-store-hero-overlay"
          aria-hidden="true"
        />
        {prompts.length > 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-5 sm:p-8">
            {prompts}
          </div>
        ) : null}
        {showHeroImage ? (
          <DialogTrigger asChild>
            <Button
              variant="secondary"
              className="absolute right-3 top-3"
              size="icon-md"
              data-testid="plugin-store-preview-open"
              aria-label={intl.formatMessage({ id: "settings.plugins.store.ui.preview" })}
            >
              <Maximize2 className="size-4" aria-hidden="true" />
            </Button>
          </DialogTrigger>
        ) : null}
      </div>
      <DialogContent className="max-w-5xl" aria-describedby={undefined}>
        <DialogTitle>{displayName}</DialogTitle>
        <img src={heroImage} alt={displayName} className="max-h-[80vh] w-full object-contain" />
      </DialogContent>
    </Dialog>
  );
}

function ComponentSection({ group }: { group: PluginComponentDisplayGroup }) {
  const { intl } = useSparkIntl();
  const Icon = SECTION_ICONS[group.kind];
  return (
    <section data-testid="plugin-store-component-section" data-component-kind={group.kind}>
      <div className="flex items-baseline gap-2 border-b border-border pb-2">
        <h2 className="text-ui-lg font-semibold text-foreground">
          {intl.formatMessage({ id: SECTION_TITLE_IDS[group.kind] })}
        </h2>
        <span className="text-ui-base text-foreground-subtle">{group.count}</span>
      </div>
      <ul className="mt-1 divide-y divide-border/60">
        {group.items.map((componentItem) => (
          <li key={componentItem.name} className="flex min-w-0 items-center gap-3 py-2.5">
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface text-foreground-subtle"
            >
              <Icon className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-ui-base font-medium text-foreground">
                {componentItem.name}
              </div>
              {componentItem.description ? (
                <div className="mt-0.5 line-clamp-1 text-ui-base text-foreground-subtle">
                  {componentItem.description}
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function InfoSection({
  item,
  describeMetadata,
}: {
  item: StorePluginItem;
  describeMetadata: SparkPluginsDescribeResult["metadata"];
}) {
  const { intl } = useSparkIntl();
  const platform = useOptionalPlatform();
  const listing = item.listing;
  const developer = listing?.author ?? item.info?.author ?? describeMetadata?.author;
  const category = resolveStoreCategory(listing?.category);
  const categoryLabelId = category ? KNOWN_CATEGORY_LABEL_IDS[category] : undefined;
  const categoryLabel = category
    ? categoryLabelId
      ? intl.formatMessage({ id: categoryLabelId })
      : category
    : undefined;
  const version =
    item.info?.version ??
    item.installedMeta?.version ??
    item.summary?.version ??
    describeMetadata?.version;
  const website = pickHttpsUrl(listing?.homepage, item.info?.homepage, describeMetadata?.homepage);
  const privacyPolicy = pickHttpsUrl(listing?.privacyPolicy);
  const termsOfService = pickHttpsUrl(listing?.termsOfService);

  const rows: Array<{ key: string; label: string; value: ReactNode }> = [];
  if (developer) {
    rows.push({
      key: "developer",
      label: intl.formatMessage({ id: "settings.plugins.store.info.developer" }),
      value: developer,
    });
  }
  if (categoryLabel) {
    rows.push({
      key: "category",
      label: intl.formatMessage({ id: "settings.plugins.store.info.category" }),
      value: categoryLabel,
    });
  }
  if (version) {
    rows.push({
      key: "version",
      label: intl.formatMessage({ id: "settings.plugins.store.info.version" }),
      value: version,
    });
  }
  const linkRows: Array<{ key: string; label: string; url: string }> = [];
  if (website) {
    linkRows.push({
      key: "website",
      label: intl.formatMessage({ id: "settings.plugins.store.info.website" }),
      url: website,
    });
  }
  if (privacyPolicy) {
    linkRows.push({
      key: "privacyPolicy",
      label: intl.formatMessage({ id: "settings.plugins.store.info.privacyPolicy" }),
      url: privacyPolicy,
    });
  }
  if (termsOfService) {
    linkRows.push({
      key: "termsOfService",
      label: intl.formatMessage({ id: "settings.plugins.store.info.termsOfService" }),
      url: termsOfService,
    });
  }
  if (rows.length === 0 && linkRows.length === 0) return null;

  return (
    <section>
      <div className="border-b border-border pb-2">
        <h2 className="text-ui-lg font-semibold text-foreground">
          {intl.formatMessage({ id: "settings.plugins.store.info.title" })}
        </h2>
      </div>
      <dl className="mt-3 space-y-2.5">
        {rows.map((row) => (
          <div key={row.key} className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-3">
            <dt className="text-ui-base text-foreground-subtle">{row.label}</dt>
            <dd className="min-w-0 truncate text-ui-base text-foreground">{row.value}</dd>
          </div>
        ))}
        {linkRows.map((row) => (
          <div key={row.key} className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-3">
            <dt className="text-ui-base text-foreground-subtle">{row.label}</dt>
            <dd className="min-w-0">
              <button
                type="button"
                title={row.url}
                aria-label={`${row.label}: ${row.url}`}
                className="inline-flex items-center gap-1 rounded-md text-ui-base text-foreground transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                onClick={() => platform?.openExternal(row.url)}
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </button>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** External links allow only https (uniformly enforced at the info area render layer; the schema does no validation). */
function pickHttpsUrl(...candidates: Array<string | undefined>): string | undefined {
  return candidates.find(
    (candidate): candidate is string =>
      typeof candidate === "string" && candidate.startsWith("https://"),
  );
}

/** Advanced collapsed area shell: "More details" at the bottom of the detail page, with content injected by the parent (rootPath/Hook details/config). */
export function PluginStoreAdvancedSection({ children }: { children: ReactNode }) {
  const { intl } = useSparkIntl();
  return (
    <details
      className="group/advanced border-t border-border pt-4"
      data-testid="plugin-store-advanced"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 text-ui-base font-medium text-foreground-subtle transition-colors hover:text-foreground">
        <ChevronRight
          className="size-3.5 transition-transform group-open/advanced:rotate-90"
          aria-hidden="true"
        />
        {intl.formatMessage({ id: "settings.plugins.detail.moreDetails" })}
      </summary>
      <div className="mt-3 space-y-3">{children}</div>
    </details>
  );
}

const KNOWN_GRANTS: readonly string[] = EXTENSION_GRANTS;

function isKnownGrant(grant: string): grant is ExtensionGrant {
  return KNOWN_GRANTS.includes(grant);
}

/**
 * Extension notes before install (docs/plugins/plugin-publishing.md §4.4): look only at the catalog's extension summary, shown for both compatible and incompatible.
 * The level is first narrowed along the session level chain, using the level name of the authorization facade; full access gets its own line, using the original text of the authorization dialog.
 * A level the App does not recognize is shown as original text and not hidden. Installed plugins show the "Permissions" block and do not show this area.
 */
function PluginStoreExtensionNotice({ item }: { item: StorePluginItem }) {
  const { intl } = useSparkIntl();
  const summary = item.listing?.extensionSummary;
  if (item.installed || !summary) return null;
  const known = summary.grants.filter(isKnownGrant);
  const grants: string[] = [
    ...normalizeGrants(known),
    ...new Set(summary.grants.filter((grant) => !isKnownGrant(grant))),
  ];
  const fullAccess = known.includes("sessions.fullAccess");
  return (
    <section data-testid="plugin-store-extension-notice" data-plugin-id={item.id}>
      <div className="border-b border-border pb-2">
        <h2 className="text-ui-lg font-semibold text-foreground">
          {intl.formatMessage({ id: "settings.plugins.store.extension.title" })}
        </h2>
      </div>
      <p className="mt-3 text-ui-base text-foreground">
        {intl.formatMessage({ id: "settings.plugins.store.extension.description" })}
      </p>
      <h3 className="mt-3 text-ui-base font-medium text-foreground">
        {intl.formatMessage({ id: "settings.plugins.store.extension.grantsTitle" })}
      </h3>
      {grants.length === 0 ? (
        <p
          data-testid="plugin-store-extension-no-grants"
          className="mt-1 text-ui-base text-foreground-subtle"
        >
          {intl.formatMessage({ id: "settings.plugins.store.extension.noGrants" })}
        </p>
      ) : (
        <ul className="mt-1 space-y-1">
          {grants.map((grant) => (
            <li
              key={grant}
              data-testid="plugin-store-extension-grant"
              data-grant={grant}
              className="text-ui-base text-foreground-subtle"
            >
              {isKnownGrant(grant)
                ? intl.formatMessage({ id: `extensions.grants.tier.${grant}` })
                : grant}
            </li>
          ))}
        </ul>
      )}
      {fullAccess ? (
        <p
          data-testid="plugin-store-extension-full-access"
          className="mt-3 rounded-lg bg-warning-surface px-3 py-2 text-ui-base text-warning-surface-foreground"
        >
          {intl.formatMessage({ id: "extensions.grants.dialog.fullAccessBody" })}
        </p>
      ) : null}
      <p className="mt-2 text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.plugins.store.extension.consentNote" })}
      </p>
    </section>
  );
}
