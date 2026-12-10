import childProcess from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const POWERSHELL_COMMON_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive"];

const WINDOWS_POWERSHELL_SECURITY_BOOTSTRAP = [
  // The first module import writes progress CLIXML to stderr; only the progress is silenced, and real errors must still reject the update.
  "$ProgressPreference='SilentlyContinue';",
  "$ErrorActionPreference='Stop';",
  "try{",
  "$forgeSecurityModule=[IO.Path]::Combine($PSHOME,'Modules','Microsoft.PowerShell.Security','Microsoft.PowerShell.Security.psd1');",
  "Import-Module -Name $forgeSecurityModule -Force -ErrorAction Stop;",
  "}catch{",
  "[Console]::Error.WriteLine(('Windows PowerShell Security module load failed: {0}' -f $_.Exception.Message));",
  "exit 26;",
  "};",
].join("");

function encodeUtf8Value(value) {
  return Buffer.from(value, "utf8").toString("base64");
}

export function createEncodedPowerShellArgs(script, values = []) {
  // Windows PowerShell 5.1 splices the argv after an ordinary `-Command` back into the command text,
  // and does not inject them into `$args`. Dynamic values are encoded separately first, then put into `-EncodedCommand`, which also avoids
  // spaces, quotes or semicolons in Program Files being parsed a second time by PowerShell as script content.
  const valueBindings = values
    .map(
      (value, index) =>
        `$sparkArg${index}=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodeUtf8Value(value)}'));`,
    )
    .join("");
  const encodedCommand = Buffer.from(`${valueBindings}${script}`, "utf16le").toString("base64");
  return [...POWERSHELL_COMMON_ARGS, "-EncodedCommand", encodedCommand];
}

export function escapePowerShellLiteral(value) {
  // PowerShell also treats typographic single quotes as delimiters, and they must be doubled like ASCII single quotes, to keep a path from becoming code.
  if (/[\0\r\n]/u.test(value)) {
    throw new Error("PowerShell path literal cannot contain NUL or newline characters");
  }
  return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`;
}

export function createWindowsPowerShellSecurityArgs(script, values = []) {
  // A Node launched from pwsh inherits the PSModulePath of PowerShell 7, and then when launching
  // Windows PowerShell 5.1 it may wrongly discover an incompatible Security module. Load the system module explicitly from the PSHOME of the current
  // powershell.exe, to avoid treating an external environment variable as the module trust root.
  return createEncodedPowerShellArgs(`${WINDOWS_POWERSHELL_SECURITY_BOOTSTRAP}${script}`, values);
}

export async function readWindowsAuthenticodeSignature(filePath) {
  const pathLiteral = escapePowerShellLiteral(filePath);
  const outputDir = await mkdtemp(join(tmpdir(), "spark-signature-"));
  try {
    const outputPath = join(outputDir, "signature.json");
    // Constrained language mode forbids .NET calls for path decoding and Console encoding; the dedicated query uses only cmdlets,
    // and writes the result to a separate UTF-8 file, which preserves non-ASCII signer names without changing other PowerShell consumers.
    const script = [
      `$sparkArg0=${pathLiteral};`,
      `$sparkSignatureOutput=${escapePowerShellLiteral(outputPath)};`,
      "$ProgressPreference='SilentlyContinue';",
      "$ErrorActionPreference='Stop';",
      "try{",
      "$securityModule=Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1';",
      "Import-Module -Name $securityModule -Force -ErrorAction Stop;",
      "$signature=Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $sparkArg0;",
      "@{status=[int]$signature.Status;subject=$signature.SignerCertificate.Subject}|ConvertTo-Json -Compress|Out-File -LiteralPath $sparkSignatureOutput -Encoding utf8 -NoNewline;",
      "}catch{Write-Error ('Windows Authenticode query failed: ' + $_.Exception.Message) -ErrorAction Continue;exit 27};",
    ].join("");

    await new Promise((resolve, reject) => {
      childProcess.execFile(
        "powershell.exe",
        createEncodedPowerShellArgs(script),
        { encoding: "utf8", timeout: 30_000, windowsHide: true },
        (error, _stdout, stderr) => {
          if (error) reject(error);
          else if (stderr) reject(new Error(stderr));
          else resolve();
        },
      );
    });
    const output = await readFile(outputPath, "utf8");
    return JSON.parse(output.replace(/^\uFEFF/u, "").trim());
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

export async function verifyWindowsAuthenticodeSignature(filePath) {
  const signature = await readWindowsAuthenticodeSignature(filePath);
  // The official HTTPS manifest and file hash decide release authorization; here only the validity of the Windows signature is checked.
  // Do not pin the certificate DN, so clients that stay un-upgraded for a long time after a certificate change need not depend on a transitional version.
  if (
    signature.status !== 0 ||
    typeof signature.subject !== "string" ||
    !signature.subject.trim()
  ) {
    return "Windows update requires a valid Authenticode signature";
  }
  return null;
}
