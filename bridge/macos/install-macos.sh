#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
HOST_NAME="com.kirktools.google_ai_hub"
APP_SUPPORT_DIR="${HOME}/Library/Application Support/GoogleAIHub"
BIN_DIR="${APP_SUPPORT_DIR}/bin"
HOST_BIN="${BIN_DIR}/google-ai-hub-host"
CHROME_NMH_DIR="${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts"
MANIFEST_PATH="${CHROME_NMH_DIR}/${HOST_NAME}.json"

# 1. 确保原生二进制存在（优先使用同目录已编译产物，否则现场编译）
PREBUILT_BIN="${SCRIPT_DIR}/build/google-ai-hub-host"
if [[ ! -x "${PREBUILT_BIN}" ]]; then
  bash "${SCRIPT_DIR}/build-host.sh"
fi

mkdir -p "${BIN_DIR}" "${CHROME_NMH_DIR}"
chmod 700 "${APP_SUPPORT_DIR}"
cp "${PREBUILT_BIN}" "${HOST_BIN}"
chmod 755 "${HOST_BIN}"

# 2. 获取并确认 Chrome 扩展 ID（32 位小写 a-p 字符，默认使用 Chrome 应用商店正式版）
OFFICIAL_EXT_ID="pcikojpobkohmeahagbdimhofmcddbbg"
EXT_ID="${1:-}"
if [[ -z "${EXT_ID}" ]]; then
  echo ""
  echo "直接回车将默认绑定 Chrome 应用商店正式版（${OFFICIAL_EXT_ID}）；"
  echo "若使用本地解压/开发版，请在 Chrome 扩展「设置 → 桌面共享」复制扩展 ID 并粘贴到下方："
  read -r -p "Chrome 扩展 ID [${OFFICIAL_EXT_ID}]: " EXT_ID
  EXT_ID="${EXT_ID:-${OFFICIAL_EXT_ID}}"
fi

EXT_ID="$(echo "${EXT_ID}" | tr -d '[:space:]')"
if [[ ! "${EXT_ID}" =~ ^[a-p]{32}$ ]]; then
  echo "❌ 无效的 Chrome 扩展 ID：${EXT_ID}"
  echo "   扩展 ID 应为 32 位小写字母（a-p），例如：${OFFICIAL_EXT_ID}"
  exit 1
fi

echo ""
echo "即将注册 Chrome Native Messaging 宿主："
echo "  宿主名称: ${HOST_NAME}"
echo "  宿主路径: ${HOST_BIN}"
echo "  允许来源: chrome-extension://${EXT_ID}/"
echo "  清单路径: ${MANIFEST_PATH}"
read -r -p "确认写入以上配置？(y/N): " CONFIRM
if [[ "${CONFIRM}" != "y" && "${CONFIRM}" != "Y" ]]; then
  echo "已取消安装。"
  exit 0
fi

cat > "${MANIFEST_PATH}" <<EOF
{
  "name": "${HOST_NAME}",
  "description": "Google AI Hub local read-only desktop snapshot bridge",
  "path": "${HOST_BIN}",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://${EXT_ID}/"
  ]
}
EOF

chmod 600 "${MANIFEST_PATH}"
rm -f "${BIN_DIR}/.chrome-binding-optout"

echo ""
echo "✅ 注册完成！现在可以回到 Chrome 扩展的「设置 -> 桌面共享」开启开关并点击「检测连接」。"
