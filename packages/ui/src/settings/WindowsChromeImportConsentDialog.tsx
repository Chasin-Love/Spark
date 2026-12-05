import { LoaderCircle } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

export function WindowsChromeImportConsentDialog({
  checked,
  importing,
  open,
  onCheckedChange,
  onConfirm,
  onOpenChange,
  windowsAdminPath = true,
}: {
  checked: boolean;
  importing: boolean;
  open: boolean;
  onCheckedChange: (checked: boolean) => void;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  // True for the Windows App-Bound flow (administrator access wording);
  // false for the plain import, where no elevated access is requested.
  windowsAdminPath?: boolean;
}) {
  const { intl } = useSparkIntl();
  const titleId = windowsAdminPath
    ? "settings.browser.import.adminConfirmTitle"
    : "settings.browser.import.confirmTitle";
  const descriptionId = windowsAdminPath
    ? "settings.browser.import.adminConfirmDescription"
    : "settings.browser.import.confirmDescription";
  const consentId = windowsAdminPath
    ? "settings.browser.import.adminConsent"
    : "settings.browser.import.consent";
  const actionId = windowsAdminPath
    ? "settings.browser.import.adminConfirmAction"
    : "settings.browser.import.confirmAction";
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {intl.formatMessage({ id: titleId })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {intl.formatMessage({ id: descriptionId })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label className="flex items-start gap-3 rounded-lg border border-border bg-surface px-3 py-3 text-ui-base text-foreground">
          <Checkbox
            checked={checked}
            disabled={importing}
            onCheckedChange={(value) => onCheckedChange(value === true)}
            aria-label={intl.formatMessage({ id: consentId })}
          />
          <span>{intl.formatMessage({ id: consentId })}</span>
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={importing}>
            {intl.formatMessage({ id: "common.cancel" })}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={!checked || importing}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {importing ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : null}
            {intl.formatMessage({ id: actionId })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
