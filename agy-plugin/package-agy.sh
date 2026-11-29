#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BUILD_DIR="${SCRIPT_DIR}/build"
ZIP_OUT="${BUILD_DIR}/google-ai-hub-agy-plugin.zip"

rm -rf "${BUILD_DIR}"
mkdir -p "${BUILD_DIR}"

(cd "${SCRIPT_DIR}" && zip -r -X -q "${ZIP_OUT}" plugin.json mcp_config.json server.mjs update-check.mjs ui/app.html assets/logo.svg README.md)
shasum -a 256 "${ZIP_OUT}" > "${BUILD_DIR}/SHA256SUMS.txt"
echo "✅ Packaged AGY MCP App plugin: ${ZIP_OUT}"
