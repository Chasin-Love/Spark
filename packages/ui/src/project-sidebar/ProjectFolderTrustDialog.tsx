import { useRef } from "react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

export interface ProjectFolderTrustRequest {
  roots: string[];
  /** Shows this time's name when a chat fixed directory is created; restore keeps the name of the already confirmed project. */
  projectName?: string;
  /** The remote device name; the local name is translated at render time, to avoid keeping an old translation after a language switch. */
  deviceLabel?: string;
  restoring: boolean;
  resolve(accepted: boolean): void;
}

export function ProjectFolderTrustDialog({
  request,
  onClosed,
}: {
  request: ProjectFolderTrustRequest;
  onClosed(): void;
}) {
  const { intl } = useSparkIntl();
  const cancel = useRef<HTMLButtonElement>(null);
  const msg = (id: string) => intl.formatMessage({ id: `project.${id}` });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) request.resolve(false);
      }}
    >
      <DialogContent
        data-testid="project-folder-trust-dialog"
        className="max-h-dvh overflow-y-auto sm:max-w-md"
        onOpenAutoFocus={(event) => {
          // Trust must be an explicit choice; the global Enter of an ordinary confirmation box would mistake consecutive keypresses for authorization.
          event.preventDefault();
          cancel.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <DialogTitle className="pr-8 text-ui-lg font-semibold">
          {msg(request.roots.length === 1 ? "trustFolderTitle" : "trustFoldersTitle")}
        </DialogTitle>
        <div className="grid min-w-0 gap-2">
          {request.projectName ? <p className="break-words">{request.projectName}</p> : null}
          <p className="break-words text-foreground-subtle">
            {request.deviceLabel ?? msg("thisComputer")}
          </p>
          <ul className="max-h-48 min-w-0 space-y-2 overflow-y-auto font-mono text-ui-sm select-text">
            {request.roots.map((root) => (
              <li key={root} data-testid="project-folder-trust-path" className="break-all">
                {root}
              </li>
            ))}
          </ul>
        </div>
        <DialogDescription>{msg("trustFoldersDescription")}</DialogDescription>
        <DialogFooter>
          <Button
            ref={cancel}
            variant="secondary"
            data-testid="project-folder-trust-cancel"
            onClick={() => request.resolve(false)}
          >
            {msg("cancel")}
          </Button>
          <Button
            data-testid="project-folder-trust-confirm"
            className="h-auto min-h-7 whitespace-normal"
            onClick={() => request.resolve(true)}
          >
            {msg(request.restoring ? "trustFoldersAndRestore" : "trustFoldersAndCreate")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
