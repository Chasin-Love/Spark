import type { OAuthProviderId } from "@spark/shared";
import { BIGMODEL_PROVIDER_ID, ZAI_PROVIDER_ID } from "@spark/shared";
import { LogInIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
// Spark: the same plain neutral badges as the provider cards. No vendor mark, no special treatment.
import bigModelIcon from "@/assets/provider-icons/model-provider-neutral-bigmodel.svg";
import zaiIcon from "@/assets/provider-icons/model-provider-neutral-zai.svg";

const OAUTH_PROVIDER_ICON_SRC: Partial<Record<OAuthProviderId, string>> = {
  [BIGMODEL_PROVIDER_ID]: bigModelIcon,
  [ZAI_PROVIDER_ID]: zaiIcon,
};

export function renderOAuthProviderIcon(provider: OAuthProviderId, className?: string) {
  const src = OAUTH_PROVIDER_ICON_SRC[provider];
  if (!src) {
    return <LogInIcon className={cn("shrink-0", className)} />;
  }

  return (
    <img src={src} alt="" aria-hidden="true" className={cn("shrink-0 object-contain", className)} />
  );
}
