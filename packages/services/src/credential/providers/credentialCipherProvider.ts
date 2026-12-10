import {
  createLegacyCredentialCipher,
  type CredentialCipher,
} from "@spark/shared/credential-security";
export type CredentialCipherProvider = CredentialCipher;
/** The old format is only for historical import or explicit fixtures; the default service uses the system secure storage. */
export function createCredentialCipherProvider(options: { env?: NodeJS.ProcessEnv } = {}) {
  return createLegacyCredentialCipher(options.env);
}
