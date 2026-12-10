import { SparkAppLogo } from "@spark/ui/app-logo";
import type { WebRegionalLoginActionsProps } from "#src/auth/WebRegionalLoginActions.js";
import { getWebAuthCopy } from "./webAuthLocale.js";

interface WebLoginPageProps {
  onLogin: WebRegionalLoginActionsProps["onLogin"];
}

// This page used to offer a vendor account sign-in. It now only explains that no vendor sign-in is used.
export function WebLoginPage(_props: WebLoginPageProps) {
  const copy = getWebAuthCopy();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-8 text-foreground">
      <section className="w-full max-w-sm rounded-lg border border-card-border bg-card p-5 shadow-sm">
        <div className="mb-5 flex items-center gap-3">
          <SparkAppLogo className="size-10" />
          <div className="min-w-0">
            <div className="text-ui-xs font-medium text-foreground">{copy.brand}</div>
          </div>
        </div>
        <p className="text-ui-xs leading-6 text-foreground-subtle">
          Remote control through a vendor account is switched off in this copy. Nothing here signs in to any vendor.
        </p>
      </section>
    </main>
  );
}
