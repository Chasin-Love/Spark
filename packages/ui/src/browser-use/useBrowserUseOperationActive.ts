import { useEffect, useState } from "react";

/**
 * Reuses the browser-use tab mouse icon's 5-second operation deadline.
 * The icon and the in-browser hint must share this one judgment, or one side could think the tool is still executing while the other thinks it finished.
 */
export function useBrowserUseOperationActive(operationUntil = 0): boolean {
  const [expiredOperationUntil, setExpiredOperationUntil] = useState(0);
  const isActive = operationUntil > Date.now() && expiredOperationUntil !== operationUntil;

  useEffect(() => {
    const remainingMs = operationUntil - Date.now();
    if (remainingMs <= 0) return;
    const timer = window.setTimeout(() => setExpiredOperationUntil(operationUntil), remainingMs);
    return () => window.clearTimeout(timer);
  }, [operationUntil]);

  return isActive;
}
