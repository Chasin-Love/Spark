import { X509Certificate } from "node:crypto";
import { checkServerIdentity } from "node:tls";
import { isIP } from "node:net";
import {
  AlgorithmIdentifier,
  AuthorityKeyIdentifier,
  Certificate,
  CertificateChainValidationEngine,
  CryptoEngine,
  NameConstraints,
  RSASSAPSSParams,
} from "pkijs";
import { readFileSync } from "node:fs";
import type { ProxyConfig, Session } from "electron";
import electronUpdater from "electron-updater";
import { EMBEDDED_BROWSER_PARTITION } from "./browserDataManager.js";

// electron-updater is CommonJS; a named import would fail main-process loading in a production ESM package.
const { autoUpdater } = electronUpdater;

export interface DesktopNetworkPolicySettings {
  httpProxy?: string;
  httpProxyNoProxy?: string;
  httpProxyCaCertPath?: string;
  embeddedBrowserAllowInsecureCertificates?: boolean;
}

/**
 * The fallback mode when the settings page proxy is left blank.
 *
 * `direct` is Electron's "never use a proxy" and blocks even the local system proxy;
 * `system` reads the OS network settings (macOS Network preferences / Windows Internet options),
 * unrelated to shell environment variables like `HTTP_PROXY`, so it does not violate the "do not inherit shell environment variables" boundary.
 */
type ProxyFallbackMode = "direct" | "system";

interface DesktopSessionNetworkPolicyOptions {
  /** A fixed egress name, used to tell multiple Sessions' policy logs apart; not passed into user proxy config. */
  name?: string;
  /** Whether to allow all certificate errors for this Session. Only the built-in browser egress may turn this on. */
  allowInsecureCertificates?: boolean;
  /** The fallback mode used when the settings page proxy is blank; default `direct`. */
  fallbackProxyMode?: ProxyFallbackMode;
}

interface DesktopNetworkPolicyLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}

interface DesktopSessionProvider {
  readonly defaultSession: Session;
  fromPartition(partition: string): Session;
}

type CertificateVerifyProc = NonNullable<Parameters<Session["setCertificateVerifyProc"]>[0]>;

interface CertificateLike {
  data?: string;
  fingerprint?: string;
  issuerCert?: CertificateLike | null;
}

const USE_CHROMIUM_DEFAULT_VERIFICATION = -3;
const ACCEPT_CERTIFICATE = 0;
const MAX_CERTIFICATE_CHAIN_DEPTH = 16;

export async function applyDesktopChromiumNetworkPolicies(
  sessionProvider: DesktopSessionProvider,
  settings: DesktopNetworkPolicySettings,
  logger: DesktopNetworkPolicyLogger,
): Promise<void> {
  const targets = [
    {
      name: "default-session",
      session: sessionProvider.defaultSession,
      allowInsecure: false,
      // Spark's own egress to the backend and model APIs converges on the settings page's explicit configuration, untouched by the local system proxy.
      fallbackProxyMode: "direct" as const,
    },
    {
      name: "auto-updater",
      // The updater uses its own Session; configuring only defaultSession would make the settings page proxy and CA ineffective for downloads.
      // Get the actual transport Session from the public entry, avoiding copying electron-updater's internal partition name.
      session: autoUpdater.netSession,
      allowInsecure: false,
      fallbackProxyMode: "direct" as const,
    },
    {
      name: "embedded-browser",
      session: sessionProvider.fromPartition(EMBEDDED_BROWSER_PARTITION),
      // The self-signed allowance opens only on the built-in browser egress: defaultSession carries the renderer's traffic to the Spark backend and model APIs,
      // and allowing there would strip the whole app of TLS protection, out of proportion to the "access an intranet test site" need.
      allowInsecure: settings.embeddedBrowserAllowInsecureCertificates === true,
      // The built-in browser is the user's own browsing egress; left blank it follows the system proxy, consistent with the local browser;
      // otherwise a site that needs a proxy only gets ERR_CONNECTION_TIMED_OUT, leaving the user with no way forward.
      fallbackProxyMode: "system" as const,
    },
  ] as const;

  await Promise.all(
    targets.map(async (target) => {
      try {
        await applyDesktopSessionNetworkPolicy(target.session, settings, logger, {
          name: target.name,
          allowInsecureCertificates: target.allowInsecure,
          fallbackProxyMode: target.fallbackProxyMode,
        });
      } catch (error) {
        // The built-in Browser uses a separate partition, and only defaultSession used to be configured; meanwhile
        // one Session's startup failure must not block the other egress, or renderer and Browser would drift apart again.
        logger.warn(`[desktop-network] ${target.name} network policy apply failed:`, error);
      }
    }),
  );
}

export async function applyDesktopSessionNetworkPolicy(
  targetSession: Session,
  settings: DesktopNetworkPolicySettings,
  logger: DesktopNetworkPolicyLogger,
  options: DesktopSessionNetworkPolicyOptions = {},
): Promise<void> {
  const proxyConfig = buildElectronProxyConfig(
    settings.httpProxy,
    settings.httpProxyNoProxy,
    options.fallbackProxyMode,
  );
  await targetSession.setProxy(proxyConfig);
  await targetSession.closeAllConnections();

  // Allow-all is looser than a custom CA; when both are configured, the former wins, avoiding the confusion of "switch on yet still rejected".
  const verifyProc = options.allowInsecureCertificates
    ? createInsecureCertificateVerifyProc()
    : createCustomCaCertificateVerifyProcFromFile(settings.httpProxyCaCertPath, logger);
  targetSession.setCertificateVerifyProc(verifyProc);

  const bypassState = proxyConfig.proxyBypassRules ? "enabled" : "disabled";
  const customCaState = verifyProc ? "enabled" : "disabled";
  // Multiple Sessions share the policy entry; without a name, updater logs would be mistaken for the main UI egress.
  logger.info(
    `[desktop-network] ${options.name ?? "session"} proxy mode=${proxyConfig.mode ?? "fixed_servers"} bypass=${bypassState} customCa=${customCaState} insecureCerts=${options.allowInsecureCertificates ? "allowed" : "rejected"}`,
  );
}

/**
 * The verification path that allows all certificate errors.
 *
 * Only for the built-in browser partition: an intranet test site with a self-signed certificate gets no
 * Chrome security interstitial inside an Electron `<webview>`; after rejection only a blank chrome-error page remains, leaving the user no way to allow it.
 */
export function createInsecureCertificateVerifyProc(): CertificateVerifyProc {
  return (_request, callback) => {
    callback(ACCEPT_CERTIFICATE);
  };
}

export function buildElectronProxyConfig(
  httpProxy: string | undefined,
  noProxy?: string | undefined,
  fallbackMode: ProxyFallbackMode = "direct",
): ProxyConfig {
  const proxyRules = normalizeProxyRules(httpProxy);
  if (!proxyRules) {
    // Blank carries no proxyBypassRules: bypass rules are only meaningful for fixed_servers,
    // and in `system` mode the exception list is maintained by the OS itself (e.g. macOS' "ignore these hosts").
    return { mode: fallbackMode };
  }
  const proxyConfig: ProxyConfig = {
    mode: "fixed_servers",
    proxyRules,
  };
  const proxyBypassRules = normalizeProxyBypassRules(noProxy);
  if (proxyBypassRules) {
    proxyConfig.proxyBypassRules = proxyBypassRules;
  }
  return proxyConfig;
}

export function createCustomCaCertificateVerifyProcFromFile(
  caCertPath: string | undefined,
  logger: Pick<DesktopNetworkPolicyLogger, "warn">,
): CertificateVerifyProc | null {
  const trimmed = caCertPath?.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const trustedCertificates = readCustomCaCertificatesFromPem(readFileSync(trimmed, "utf8"));
    if (trustedCertificates.length === 0) {
      logger.warn(`[desktop-network] custom CA file contains no certificates: ${trimmed}`);
      return null;
    }
    return createCustomCaCertificateVerifyProc(trustedCertificates);
  } catch (error) {
    logger.warn(`[desktop-network] failed to load custom CA file: ${trimmed}`, error);
    return null;
  }
}

const CERT_AUTHORITY_INVALID = -202;
const SERVER_AUTH_OID = "1.3.6.1.5.5.7.3.1";
const ANY_EXTENDED_KEY_USAGE_OID = "2.5.29.37.0";
// Only accept critical extensions that the chain verifier, name validation and the purpose checks below actually handle; parseable does not mean its semantics are supported.
const SUPPORTED_CRITICAL_CERTIFICATE_EXTENSIONS = new Set([
  "2.5.29.14", // subjectKeyIdentifier
  "2.5.29.15", // keyUsage
  "2.5.29.17", // subjectAltName
  "2.5.29.19", // basicConstraints
  "2.5.29.30", // nameConstraints
  "2.5.29.32", // certificatePolicies
  "2.5.29.33", // policyMappings
  "2.5.29.35", // authorityKeyIdentifier
  "2.5.29.36", // policyConstraints
  "2.5.29.37", // extKeyUsage
  "2.5.29.54", // inhibitAnyPolicy
]);
const certificateCrypto = new CryptoEngine({ name: "node", crypto: globalThis.crypto });

export function createCustomCaCertificateVerifyProc(
  trustedCertificates: readonly X509Certificate[],
): CertificateVerifyProc | null {
  if (trustedCertificates.length === 0) return null;
  const trustedCerts = trustedCertificates.map((cert) => Certificate.fromBER(cert.raw));
  // A fullchain may include the server's leaf certificate; ordinary chain building only uses anchors with CA signing eligibility, avoiding the leaf matching first.
  // Self-signed server certificates still match verbatim against the full configured set; the user's explicit trust is not revoked by CA eligibility.
  const trustedAuthorities = trustedCerts.filter((_, index) => trustedCertificates[index]!.ca);
  return (request, callback) => {
    // A custom CA only adds trust roots; other errors keep Chromium's verdict. An unknown CA can mask weak-algorithm errors, which the chain verification rejects separately.
    if (request.errorCode !== CERT_AUTHORITY_INVALID) {
      callback(USE_CHROMIUM_DEFAULT_VERIFICATION);
      return;
    }
    void verifyCustomCaChain(
      request.hostname,
      request.certificate,
      trustedCerts,
      trustedAuthorities,
    )
      .then((valid) => callback(valid ? ACCEPT_CERTIFICATE : USE_CHROMIUM_DEFAULT_VERIFICATION))
      .catch(() => callback(USE_CHROMIUM_DEFAULT_VERIFICATION));
  };
}

export function readCustomCaCertificatesFromPem(pem: string): X509Certificate[] {
  return (pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? []).map(
    (block) => new X509Certificate(block),
  );
}

async function verifyCustomCaChain(
  hostname: string,
  certificate: CertificateLike,
  trustedCerts: Certificate[],
  trustedAuthorities: Certificate[],
): Promise<boolean> {
  const chain: X509Certificate[] = [];
  const seen = new Set<string>();
  let current: CertificateLike | null | undefined = certificate;
  while (current && chain.length < MAX_CERTIFICATE_CHAIN_DEPTH) {
    if (!current.data) return false;
    const parsed = new X509Certificate(current.data);
    if (seen.has(parsed.fingerprint256)) break;
    seen.add(parsed.fingerprint256);
    chain.push(parsed);
    current = current.issuerCert;
  }
  const leaf = chain[0];
  if (!leaf || checkServerIdentity(hostname, leaf.toLegacyObject())) return false;
  const certs = chain.reverse().map((cert) => Certificate.fromBER(cert.raw));
  const endEntity = certs.at(-1)!;
  // PKIjs completes signature, validity, CA, name/policy and critical extension checks; matching only the root fingerprint in the chain is not enough.
  const engine = new CertificateChainValidationEngine({ certs, trustedCerts: trustedAuthorities });
  // Chromium has already produced an ordered chain; a generic chain builder revisiting cross-signed certificates would recurse without end.
  // Advance only along the received chain toward the root; an explicitly trusted anchor may terminate it directly, and the chain-length cap then truly bounds verification work.
  engine.findIssuer = async (cert, validation, crypto) => {
    const index = certs.indexOf(cert);
    const authority = cert.extensions?.find(
      (extension) => extension.extnID === "2.5.29.35",
    )?.parsedValue;
    let issuers: Certificate[];
    if (
      authority instanceof AuthorityKeyIdentifier &&
      !authority.keyIdentifier &&
      authority.authorityCertIssuer
    ) {
      // PKIjs mistakes GeneralName[] for a single DN; issuer/serial points at the issuing certificate's issuer, not its subject.
      issuers = [];
      for (const candidate of [...trustedAuthorities, ...certs.slice(0, index)]) {
        if (
          !cert.issuer.isEqual(candidate.subject) ||
          !authority.authorityCertSerialNumber?.isEqual(candidate.serialNumber)
        )
          continue;
        if (
          !authority.authorityCertIssuer.some(
            (name) => name.type === 4 && candidate.issuer.isEqual(name.value),
          )
        )
          continue;
        if (await cert.verify(candidate, crypto)) issuers.push(candidate);
      }
    } else {
      issuers = await validation.defaultFindIssuer(cert, validation, crypto);
    }
    return issuers.filter(
      (issuer) =>
        trustedAuthorities.includes(issuer) ||
        (certs.indexOf(issuer) >= 0 && certs.indexOf(issuer) < index),
    );
  };
  const result = await engine.verify({}, certificateCrypto);
  let verifiedPath = result.certificatePath;
  if (!result.result) {
    if (certs.length !== 1) return false;
    // PKIjs clones a single-certificate anchor and checks it as a CA, returning 14 rather than the short-chain error 9 when it is not a CA or lacks signing purpose.
    // Only add trust for a self-signed server certificate the user configured verbatim; it still passes the full leaf-certificate constraints below.
    const anchor = trustedCerts.find((cert) =>
      Buffer.from(cert.toSchema().toBER(false)).equals(leaf.raw),
    );
    const now = Date.now();
    if (
      !anchor ||
      !endEntity.subject.isEqual(endEntity.issuer) ||
      !leaf.verify(leaf.publicKey) ||
      now < anchor.notBefore.value.getTime() ||
      now > anchor.notAfter.value.getTime()
    )
      return false;
    verifiedPath = [endEntity];
  }
  if (!verifiedPath) return false;
  if (!verifyPathNameConstraints(verifiedPath, hostname)) return false;
  // TLS server purpose and pathLen are not imposed by the generic PKIjs policy verifier; fill them in per the actually verified path.
  return verifiedPath.every((cert, index) => {
    // PKIjs' basicCheck only runs extension checks on CAs; leaf certificates would miss unknown critical and TLS keyUsage checks.
    // A PKIjs structural parse failure returns a truthy object carrying parsingError, so the presence of parsedValue alone cannot allow it.
    // An explicitly trusted single-certificate path must also pass the same constraints; a trust-anchor match must not bypass purpose validation.
    if (
      cert.extensions?.some(
        (extension) =>
          extension.critical &&
          (!SUPPORTED_CRITICAL_CERTIFICATE_EXTENSIONS.has(extension.extnID) ||
            !extension.parsedValue ||
            "parsingError" in extension.parsedValue),
      )
    )
      return false;
    const usage = cert.extensions?.find((extension) => extension.extnID === "2.5.29.15");
    if (usage) {
      // DER decodable does not mean the extension structure is right: objects like INTEGER also have valueHexView and must not be treated as BIT STRING.
      const tag = usage.parsedValue?.idBlock;
      if (tag?.tagClass !== 1 || tag.tagNumber !== 3 || tag.isConstructed) return false;
      const bits: Uint8Array | undefined = usage.parsedValue?.valueBlock?.valueHexView;
      const unused: number | undefined = usage.parsedValue?.valueBlock?.unusedBits;
      // keyUsage has only 9 defined bits; validate the whole path, avoiding the library reading a CA's INTEGER as a signing bit.
      if (
        !bits?.length ||
        bits.length > 2 ||
        unused === undefined ||
        unused < 0 ||
        unused > 7 ||
        (bits.at(-1)! & ((1 << unused) - 1)) !== 0 ||
        (bits.length === 2 && (bits[1]! & 0x7f) !== 0) ||
        (bits[0] === 0 && (bits[1] ?? 0) === 0) ||
        (((bits[0]! & 0x01) !== 0 || ((bits[1] ?? 0) & 0x80) !== 0) && (bits[0]! & 0x08) === 0)
      )
        return false;
      // Current Chromium's server handshake needs a signature; no keyUsage extension means that purpose restriction is not imposed.
      if (index === 0 && (bits[0]! & 0x80) === 0) return false;
      if (index > 0 && (bits[0]! & 0x04) === 0) return false;
      const isCa = cert.extensions?.find((extension) => extension.extnID === "2.5.29.19")
        ?.parsedValue?.cA;
      if ((bits[0]! & 0x04) !== 0 && isCa !== true) return false;
    }
    // An unknown CA's high-priority error can mask weak signature/key; a WebCrypto signature success does not prove the strength is adequate.
    if (
      [
        "1.2.840.113549.1.1.4",
        "1.2.840.113549.1.1.5",
        "1.2.840.10040.4.3",
        "1.2.840.10045.4.1",
      ].includes(cert.signatureAlgorithm.algorithmId)
    )
      return false;
    if (cert.signatureAlgorithm.algorithmId === "1.2.840.113549.1.1.10") {
      // PSS' digest hides in the parameters; an omitted field reads as the SHA-1 default, so checking only the outer signature OID is not enough.
      const params = cert.signatureAlgorithm.algorithmParams;
      const pss = new RSASSAPSSParams(params ? { schema: params } : {});
      const strongDigests = [
        "2.16.840.1.101.3.4.2.4",
        "2.16.840.1.101.3.4.2.1",
        "2.16.840.1.101.3.4.2.2",
        "2.16.840.1.101.3.4.2.3",
      ];
      if (
        !strongDigests.includes(pss.hashAlgorithm.algorithmId) ||
        pss.maskGenAlgorithm.algorithmId !== "1.2.840.113549.1.1.8" ||
        !pss.maskGenAlgorithm.algorithmParams
      )
        return false;
      const maskDigest = new AlgorithmIdentifier({ schema: pss.maskGenAlgorithm.algorithmParams });
      if (!strongDigests.includes(maskDigest.algorithmId)) return false;
    }
    const key = new X509Certificate(Buffer.from(cert.toSchema().toBER(false))).publicKey;
    if (
      (key.asymmetricKeyType === "rsa" || key.asymmetricKeyType === "rsa-pss") &&
      (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
    )
      return false;
    const eku = cert.extensions?.find((extension) => extension.extnID === "2.5.29.37")?.parsedValue;
    if (
      eku &&
      !eku.keyPurposes.includes(SERVER_AUTH_OID) &&
      !eku.keyPurposes.includes(ANY_EXTENDED_KEY_USAGE_OID)
    )
      return false;
    const basic = cert.extensions?.find(
      (extension) => extension.extnID === "2.5.29.19",
    )?.parsedValue;
    if (typeof basic?.pathLenConstraint === "number") {
      const intermediateCount = verifiedPath!
        .slice(1, index)
        .filter((child) => !child.subject.isEqual(child.issuer)).length;
      if (intermediateCount > basic.pathLenConstraint) return false;
    }
    return true;
  });
}

function dnsConstraint(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.toLowerCase().replace(/\.$/, "");
  const domain = normalized.startsWith(".") ? normalized.slice(1) : normalized;
  return domain.length > 0 &&
    domain.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))
    ? normalized
    : null;
}

function matchesNameConstraint(type: number, name: unknown, constraint: unknown): boolean {
  if (type === 2) {
    const value = dnsConstraint(name);
    const allowed = dnsConstraint(constraint);
    if (!value || value.startsWith(".") || !allowed) return false;
    return allowed.startsWith(".")
      ? value.endsWith(allowed)
      : value === allowed || value.endsWith("." + allowed);
  }
  const address: Uint8Array | undefined = (name as { valueBlock?: { valueHexView?: Uint8Array } })
    ?.valueBlock?.valueHexView;
  const range: Uint8Array | undefined = (
    constraint as { valueBlock?: { valueHexView?: Uint8Array } }
  )?.valueBlock?.valueHexView;
  return Boolean(
    address &&
    range &&
    (address.length === 4 || address.length === 16) &&
    range.length === address.length * 2 &&
    address.every(
      (byte, index) =>
        (byte & range[index + address.length]!) ===
        (range[index]! & range[index + address.length]!),
    ),
  );
}

function verifyPathNameConstraints(path: readonly Certificate[], hostname: string): boolean {
  // PKIjs merges the permitted sets of all levels and matches with OR, and may check only any one name in the SAN.
  // Each CA level constrains all descendant names independently: OR within a level, AND across levels; a child CA must not widen its parent's authorization.
  for (let issuerIndex = 1; issuerIndex < path.length; issuerIndex++) {
    const extension = path[issuerIndex]!.extensions?.find((item) => item.extnID === "2.5.29.30");
    if (!extension) continue;
    const constraints = extension.parsedValue;
    if (!(constraints instanceof NameConstraints) || "parsingError" in constraints) return false;
    const permitted = constraints.permittedSubtrees ?? [];
    const excluded = constraints.excludedSubtrees ?? [];
    if (permitted.length + excluded.length === 0) return false;
    // Unsupported name forms or distances must not be silently ignored; stay fail-closed rather than claim a full RFC 5280 implementation.
    for (const subtree of [...permitted, ...excluded]) {
      if ((subtree.minimum ?? 0) !== 0 || subtree.maximum !== undefined) return false;
      if (subtree.base.type === 2) {
        if (!dnsConstraint(subtree.base.value)) return false;
      } else if (subtree.base.type === 7) {
        const bytes = subtree.base.value?.valueBlock?.valueHexView;
        if (!(bytes instanceof Uint8Array) || (bytes.length !== 8 && bytes.length !== 32))
          return false;
      } else return false;
    }
    for (let subjectIndex = 0; subjectIndex < issuerIndex; subjectIndex++) {
      const subject = path[subjectIndex]!;
      if (subjectIndex > 0 && subject.subject.isEqual(subject.issuer)) continue;
      const names = subject.extensions?.find((item) => item.extnID === "2.5.29.17")?.parsedValue
        ?.altNames;
      if (names !== undefined && !Array.isArray(names)) return false;
      // A leaf certificate under constraints must present a checkable SAN; CN fallback or wildcards gain no extra trust through this.
      if (
        subjectIndex === 0 &&
        (!names?.some((name: { type: number }) => name.type === (isIP(hostname) ? 7 : 2)) ||
          names.some(
            (name: { type: number; value: unknown }) =>
              name.type === 2 &&
              (!dnsConstraint(name.value) || dnsConstraint(name.value)!.startsWith(".")),
          ))
      )
        return false;
      for (const name of names ?? []) {
        const allowed = permitted.filter((subtree) => subtree.base.type === name.type);
        if (
          excluded.some(
            (subtree) =>
              subtree.base.type === name.type &&
              matchesNameConstraint(name.type, name.value, subtree.base.value),
          )
        )
          return false;
        if (
          allowed.length > 0 &&
          !allowed.some((subtree) =>
            matchesNameConstraint(name.type, name.value, subtree.base.value),
          )
        )
          return false;
      }
    }
  }
  return true;
}

function normalizeProxyRules(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const url = new URL(candidate);
    const auth = url.username ? `${url.username}${url.password ? `:${url.password}` : ""}@` : "";
    return `${url.protocol}//${auth}${url.host}`;
  } catch {
    return undefined;
  }
}

function normalizeProxyBypassRules(value: string | undefined): string | undefined {
  const tokens = value
    ?.split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  return tokens && tokens.length > 0 ? tokens.join(",") : undefined;
}
