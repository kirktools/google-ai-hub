#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BUILD_DIR="${SCRIPT_DIR}/build"
ZIP_OUT="${BUILD_DIR}/google-ai-hub-agy-plugin.zip"

rm -rf "${BUILD_DIR}"
mkdir -p "${BUILD_DIR}"

(cd "${SCRIPT_DIR}" && zip -r -X -q "${ZIP_OUT}" plugin.json mcp_config.json hooks.json server.mjs agy-usage.mjs update-check.mjs hooks/activity-hook.mjs hooks/sync-worker.mjs ui/app.html assets/logo.svg README.md)
if [[ "$(uname -s)" == "Darwin" ]]; then
  BRIDGE_DIR="${SCRIPT_DIR}/../bridge/macos"
  bash "${BRIDGE_DIR}/build-host.sh"
  STAGE="$(mktemp -d "${BUILD_DIR}/.bridge.XXXXXX")"
  trap 'rm -rf "${STAGE}"' EXIT
  mkdir "${STAGE}/bin"
  install -m 755 "${BRIDGE_DIR}/build/google-ai-hub-host" "${STAGE}/bin/google-ai-hub-host"
  codesign --force --sign - "${STAGE}/bin/google-ai-hub-host"
  (cd "${STAGE}" && zip -X -q "${ZIP_OUT}" bin/google-ai-hub-host)
fi
shasum -a 256 "${ZIP_OUT}" > "${BUILD_DIR}/SHA256SUMS.txt"
echo "✅ Packaged AGY MCP App plugin: ${ZIP_OUT}"
