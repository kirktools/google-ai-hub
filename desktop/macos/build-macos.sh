#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BUILD_DIR="${SCRIPT_DIR}/build"
APP_BUNDLE="${BUILD_DIR}/Google AI Hub.app"
ZIP_OUT="${BUILD_DIR}/google-ai-hub-macos.zip"
DMG_OUT="${BUILD_DIR}/google-ai-hub-macos.dmg"
MIN_VERSION="$(/usr/libexec/PlistBuddy -c 'Print LSMinimumSystemVersion' "${SCRIPT_DIR}/Info.plist")"

mkdir -p /tmp/swift-module-cache
rm -rf "${APP_BUNDLE}" "${ZIP_OUT}" "${DMG_OUT}"
mkdir -p "${APP_BUNDLE}/Contents/MacOS" "${APP_BUNDLE}/Contents/Helpers" "${APP_BUNDLE}/Contents/Resources"
TARGET_DIR="$(mktemp -d "${BUILD_DIR}/.targets.XXXXXX")"
trap 'rm -r "${TARGET_DIR}"' EXIT

ICONSET="${TARGET_DIR}/AppIcon.iconset"
mkdir -p "${ICONSET}"
swift -module-cache-path /tmp/swift-module-cache "${SCRIPT_DIR}/render-app-icon.swift" \
  "${ROOT_DIR}/public/icons/icon.svg" "${ICONSET}"
iconutil -c icns "${ICONSET}" -o "${APP_BUNDLE}/Contents/Resources/AppIcon.icns"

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
    -framework ServiceManagement \
    "${SCRIPT_DIR}/Sources/SnapshotStore.swift" \
    "${SCRIPT_DIR}/Sources/AgyLocalService.swift" \
    "${SCRIPT_DIR}/Sources/UpdateStore.swift" \
    "${SCRIPT_DIR}/Sources/MacUpdateInstaller.swift" \
    "${SCRIPT_DIR}/Sources/LaunchAtLoginStore.swift" \
    "${ROOT_DIR}/bridge/macos/ChromeBridgeRegistration.swift" \
    "${SCRIPT_DIR}/Sources/ChromeBridgeBinding.swift" \
    "${SCRIPT_DIR}/Sources/GoogleAIHubMenuBarApp.swift" \
    -o "${TARGET_DIR}/app-${arch}"
done
xcrun lipo -create "${TARGET_DIR}/app-arm64" "${TARGET_DIR}/app-x86_64" \
  -output "${APP_BUNDLE}/Contents/MacOS/GoogleAIHubMenuBar"
chmod 755 "${APP_BUNDLE}/Contents/MacOS/GoogleAIHubMenuBar"

cp "${SCRIPT_DIR}/Info.plist" "${APP_BUNDLE}/Contents/Info.plist"

echo "==> 2.5. Applying ad-hoc code signature..."
codesign --force --sign - "${APP_BUNDLE}/Contents/Helpers/google-ai-hub-host"
codesign --force --deep --sign - "${APP_BUNDLE}"

echo "==> 3. Packaging macOS DMG and update ZIP..."
DMG_SOURCE="${TARGET_DIR}/dmg"
mkdir -p "${DMG_SOURCE}"
ditto "${APP_BUNDLE}" "${DMG_SOURCE}/Google AI Hub.app"
ln -s /Applications "${DMG_SOURCE}/Applications"
hdiutil create -quiet -volname "Google AI Hub" -srcfolder "${DMG_SOURCE}" \
  -fs HFS+ -format UDZO "${DMG_OUT}"
(
  cd "${BUILD_DIR}"
  zip -r -X -q "${ZIP_OUT##*/}" "Google AI Hub.app"
  shasum -a 256 "${DMG_OUT##*/}" "${ZIP_OUT##*/}" > SHA256SUMS.txt
)

echo "✅ Built macOS app (ad-hoc signed):"
echo "   App: ${APP_BUNDLE}"
echo "   DMG: ${DMG_OUT}"
echo "   ZIP: ${ZIP_OUT}"
