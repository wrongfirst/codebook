#!/usr/bin/env bash
# verify-host.sh: Validate presence and usability of essential sandboxing binaries and compilers.

set -o pipefail

FORMAT="text"
STRICT=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Verify host system prerequisites for the runner daemon.

Options:
  --json        Output results in JSON format
  --strict      Fail (exit non-zero) if ANY toolchain is missing, not just core binaries
  -h, --help    Show this help message
EOF
  exit 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --json)
      FORMAT="json"
      shift
      ;;
    --strict)
      STRICT=1
      shift
      ;;
    -h|--help)
      usage
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      ;;
  esac
done

BWRAP_BIN="${BWRAP_PATH:-}"
PRLIMIT_BIN="${PRLIMIT_PATH:-}"

# Escape JSON string utility
json_escape() {
  local str="$1"
  str="${str//\\/\\\\}"
  str="${str//\"/\\\"}"
  str="${str//$'\n'/\\n}"
  str="${str//$'\r'/\\r}"
  str="${str//$'\t'/\\t}"
  printf '%s' "$str"
}

check_cmd() {
  local cmd_name="$1"
  local cmd_override="$2"
  local version_flag="$3"

  local bin_path=""
  if [[ -n "$cmd_override" ]]; then
    if command -v "$cmd_override" >/dev/null 2>&1; then
      bin_path="$(command -v "$cmd_override")"
    else
      echo "missing"
      return 1
    fi
  elif command -v "$cmd_name" >/dev/null 2>&1; then
    bin_path="$(command -v "$cmd_name")"
  fi

  if [[ -z "$bin_path" ]]; then
    echo "missing"
    return 1
  fi

  local version_str=""
  version_str="$("$bin_path" $version_flag 2>&1 | head -n 1)" || {
    echo "error:${bin_path}:execution failed"
    return 2
  }

  echo "ok:${bin_path}:${version_str}"
  return 0
}

format_check() {
  local name="$1"
  local override="$2"
  local vflag="$3"

  local res
  res="$(check_cmd "$name" "$override" "$vflag")" || true

  local status="ok"
  local path=""
  local ver=""

  if [[ "$res" == "missing" ]]; then
    status="missing"
  elif [[ "$res" == error:* ]]; then
    status="error"
    path="${res#error:}"
    path="${path%%:*}"
    ver="${res#error:*:}"
  else
    path="${res#ok:}"
    path="${path%%:*}"
    ver="${res#ok:*:}"
  fi

  echo "${name}|${status}|${path}|${ver}"
}

RESULTS=()
RESULTS+=("$(format_check "bwrap" "$BWRAP_BIN" "--version")")
RESULTS+=("$(format_check "prlimit" "$PRLIMIT_BIN" "--version")")
RESULTS+=("$(format_check "python3" "" "--version")")
RESULTS+=("$(format_check "gcc" "" "--version")")
RESULTS+=("$(format_check "g++" "" "--version")")
RESULTS+=("$(format_check "go" "" "version")")
RESULTS+=("$(format_check "ocamlc" "" "-version")")
RESULTS+=("$(format_check "node" "" "--version")")

CORE_MISSING=0
for item in "${RESULTS[@]:0:2}"; do
  IFS="|" read -r name status path ver <<< "$item"
  if [[ "$status" != "ok" ]]; then
    CORE_MISSING=1
  fi
done

TOOLCHAINS_MISSING=0
for item in "${RESULTS[@]:2}"; do
  IFS="|" read -r name status path ver <<< "$item"
  if [[ "$status" != "ok" ]]; then
    TOOLCHAINS_MISSING=1
  fi
done

OVERALL_STATUS="pass"
if [[ "$CORE_MISSING" -ne 0 ]]; then
  OVERALL_STATUS="fail"
elif [[ "$STRICT" -eq 1 && "$TOOLCHAINS_MISSING" -ne 0 ]]; then
  OVERALL_STATUS="fail"
fi

if [[ "$FORMAT" == "json" ]]; then
  # Build JSON output
  printf '{\n'
  printf '  "status": "%s",\n' "$OVERALL_STATUS"
  printf '  "core": {\n'
  
  first=1
  for item in "${RESULTS[@]:0:2}"; do
    IFS="|" read -r name status path ver <<< "$item"
    avail="false"
    [[ "$status" == "ok" ]] && avail="true"
    [[ "$first" -eq 0 ]] && printf ',\n'
    first=0
    printf '    "%s": {\n' "$name"
    printf '      "available": %s,\n' "$avail"
    printf '      "path": "%s",\n' "$(json_escape "$path")"
    printf '      "version": "%s"\n' "$(json_escape "$ver")"
    printf '    }'
  done
  printf '\n  },\n'

  printf '  "toolchains": {\n'
  first=1
  for item in "${RESULTS[@]:2}"; do
    IFS="|" read -r name status path ver <<< "$item"
    avail="false"
    [[ "$status" == "ok" ]] && avail="true"
    [[ "$first" -eq 0 ]] && printf ',\n'
    first=0
    printf '    "%s": {\n' "$name"
    printf '      "available": %s,\n' "$avail"
    printf '      "path": "%s",\n' "$(json_escape "$path")"
    printf '      "version": "%s"\n' "$(json_escape "$ver")"
    printf '    }'
  done
  printf '\n  }\n'
  printf '}\n'
else
  echo "=== Host Environment Verification ==="
  echo "--- Core Sandboxing Binaries ---"
  for item in "${RESULTS[@]:0:2}"; do
    IFS="|" read -r name status path ver <<< "$item"
    if [[ "$status" == "ok" ]]; then
      echo "  [PASS] $name: $path ($ver)"
    elif [[ "$status" == "missing" ]]; then
      echo "  [FAIL] $name: NOT FOUND in PATH"
    else
      echo "  [FAIL] $name: Error executing $path ($ver)"
    fi
  done

  echo "--- Language Toolchains ---"
  for item in "${RESULTS[@]:2}"; do
    IFS="|" read -r name status path ver <<< "$item"
    if [[ "$status" == "ok" ]]; then
      echo "  [PASS] $name: $path ($ver)"
    elif [[ "$status" == "missing" ]]; then
      echo "  [WARN] $name: NOT FOUND in PATH"
    else
      echo "  [WARN] $name: Error executing $path ($ver)"
    fi
  done

  echo "======================================"
  if [[ "$OVERALL_STATUS" == "pass" ]]; then
    echo "Result: READY (all core prerequisites satisfied)"
  else
    echo "Result: FAILED (missing required sandboxing dependencies)"
  fi
fi

if [[ "$OVERALL_STATUS" != "pass" ]]; then
  exit 1
fi

exit 0
