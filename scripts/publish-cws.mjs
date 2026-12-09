import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const DEFAULT_EXTENSION_ID = 'pcikojpobkohmeahagbdimhofmcddbbg';
const VALID_MODES = new Set(['publish', 'draft', 'trustedTesters']);

function parseArgs(argv) {
  const opts = {
    zip: 'release/google-ai-hub-chrome.zip',
    mode: process.env.CWS_PUBLISH_MODE || 'publish',
    dryRun: false,
    allowMissingSecrets: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--zip' && argv[i + 1]) {
      opts.zip = argv[++i];
    } else if (arg === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (arg === '--dry-run' || arg === '-n') {
      opts.dryRun = true;
    } else if (arg === '--allow-missing-secrets') {
      opts.allowMissingSecrets = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        '用法：node scripts/publish-cws.mjs [--zip release/google-ai-hub-chrome.zip] [--mode publish|draft|trustedTesters] [--dry-run] [--allow-missing-secrets]'
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

function writeSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
  } catch {
    // 忽略摘要写入失败
  }
}

async function fetchAccessToken({ clientId, clientSecret, refreshToken }) {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`获取 Google OAuth2 Access Token 失败（HTTP ${resp.status}）`);
  }
  if (!resp.ok || !data.access_token) {
    const detail = data.error_description || data.error || `HTTP ${resp.status}`;
    throw new Error(`获取 Google OAuth2 Access Token 失败：${detail}`);
  }
  return data.access_token;
}

async function uploadZip({ extensionId, accessToken, zipBuffer }) {
  const resp = await fetch(
    `https://www.googleapis.com/upload/chromewebstore/v1.1/items/${extensionId}`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'x-goog-api-version': '2',
        'Content-Type': 'application/zip',
      },
      body: zipBuffer,
    }
  );
  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`上传扩展包到 Chrome 应用商店失败（HTTP ${resp.status}）：${text.slice(0, 300)}`);
  }
  if (!resp.ok || data.uploadState === 'FAILURE') {
    const errors = Array.isArray(data.itemError)
      ? data.itemError.map((e) => `${e.error_code || 'ERROR'}: ${e.error_detail || ''}`).join('; ')
      : data.error?.message || text.slice(0, 300);
    throw new Error(`上传扩展包到 Chrome 应用商店失败（uploadState=${data.uploadState || resp.status}）：${errors}`);
  }
  return data;
}

async function publishItem({ extensionId, accessToken, publishTarget }) {
  const resp = await fetch(
    `https://www.googleapis.com/chromewebstore/v1.1/items/${extensionId}/publish?publishTarget=${encodeURIComponent(publishTarget)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'x-goog-api-version': '2',
        'Content-Length': '0',
      },
    }
  );
  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`提交 Chrome 应用商店发布失败（HTTP ${resp.status}）：${text.slice(0, 300)}`);
  }
  const statuses = Array.isArray(data.status) ? data.status : [];
  const accepted = statuses.some((s) => s === 'OK' || s === 'ITEM_PENDING_REVIEW');
  if (!resp.ok || !accepted) {
    const details = Array.isArray(data.statusDetail) ? data.statusDetail.join('; ') : text.slice(0, 300);
    throw new Error(`提交 Chrome 应用商店发布失败（status=${statuses.join(',') || resp.status}）：${details}`);
  }
  return data;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!VALID_MODES.has(opts.mode)) {
    throw new Error(`不支持的发布模式：${opts.mode}（可选：publish / draft / trustedTesters）`);
  }

  const extensionId = (process.env.CHROME_EXTENSION_ID || DEFAULT_EXTENSION_ID).trim();
  if (!/^[a-p]{32}$/.test(extensionId)) {
    throw new Error(`无效的 CHROME_EXTENSION_ID：${extensionId}（应为 32 位小写 a-p 字母）`);
  }

  const zipPath = resolve(process.cwd(), opts.zip);
  if (!existsSync(zipPath)) {
    throw new Error(`找不到扩展压缩包：${zipPath}`);
  }
  const stat = statSync(zipPath);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`扩展压缩包为空或不是有效文件：${zipPath}`);
  }

  const clientId = (process.env.CHROME_CLIENT_ID || '').trim();
  const clientSecret = (process.env.CHROME_CLIENT_SECRET || '').trim();
  const refreshToken = (process.env.CHROME_REFRESH_TOKEN || '').trim();
  const missingSecrets = [
    !clientId && 'CHROME_CLIENT_ID',
    !clientSecret && 'CHROME_CLIENT_SECRET',
    !refreshToken && 'CHROME_REFRESH_TOKEN',
  ].filter(Boolean);

  if (opts.dryRun) {
    console.log('[DRY RUN] Chrome Web Store 自动发布预检通过：');
    console.log(`  - Extension ID: ${extensionId}`);
    console.log(`  - ZIP 路径: ${zipPath} (${stat.size} bytes)`);
    console.log(`  - 发布模式: ${opts.mode}`);
    console.log(`  - 商店地址: https://chromewebstore.google.com/detail/${extensionId}`);
    console.log(
      `  - OAuth Secrets: ${missingSecrets.length === 0 ? '已就绪' : `缺少 ${missingSecrets.join(', ')}`}`
    );
    return;
  }

  if (missingSecrets.length > 0) {
    const msg = `未配置 Chrome 应用商店发布凭据（缺少：${missingSecrets.join(', ')}）。请参考 CHROMEWEBSTORE.md 在仓库 Settings → Secrets and variables → Actions 中配置。`;
    if (opts.allowMissingSecrets) {
      console.log(`::notice::${msg} 已跳过本次商店自动发布，不影响 GitHub Release。`);
      writeSummary(
        `### Chrome 应用商店自动发布：已跳过\n\n未检测到以下 Repository Secrets：\`${missingSecrets.join('`, `')}\`。\n\n配置完成后，可直接在 GitHub Actions 手动运行 **Publish to Chrome Web Store** 或推送新的 \`v*.*.*\` 标签自动发布。`
      );
      return;
    }
    throw new Error(msg);
  }

  console.log(`==> 正在获取 Chrome Web Store OAuth2 访问令牌（Extension ID: ${extensionId}）...`);
  const accessToken = await fetchAccessToken({ clientId, clientSecret, refreshToken });

  console.log(`==> 正在上传扩展包 ${opts.zip} (${stat.size} bytes)...`);
  const zipBuffer = readFileSync(zipPath);
  const uploadResult = await uploadZip({ extensionId, accessToken, zipBuffer });
  console.log(`✅ 上传成功（uploadState=${uploadResult.uploadState}, crxVersion=${uploadResult.crxVersion || 'unknown'}）`);

  const storeUrl = `https://chromewebstore.google.com/detail/${extensionId}`;

  if (opts.mode === 'draft') {
    console.log(`📦 当前为 draft 模式，已仅上传草稿，未提交发布。请前往开发者后台审核发布：https://chrome.google.com/webstore/devconsole`);
    writeSummary(
      `### Chrome 应用商店自动上传：草稿已更新\n\n- **Extension ID**: \`${extensionId}\`\n- **版本**: \`${uploadResult.crxVersion || 'unknown'}\`\n- **模式**: \`draft\`（仅上传草稿，未提交发布）\n- **商店页面**: ${storeUrl}`
    );
    return;
  }

  const publishTarget = opts.mode === 'trustedTesters' ? 'trustedTesters' : 'default';
  console.log(`==> 正在提交 Chrome 应用商店发布（publishTarget=${publishTarget}）...`);
  const publishResult = await publishItem({ extensionId, accessToken, publishTarget });
  console.log(`🚀 已提交发布（status=${(publishResult.status || []).join(', ')}）`);
  console.log(`   商店地址：${storeUrl}`);

  writeSummary(
    `### Chrome 应用商店自动发布：已提交\n\n- **Extension ID**: \`${extensionId}\`\n- **版本**: \`${uploadResult.crxVersion || 'unknown'}\`\n- **发布目标**: \`${publishTarget}\`\n- **返回状态**: \`${(publishResult.status || []).join(', ')}\`\n- **商店页面**: ${storeUrl}`
  );
}

main().catch((err) => {
  console.error(`❌ ${err.message}`);
  process.exit(1);
});
