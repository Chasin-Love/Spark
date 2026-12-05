export interface WebRemoteControlFeatureGate {
  isEnabled(): boolean;
  assertEnabled(): void;
}

/** Phone remote control goes through the vendor relay, so it is OFF unless this is set to "1". */
export const SPARK_ENABLE_PHONE_REMOTE_ENV = "SPARK_ENABLE_PHONE_REMOTE";

export function isPhoneRemoteEnabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[SPARK_ENABLE_PHONE_REMOTE_ENV]?.trim() === "1";
}

export function createWebRemoteControlFeatureGate(
  enabled: boolean = isPhoneRemoteEnabledByEnv(),
): WebRemoteControlFeatureGate {
  return {
    isEnabled: () => enabled,
    assertEnabled: () => {
      if (!enabled) {
        throw new Error(
          `Phone remote control is off. Set ${SPARK_ENABLE_PHONE_REMOTE_ENV}=1 to turn it on (it uses the vendor relay).`,
        );
      }
    },
  };
}
