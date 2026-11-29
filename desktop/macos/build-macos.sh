#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BUILD_DIR="${SCRIPT_DIR}/build"
APP_BUNDLE="${BUILD_DIR}/Google AI Hub.app"
ZIP_OUT="${BUILD_DIR}/google-ai-hub-macos-preview.zip"
MIN_VERSION="$(/usr/libexec/PlistBuddy -c 'Print LSMinimumSystemVersion' "${SCRIPT_DIR}/Info.plist")"

mkdir -p /tmp/swift-module-cache
rm -rf "${APP_BUNDLE}" "${ZIP_OUT}"
mkdir -p "${APP_BUNDLE}/Contents/MacOS" "${APP_BUNDLE}/Contents/Helpers" "${APP_BUNDLE}/Contents/Resources"
TARGET_DIR="$(mktemp -d "${BUILD_DIR}/.targets.XXXXXX")"
trap 'rm -r "${TARGET_DIR}"' EXIT
cp "${ROOT_DIR}/public/icons/icon-128.png" "${APP_BUNDLE}/Contents/Resources/BrandIcon.png"

echo "==> 1. Building native Swift Native Messaging Host..."
MACOS_MIN_VERSION="${MIN_VERSION}" bash "${ROOT_DIR}/bridge/macos/build-host.sh"
cp "${ROOT_DIR}/bridge/macos/build/google-ai-hub-host" "${APP_BUNDLE}/Contents/Helpers/google-ai-hub-host"
chmod 755 "${APP_BUNDLE}/Contents/Helpers/google-ai-hub-host"

echo "==> 2. Compiling universal SwiftUI App (macOS ${MIN_VERSION}+)..."
for arch in arm64 x86_64; do
  swiftc -O -target "${arch}-apple-macos${MIN_VERSION}" \
    -module-cache-path /tmp/swift-module-cache \
    -parse-as-library \
    -framework SwiftUI \
    -framework AppKit \
    "${SCRIPT_DIR}/Sources/SnapshotStore.swift" \
    "${SCRIPT_DIR}/Sources/UpdateStore.swift" \
    "${SCRIPT_DIR}/Sources/MacUpdateInstaller.swift" \
    "${SCRIPT_DIR}/Sources/GoogleAIHubMenuBarApp.swift" \
    -o "${TARGET_DIR}/app-${arch}"
done
xcrun lipo -create "${TARGET_DIR}/app-arm64" "${TARGET_DIR}/app-x86_64" \
  -output "${APP_BUNDLE}/Contents/MacOS/GoogleAIHubMenuBar"
chmod 755 "${APP_BUNDLE}/Contents/MacOS/GoogleAIHubMenuBar"

cp "${SCRIPT_DIR}/Info.plist" "${APP_BUNDLE}/Contents/Info.plist"

echo "==> 2.5. Applying local ad-hoc code signature for Apple Silicon..."
codesign --force --sign - "${APP_BUNDLE}/Contents/Helpers/google-ai-hub-host"
codesign --force --deep --sign - "${APP_BUNDLE}"

echo "==> 3. Packaging developer preview ZIP..."
(cd "${BUILD_DIR}" && zip -r -X -q "google-ai-hub-macos-preview.zip" "Google AI Hub.app")
shasum -a 256 "${ZIP_OUT}" > "${BUILD_DIR}/SHA256SUMS.txt"

echo "✅ Built macOS Developer Preview (unsigned/unnotarized):"
echo "   App: ${APP_BUNDLE}"
echo "   ZIP: ${ZIP_OUT}"
