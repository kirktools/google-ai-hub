#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${SCRIPT_DIR}/build"
OUT_BIN="${OUT_DIR}/google-ai-hub-host"
MIN_VERSION="${MACOS_MIN_VERSION:-13.0}"

mkdir -p "${OUT_DIR}" /tmp/swift-module-cache
TARGET_DIR="$(mktemp -d "${OUT_DIR}/.targets.XXXXXX")"
trap 'rm -r "${TARGET_DIR}"' EXIT
echo "==> Compiling native macOS Native Messaging Host (Swift, zero Node dependency)..."
for arch in arm64 x86_64; do
  swiftc -O -target "${arch}-apple-macos${MIN_VERSION}" -module-cache-path /tmp/swift-module-cache \
    -framework AppKit \
    "${SCRIPT_DIR}/ChromeBridgeRegistration.swift" \
    "${SCRIPT_DIR}/NativeMessaging.swift" \
    "${SCRIPT_DIR}/ChromeBridgeSetup.swift" \
    "${SCRIPT_DIR}/main.swift" -o "${TARGET_DIR}/host-${arch}"
done
xcrun lipo -create "${TARGET_DIR}/host-arm64" "${TARGET_DIR}/host-x86_64" -output "${OUT_BIN}"
chmod 755 "${OUT_BIN}"
echo "✅ Built: ${OUT_BIN}"
