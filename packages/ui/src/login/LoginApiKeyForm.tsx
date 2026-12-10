import { useState } from "react";
import { LoaderCircle, TriangleAlertIcon } from "lucide-react";
import {
  TID_LOGIN_API_KEY_CANCEL_BUTTON,
  TID_LOGIN_API_KEY_CONTINUE_BUTTON,
  TID_LOGIN_API_KEY_ERROR,
  TID_LOGIN_API_KEY_INPUT,
  TID_LOGIN_API_KEY_PROVIDER_ITEM,
  TID_LOGIN_API_KEY_PROVIDER_TRIGGER,
  TID_LOGIN_API_KEY_SKIP_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import { Alert, AlertDescription } from "@/components/ui/alert.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useServices } from "@/hooks/useServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { insecureEndpointWarning } from "@/lib/insecureEndpointWarning.js";
import {
  buildLoginApiKeyDefaultModelPreferenceFromSelection,
  LOGIN_PROVIDER_PRESETS,
  buildLoginApiKeySkipSettings,
  OLLAMA_CONTEXT_HINT,
  parseContextWindowInput,
  buildLoginProviderInitialConfig,
  getLoginProviderPreset,
  resolveLoginApiKeyDefaultProvider,
  validateLoginProviderForm,
  type ApiKeyProviderChoice,
} from "@/login/LoginApiKeyForm.helpers.js";
import { useSparkStore } from "@/store/StoreProvider.js";

interface LoginApiKeyFormProps {
  onCancel: () => void;
  onSaved: () => void | Promise<void>;
  onSkipped: () => void | Promise<void>;
}

export function LoginApiKeyForm({ onCancel, onSaved, onSkipped }: LoginApiKeyFormProps) {
  const { intl, locale } = useSparkIntl();
  const { modelSelectionService, providerSettingsService, settingService } = useServices();
  const markApiKeyLoginSuccess = useSparkStore((state) => state.markApiKeyLoginSuccess);
  const [providerChoice, setProviderChoice] = useState<ApiKeyProviderChoice>(() =>
    resolveLoginApiKeyDefaultProvider(locale),
  );
  const [apiKeyValue, setApiKeyValue] = useState("");
  const [baseUrlValue, setBaseUrlValue] = useState("");
  const [modelValue, setModelValue] = useState("");
  const [contextValue, setContextValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedProviderId, setSavedProviderId] = useState<string | null>(null);
  const [modelAdded, setModelAdded] = useState(false);
  const [modelFailed, setModelFailed] = useState(false);
  const preset = getLoginProviderPreset(providerChoice);

  const saveApiKeyProvider = async () => {
    const problem = validateLoginProviderForm(providerChoice, { apiKey: apiKeyValue, baseUrl: baseUrlValue });
    if (problem) {
      setError(problem);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const cfg = buildLoginProviderInitialConfig(providerChoice, { apiKey: apiKeyValue, baseUrl: baseUrlValue });
      // Reuse a provider saved by an earlier press of Continue, so a model problem never makes a duplicate.
      let providerId = savedProviderId;
      if (!providerId) {
        const created = await providerSettingsService.createPersonalProvider({
          providerName: cfg.providerName,
          initialConfig: { api: cfg.api, access: cfg.access } as never,
        });
        providerId = created.providerId;
        setSavedProviderId(providerId);
      }
      const modelName = modelValue.trim();
      const contextWindow = parseContextWindowInput(contextValue);
      if (modelName && !modelAdded && !modelFailed) {
        // The settings snapshot can lag a moment behind the save, so try a few times before giving up.
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 5; attempt++) {
          try {
            await providerSettingsService.addPersonalModel(
              providerId,
              modelName,
              (contextWindow ? { properties: { contextWindow } } : {}) as never,
              true,
            );
            lastError = null;
            setModelAdded(true);
            break;
          } catch (modelError) {
            lastError = modelError;
            await new Promise((r) => setTimeout(r, 400));
          }
        }
        if (lastError) {
          logger.warn("[LoginEntry] Could not add the first model", { error: lastError });
          setModelFailed(true);
          setError(
            `Your provider is saved, but the model "${modelName}" could not be added (${
              lastError instanceof Error ? lastError.message : String(lastError)
            }). Press Continue to go on without it, then use Add model in Settings.`,
          );
          return;
        }
      }
      const defaultModelPreference = buildLoginApiKeyDefaultModelPreferenceFromSelection(
        await modelSelectionService.getView(),
        providerId,
      );
      markApiKeyLoginSuccess(defaultModelPreference);
      await onSaved();
    } catch (saveError) {
      logger.error("[LoginEntry] Failed to save the provider", { providerChoice, error: saveError });
      setError(
        intl.formatMessage(
          { id: "login.apiKey.saveError" },
          { error: saveError instanceof Error ? saveError.message : String(saveError) },
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const skipApiKeyProvider = async () => {
    setSkipping(true);
    setError(null);
    try {
      // Skip only means the user confirms the current provider family's run domain, and must not write an empty API Key
      // or trigger the API Key login success event, otherwise later model selection would wrongly assume usable credentials already exist.
      await settingService.update(buildLoginApiKeySkipSettings(Date.now()));
      await onSkipped();
    } catch (skipError) {
      logger.error("[LoginEntry] Skipping the API Key login failed", {
        providerChoice,
        error: skipError,
      });
      setError(
        intl.formatMessage(
          { id: "login.apiKey.skipError" },
          {
            error: skipError instanceof Error ? skipError.message : String(skipError),
          },
        ),
      );
    } finally {
      setSkipping(false);
    }
  };

  const busy = saving || skipping;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h2 className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "login.apiKey.title" })}
        </h2>
        <div className="space-y-2">
          <div>
            <Select
              value={providerChoice}
              onValueChange={(value) => setProviderChoice(value as ApiKeyProviderChoice)}
              disabled={busy}
            >
              <SelectTrigger
                id="login-api-key-provider"
                size="lg"
                className="h-10 w-full text-ui-base"
                data-testid={TID_LOGIN_API_KEY_PROVIDER_TRIGGER}
                aria-label={intl.formatMessage({
                  id: "login.apiKey.providerLabel",
                })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end" className="rounded-lg">
                {LOGIN_PROVIDER_PRESETS.map((item) => (
                  <SelectItem
                    key={item.id}
                    value={item.id}
                    data-testid={testId(TID_LOGIN_API_KEY_PROVIDER_ITEM, item.id)}
                  >
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {preset.needsUrl || preset.baseUrl ? (
            <Input
              id="login-base-url"
              size="lg"
              className="h-10 w-full text-ui-base"
              aria-label="Endpoint address"
              value={baseUrlValue}
              placeholder={preset.baseUrl || "Endpoint address, for example http://127.0.0.1:8080/v1"}
              autoComplete="off"
              onChange={(event) => {
                setBaseUrlValue(event.target.value);
                setError(null);
              }}
            />
          ) : null}
          {insecureEndpointWarning(baseUrlValue) ? (
            <p className="text-ui-base text-warning" role="status">
              {insecureEndpointWarning(baseUrlValue)}
            </p>
          ) : null}
          <Input
            id="login-model"
            size="lg"
            className="h-10 w-full text-ui-base"
            aria-label="Model name"
            value={modelValue}
            placeholder={`Model name, ${preset.modelHint}`}
            autoComplete="off"
            onChange={(event) => setModelValue(event.target.value)}
          />
          <Input
            id="login-context-window"
            size="lg"
            className="h-10 w-full text-ui-base"
            aria-label="Context window in tokens"
            value={contextValue}
            placeholder="Context window in tokens (optional), for example 16384"
            autoComplete="off"
            inputMode="numeric"
            onChange={(event) => setContextValue(event.target.value)}
          />
          {providerChoice === "ollama" ? (
            <p className="text-ui-base text-foreground-subtle">{OLLAMA_CONTEXT_HINT}</p>
          ) : null}
          <div className="relative">
            <Input
              id="login-api-key"
              type="password"
              size="lg"
              className={`h-10 w-full text-ui-base `}
              data-testid={TID_LOGIN_API_KEY_INPUT}
              aria-label={intl.formatMessage({
                id: "login.apiKey.placeholder",
              })}
              value={apiKeyValue}
              placeholder={preset.needsKey ? intl.formatMessage({ id: "login.apiKey.placeholder" }) : "API key (optional)"}
              autoComplete="off"
              onChange={(event) => {
                setApiKeyValue(event.target.value);
                setError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !busy) {
                  void saveApiKeyProvider();
                }
              }}
            />
          </div>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive" data-testid={TID_LOGIN_API_KEY_ERROR}>
          <TriangleAlertIcon className="size-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col items-center gap-2">
        <Button
          type="button"
          className="h-10 w-fit min-w-50 px-6 text-ui-base font-medium"
          size="lg"
          data-testid={TID_LOGIN_API_KEY_CONTINUE_BUTTON}
          disabled={busy}
          onClick={() => void saveApiKeyProvider()}
        >
          {saving ? <LoaderCircle className="size-4 animate-spin" /> : null}
          {intl.formatMessage({ id: "login.apiKey.continue" })}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-10 w-fit min-w-50 px-6 text-ui-base font-medium"
          size="lg"
          data-testid={TID_LOGIN_API_KEY_CANCEL_BUTTON}
          disabled={busy}
          onClick={onCancel}
        >
          {intl.formatMessage({ id: "login.apiKey.cancel" })}
        </Button>
        <Button
          type="button"
          variant="link"
          className="mt-0.5 h-7 w-fit text-ui-base text-foreground-subtle hover:text-foreground"
          data-testid={TID_LOGIN_API_KEY_SKIP_BUTTON}
          disabled={busy}
          onClick={() => void skipApiKeyProvider()}
        >
          {skipping ? <LoaderCircle className="size-4 animate-spin" /> : null}
          {intl.formatMessage({ id: "login.skip" })}
        </Button>
      </div>
    </div>
  );
}
