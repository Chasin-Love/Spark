/** The type contract of the existing entry; it creates no second state or forwarding implementation. */
export interface EmbeddedBrowserPermissionContract {
  applyEmbeddedBrowserPermissionPolicy: typeof import("@desktop/main/embeddedBrowserPermissionPolicy.js").applyEmbeddedBrowserPermissionPolicy;
}
