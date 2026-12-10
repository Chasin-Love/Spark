import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import forge from "node-forge";
import { getAppConfigDir } from "../paths.js";

// The app scenario's self-signed CA (distinct from the debug capture proxy set, used only in the debug environment).
// On the program's first start a self-signed root CA is generated, with the public certificate for the agent child process to trust via NODE_EXTRA_CA_CERTS,
// and the private key for the egress proxy to re-sign TLS. If it already exists it is reused as is, keeping the certificate fingerprint stable and not drifting once trusted.

const APP_CA_CERT_FILE = "spark-network-ca.pem";
const APP_CA_KEY_FILE = "spark-network-ca.key";
const CA_VALIDITY_YEARS = 10;
const CA_KEY_BITS = 2048;

export interface AppCaCertPaths {
  certPath: string;
  keyPath: string;
}

export function getAppCaCertPaths(): AppCaCertPaths {
  const certDir = join(getAppConfigDir(), "certs");
  return {
    certPath: join(certDir, APP_CA_CERT_FILE),
    keyPath: join(certDir, APP_CA_KEY_FILE),
  };
}

/**
 * Ensures the app's self-signed CA exists; generates one when missing. Returns the certificate (public key) path.
 * Idempotent: when both the certificate and the private key already exist it returns directly, without regenerating.
 */
export function ensureAppCaCert(): string {
  const { certPath, keyPath } = getAppCaCertPaths();
  if (existsSync(certPath) && existsSync(keyPath)) {
    return certPath;
  }

  const { certPem, keyPem } = generateSelfSignedCa();
  mkdirSync(join(getAppConfigDir(), "certs"), { recursive: true });
  // The private key holds sensitive material, so permissions are tightened to 0600; the public certificate is readable.
  writeFileSync(certPath, certPem, { mode: 0o644 });
  writeFileSync(keyPath, keyPem, { mode: 0o600 });
  return certPath;
}

function generateSelfSignedCa(): { certPem: string; keyPem: string } {
  const keys = forge.pki.rsa.generateKeyPair(CA_KEY_BITS);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  // Use a cryptographic random number for the serial number, with the first byte cleared to avoid being parsed as negative.
  const serial = randomBytes(16);
  serial[0] = serial[0]! & 0x7f;
  cert.serialNumber = serial.toString("hex");

  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + CA_VALIDITY_YEARS);
  cert.validity.notBefore = notBefore;
  cert.validity.notAfter = notAfter;

  const attrs = [
    { name: "commonName", value: "Local Network CA" },
    { name: "organizationName", value: "Local" },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs); // Self-signed: issuer == subject
  cert.setExtensions([
    { name: "basicConstraints", cA: true, critical: true },
    { name: "keyUsage", critical: true, keyCertSign: true, cRLSign: true, digitalSignature: true },
    { name: "subjectKeyIdentifier" },
  ]);

  cert.sign(keys.privateKey, forge.md.sha256.create());
  return {
    certPem: forge.pki.certificateToPem(cert),
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
  };
}
