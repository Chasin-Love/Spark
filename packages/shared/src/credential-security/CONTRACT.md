# Credential security

The backend-shared async encryption adapter; Desktop, Host, CLI, and Provisioning use the same format.
The public surface is module.ts; system keychain ports do not enter the frontend or generic RPC. The default random key is kept by the system credential store;
Linux must use a persistent Secret Service. An explicit environment key is for managed desktop-less environments.
Legacy decoding is only for migration/explicit tests; writes default to v2. An unavailable keychain or missing key must not be classified as login expiry.
File locks, group updates, and actual disk writes remain the caller's existing credential container's job.
The same process and normalized credential path share the default system key load result, including failures; after a failure, unlock and restart
before retrying; the background does not auto-retrigger system authorization. Explicit KeyStore injection is isolated per instance. This cache does not cache
credential files, account profiles, or login Tokens, does not transfer master keys across processes, and does not change system authorization policy.
On desktop, Main exclusively owns the system keychain; Host and the built-in CLI delegate single encrypt/decrypt operations over established private channels.
Requests take no directory argument; the bound directory is Main's call; channel close rejects waiters and ignores late responses.
Only controlled error classifications are returned; message payloads are not logged. Standalone CLI/independent servers keep the local owner.
Spec: docs/plans/2026-10-29-system-credential-storage.md.

The Server calls the system cipher's initialize before opening services. With no desktop it may explicitly mount
SPARK_CREDENTIAL_SECRET_FILE (32-4096 bytes, raw bytes, not combined with a direct environment key),
passing only the file location, never writing the file contents into the environment or logs. A missing/unreadable backend blocks Server readiness.
v1 decoding is compatible with Desktop's original string, CLI trim, and historical default derivation rules; v2 keeps original key semantics.
The bridge protocol rate-limits plaintext UTF-8 bytes and ciphertext expansion separately; each correlatable reply succeeds or is refused once,
and illegal replies or oversized output must not leave waiters or hold the credential file lock.

createServerCredentialCipher is only for Server startup: explicit config wins, else it looks for the already-created
private credential-secret file in the credential directory. With no backend the error includes
the remote config location and reconnection guidance. Desktop Main keeps using createSystemCredentialCipher.

prepareServerCredentialStorage is called only explicitly by Desktop's remote start command, returns void, and does not pass out
the key. Explicit config, an existing conventional file, or v2 data is never rewritten; otherwise, in credential-lock then key-lock order,
it atomically and exclusively publishes a 0600 random key file for that data root. Failures propagate up, and ready is not published.
An independent Server with no prepare argument still follows the original explicit config / system keychain rules.

prepareServerCredentialFile is the entry of the Server prepare command, returning the credential file the Server should use.
When the shared keychain (shared with the same-machine Desktop) is already pinned to the OS source, a Server-owned directory is created and the key prepared inside it;
when an explicit key is configured and the shared keychain already has enc:v2:env:, the shared keychain is kept; the rest follow
prepareServerCredentialStorage's shared-keychain rules. The decision happens inside the shared keychain's credential lock then key lock.
The owned directory and its credential-secret are atomically published via a temp-directory rename; the directory existing means the key is ready.
resolveServerCredentialFile only reads the same fact (whether the owned directory exists) for Core startup,
creating no directory or key; only ENOENT counts as nonexistent, other errors and non-directories throw up. readAssignedCredentialsFile reads the process-assembled SPARK_CREDENTIALS_FILE:
an empty value counts as unset, and a non-absolute path fails directly. Only Source Server Core writes that variable; Desktop Main
deletes the inherited variable at startup, and Desktop's Main, Host, and Agent do not adopt it.

Resolving the default source of a credential directory is solely createSystemCredentialCipher's job; both Server and standalone CLI
discover the private credential-secret. On successful system keychain init, it atomically writes
credential-source (contents only os, no key) inside the same keyring lock, pinning the source to OS; once the prepare flow sees that marker it
must not create a file key instead. An existing v2:os record also pins to OS; source/key invalidation does not switch to another source.
Explicit environment config still wins; source selection and system key loading share one in-process Promise.
A cached key belongs to the recovery generation at load time: if the generation changed by the time the cache hits, the cache is dropped and the key reloaded
inside the keyring lock. Load failures are still cached until process exit.

createLegacyServerCredentialCipher is only for the update-candidate Core hosted by the old Supervisor: with v2 present
it refuses to start, and with only v1 it keeps the old encrypt/decrypt without migrating. Normal Servers and standalone CLIs do not choose this mode.
This compatibility path reuses managed key resolution, accepting explicit values, explicit files, and private conventional files. Writes keep using the historical key that can
authenticate existing v1; a freshly prepared random file must not preempt the old fallback/trim key.

enablePrivateFileKeyFallback is called only by Desktop Main (all platforms) before first credential access, returning whether it took effect;
it has no effect when a key load result already exists. Once enabled, when keychain access fails inside the keyring lock and the directory is not bound to a source
(no credential-source, no v2 ciphertext, no private file), it exclusively publishes a 0600 credential-secret and
uses it. A directory already bound to a source does not switch in this request; when a failure is cached with phase read, missing, invalid, or
managed, the background rechecks in "credential file lock -> keyring lock" order and auto-resets: when clearing is needed it backs up the original file (kept
forever); every reset advances the recovery generation (also advanced when only unbinding); when clearing is needed it writes an empty keychain; it deletes
credential-source, moves away a bad credential-secret when managed, and finally clears that path's failure cache.
load means only the native keyring module import failing, which does not trigger a reset; a loaded module failing to create the entry object counts as read. onReset reports reset, skipped, or failed at each reset's end. Standalone CLI and Server
do not enable it. Spec: the "Desktop private file key fallback and auto reset" section of the spec above.

writeCredentialRecordLocked is the credential container's only write entry (shared by the Host credential service and CLI storage);
the caller must hold the credential file lock. A newly produced enc:v2:os ciphertext this run requires credential-source to be os, else it is
refused with CREDENTIAL_SECURE_STORAGE_UNAVAILABLE and not written to disk. Existing on-disk values and env ciphertext are not checked.
A caller that encrypts before writing to disk must claim the recovery generation with withCredentialGeneration before encrypting, protected through the write by the in-lock generation barrier
: if a reset or corruption recovery happens in between, it is refused with SPARK_CREDENTIAL_STORE_CHANGED and not written to disk,
The caller retries against the current store. This rule is independent of which process encrypts (including encryption by Main over the credential bridge). The scope covers only encryption and in-lock
disk writes; post-commit change notifications must run outside the scope, so listeners' background tasks do not inherit this request's generation.

When default key loading fails, the \`CREDENTIAL_SECURE_STORAGE_UNAVAILABLE\` error carries a controlled \`diagnostic\`
(\`stage\`, optional \`errorCode\`, optional \`osCode\`), with no key, path, or native error text.
observeCredentialKeyFailures registers a process-level observer, notifying only once per default key load failure,
at the same moment as the failure cache; explicit KeyStore injection does not notify. Desktop Main logs a warn on all platforms.
Diagnostics do not enter the credential bridge. Spec: the "key load failure diagnostics" section of the spec above.
