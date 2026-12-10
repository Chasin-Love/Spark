#!/usr/bin/env bash
# Prefer the preinstalled entry; when it exists but fails to run, keep it and let the user decide whether to switch.
PY="$(command -v spark-python || command -v forge-python || command -v python3)" || PY=""
# Without an interpreter, the Python bootstrap script cannot run; offer the desktop choice first, avoiding auto package install or downloads.
if [ -z "$PY" ] && [ -n "${SPARK_PREINSTALLED_TOOLS_AVAILABLE:-}" ]; then
    echo "The preinstalled version is not ready or is disabled; check Help → Preinstalled tools."
    echo "Choose to wait, enable Python, or install system Python using the manual steps in env_setup/setup.md."
    return 1 2>/dev/null || exit 1
fi
# Lightweight environment check for DOCX skill.
# Exit 0 = all OK, exit 1 = missing dependencies.
# Also resolves and exports DOCX_SKILL_DIR and FONT_DIR.
# Usage: source env_check.sh  (preferred, exports vars to caller)
#    or: bash env_check.sh [--quiet]
QUIET=false; [ "${1:-}" = "--quiet" ] && QUIET=true
FAIL=0
check() { local desc="$1"; shift; if ! "$@" &>/dev/null; then $QUIET || echo "MISSING: $desc"; FAIL=1; fi; }
# The unified entry reports managed failures and system fallback; when no program is available, give install guidance and let the user decide whether to wait or install.
required_on_demand() {
    local result
    if result=$("$PY" "$1" check 2>&1); then
        $QUIET || echo "on-demand OK: LibreOffice — $result"
    else
        $QUIET || echo "$result"
    fi
}

# ── Resolve DOCX_SKILL_DIR & FONT_DIR ──
_ENV_CHECK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
DOCX_SKILL_DIR="$(cd "$_ENV_CHECK_DIR/.." && pwd)"
export DOCX_SKILL_DIR

if [ "$(uname -s)" = "Darwin" ]; then
    FONT_DIR="${HOME}/Library/Fonts"
else
    FONT_DIR="/usr/share/fonts"
fi
export FONT_DIR

check "node"        command -v node
check "python3"     command -v "$PY"
check "defusedxml"  "$PY" -c "import defusedxml"

# Font check
if command -v fc-list &>/dev/null; then
    fc-list :lang=zh 2>/dev/null | grep -qi "noto\|simhei\|wenquanyi" || { $QUIET || echo "MISSING: CJK fonts"; FAIL=1; }
fi

# ── ON-DEMAND but NOT substitutable: .doc→.docx / DOCX→PDF / visual check (LibreOffice/soffice) ──
required_on_demand "${DOCX_SKILL_DIR}/../../scripts/spark_libreoffice.py"

$QUIET || echo "DOCX_SKILL_DIR=$DOCX_SKILL_DIR"
$QUIET || echo "FONT_DIR=$FONT_DIR"
return $FAIL 2>/dev/null || exit $FAIL
