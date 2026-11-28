#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${SCRIPT_DIR}/build"
OUT_BIN="${OUT_DIR}/google-ai-hub-host"

mkdir -p "${OUT_DIR}" /tmp/swift-module-cache
echo "==> Compiling native macOS Native Messaging Host (Swift, zero Node dependency)..."
swiftc -O -module-cache-path /tmp/swift-module-cache "${SCRIPT_DIR}/main.swift" -o "${OUT_BIN}"
chmod 755 "${OUT_BIN}"
echo "✅ Built: ${OUT_BIN}"
