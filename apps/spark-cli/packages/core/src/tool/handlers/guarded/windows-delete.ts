import type { RuleMatch } from "./git.js";
import type { CommandWord } from "./word.js";

/** CMD built-in delete: slash switches are interpreted only in the CMD branch; standalone help is not a delete invocation. */
export function matchCmdDelete(name: string, args: CommandWord[]): RuleMatch {
  if (args.length === 1 && args[0]!.value === "/?" && !args[0]!.dynamic) return false;
  const tree = name === "rd" || name === "rmdir";
  let recursive = false;
  let target = false;
  let unsupported = false;
  for (const word of args) {
    const value = word.value.toUpperCase();
    if (!value.startsWith("/") || word.dynamic) {
      target = true;
      continue;
    }
    for (const option of value.slice(1).split("/")) {
      if (option === "S") recursive = true;
      else if (
        !["Q", "?", ...(!tree ? ["P", "F"] : [])].includes(option) &&
        !(!tree && /^A(?::?[-RASHIO]*)$/.test(option))
      )
        unsupported = true;
    }
  }
  if (target && (!tree || recursive)) return tree ? "cmd-remove-tree" : "cmd-delete-files";
  return unsupported ? undefined : false;
}

const ROBOCOPY_FLAGS = new Set(
  "/MIR /PURGE /L /S /E /Z /B /ZB /J /EFSRAW /SEC /COPYALL /NOCOPY /SECFIX /TIMFIX /CREATE /FAT /256 /PF /SJ /SL /NODCOPY /NOOFFLOAD /COMPRESS /A /M /XC /XN /XO /XX /XL /IM /IS /IT /XJ /FFT /DST /XJD /XJF /TBD /LFSM /X /V /TS /FP /BYTES /NS /NC /NFL /NDL /NP /ETA /TEE /NJH /NJS /UNICODE /NP /?".split(
    " ",
  ),
);
const ROBOCOPY_VALUES = new Set(
  "/LEV /COPY /DCOPY /A+ /A- /MON /MOT /RH /IPG /MT /IOMAXSIZE /IORATE /THRESHOLD /IA /XA /MAX /MIN /MAXAGE /MINAGE /MAXLAD /MINLAD /R /W /LFSM /LOG /LOG+ /UNILOG /UNILOG+".split(
    " ",
  ),
);

/** Robocopy value options bind with a colon; XF/XD lists end at the next slash switch. */
export function matchRobocopyDelete(args: CommandWord[], dialect: "cmd" | "git-bash"): RuleMatch {
  if (args.length < 2) return false;
  let deletion = false;
  let listOnly = false;
  let paths = 0;
  let exclusions = false;
  for (const word of args) {
    const value = word.value.toUpperCase();
    if (word.dynamic) return deletion ? "robocopy-delete" : undefined;
    // Git Bash converts /c/... into a Windows drive-letter path; that is argv syntax, not an unknown slash switch.
    // The slash after the drive letter is required, keeping real switches like /L from reading as paths; unknown switches' arity policy is unchanged.
    const drivePath = dialect === "git-bash" && /^\/[a-z]\//i.test(word.value);
    if (!value.startsWith("/") || drivePath) {
      if (!exclusions) paths++;
      continue;
    }
    exclusions = value === "/XF" || value === "/XD";
    if (value === "/MIR" || value === "/PURGE") deletion = true;
    else if (value === "/L") listOnly = true;
    else if (value === "/XF" || value === "/XD" || ROBOCOPY_FLAGS.has(value)) continue;
    else if (value.includes(":") && ROBOCOPY_VALUES.has(value.split(":", 1)[0]!)) continue;
    // No exemption is minted after JOB or unknown arity, and no previously well-located delete is revoked.
    else return deletion ? "robocopy-delete" : undefined;
  }
  return paths >= 2 && deletion && !listOnly && "robocopy-delete";
}
