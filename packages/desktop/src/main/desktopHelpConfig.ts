import { net } from "electron";
import {
  buildHelpAppConfigUrl,
  buildSparkSourceHeadersFromContext,
  createHelpAppConfigReader,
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
  resolveZcodeJwtToken?: SparkJwtTokenResolver;
}) {
  const read = createHelpAppConfigReader({
    fetchImpl: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
  });
  return async () => {
    const endpointOrigin = await options.resolveEndpointOrigin();
    const authorization = await resolveOptionalSparkAuthorization(options.resolveZcodeJwtToken);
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
