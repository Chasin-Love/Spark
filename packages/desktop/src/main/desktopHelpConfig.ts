import { net } from "electron";
import {
  buildHelpAppConfigUrl,
  buildSparkSourceHeadersFromContext,
  createHelpAppConfigReader,
  isInertEndpointOrigin,
  resolveOptionalSparkAuthorization,
  type SparkJwtTokenResolver,
  SPARK_ENV,
} from "@spark/shared";

export function createDesktopHelpConfigReader(options: {
  resolveEndpointOrigin: () => Promise<string>;
  appVersion: string;
  deviceMid: string;
  /** The current UI language; previously not sent, so X-Client-Language was fixed at unknown. */
  getClientLanguage: () => string;
  resolveForgeJwtToken?: SparkJwtTokenResolver;
}) {
  const read = createHelpAppConfigReader({
    fetchImpl: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
  });
  return async () => {
    const endpointOrigin = await options.resolveEndpointOrigin();
    // v144: vendor endpoints are off: make no request at all (before any token is read or header built).
    // Before this, the help and community lookup still tried the inert loopback address and logged a warning.
    if (isInertEndpointOrigin(endpointOrigin)) throw new Error("vendor endpoints are off; help config not fetched");
    const authorization = await resolveOptionalSparkAuthorization(options.resolveForgeJwtToken);
    return read(
      buildHelpAppConfigUrl(
        endpointOrigin,
        options.appVersion,
        `${process.platform}-${process.arch}`,
      ),
      {
        ...(authorization ? { Authorization: authorization } : {}),
        ...buildSparkSourceHeadersFromContext({
          endpointOrigin,
          appVersion: options.appVersion,
          clientLanguage: options.getClientLanguage(),
          deviceMid: options.deviceMid,
          platform: process.platform,
          arch: process.arch,
          releaseChannel: SPARK_ENV,
          sourceTitle: "electron",
        }),
      },
    );
  };
}
