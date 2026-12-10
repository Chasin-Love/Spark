import {
  createLegacyCredentialCipher,
  type CredentialCipher,
} from "@spark/shared/credential-security";
export type SparkCredentialCipher = CredentialCipher;
export interface SparkCredentialCipherOptions {
  env?: Record<string, string | undefined>;
}
/** Only for compatibility with the old format; the production credential store uses the system secure storage by default.*/
export function createSparkCredentialCipher(options: SparkCredentialCipherOptions = {}) {
  return createLegacyCredentialCipher(options.env);
}
export function isEncryptedSparkCredentialValue(value: string): boolean {
  return value.startsWith("enc:");
}
