export interface BrowserLocalPreviewContract {
  /** Trusted-host calls only; after validating the file, authorize its directory. Non-file URLs return as-is and grant no new permission. */
  resolveNavigation(url: string): Promise<string>;
  /** Re-validate signature and real path on every request; no write capability, no business events emitted. */
  respond(request: Request): Promise<Response>;
}
