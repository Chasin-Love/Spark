import type { ReactNode } from "react";
import type { FileApplicationInfo } from "@spark/shared";
import { ExternalLinkIcon } from "lucide-react";
import { FileApplicationIcon } from "@/file-menu/FileApplicationIcon.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/** Show the identity of the default app only when it is known; a neutral system action must not borrow the icon of the first candidate or a historical choice. */
export function DefaultFileApplicationLabel({
  application,
  children,
}: {
  application?: FileApplicationInfo | null;
  children?: ReactNode;
}) {
  const { intl } = useSparkIntl();
  const label =
    children ??
    intl.formatMessage(
      { id: application ? "fileActions.openInApplication" : "chat.previewCards.openDefaultApp" },
      application ? { application: application.name } : undefined,
    );
  return (
    <>
      {application ? (
        <FileApplicationIcon applicationId={application.id} iconDataUrl={application.iconDataUrl} />
      ) : (
        <ExternalLinkIcon aria-hidden="true" className="size-4" />
      )}
      {/* When the app name is long it stays on a single line, so one character is not squeezed onto a second line; the full action can still be seen via title. */}
      <span
        className="min-w-0 flex-1 truncate"
        title={typeof label === "string" ? label : undefined}
      >
        {label}
      </span>
    </>
  );
}
