import { WEB_REMOTE_CONTROL_PRODUCT_NAME as PRODUCT } from "#src/web-remote-control/domain/webRemoteControlProductName.js";

/** pre-connection page-header brand: the same logo icon as desktop + the "Spark" wordmark, purely static, not clickable. */
export function WebRemoteControlBrand({ className }: { className?: string }) {
  return (
    <span className={["inline-flex items-center gap-2", className].filter(Boolean).join(" ")}>
      <span className="text-ui-xs font-medium">{PRODUCT}</span>
    </span>
  );
}
