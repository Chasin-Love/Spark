/**
 * Spark: nothing connects to the vendor's own servers (Z.ai / BigModel) unless the user turned the
 * master switch on on purpose (SPARK_ALLOW_VENDOR_ENDPOINTS=1). A user's own API key for these
 * providers is a normal provider call and does not go through this guard.
 */
const VENDOR_HOST_PATTERN = /(^|\.)(z\.ai|bigmodel\.cn|zhipuai\.cn|codegeex\.cn)$/iu;

export class VendorEndpointDisabledError extends Error {
  readonly code = "vendor_endpoint_disabled";
  constructor(host: string) {
    super(
      `Spark did not contact ${host}. Vendor account services are off. ` +
        "Set SPARK_ALLOW_VENDOR_ENDPOINTS=1 only if you want that on purpose.",
    );
    this.name = "VendorEndpointDisabledError";
  }
}

export function isVendorHost(url: string): boolean {
  try {
    return VENDOR_HOST_PATTERN.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function assertVendorEndpointAllowed(
  url: string,
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.SPARK_ALLOW_VENDOR_ENDPOINTS === "1") return;
  if (isVendorHost(url)) throw new VendorEndpointDisabledError(new URL(url).hostname);
}
