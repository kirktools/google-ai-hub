import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_EXTENSION_ID = 'pcikojpobkohmeahagbdimhofmcddbbg';
// Chrome Web Store API v2 支持的模式：
// - publish: 上传并提交审核，审核通过后立即发布（publishType = DEFAULT_PUBLISH）
// - staged:  上传并提交审核，审核通过后暂存，由开发者手动发布（publishType = STAGED_PUBLISH）
// - draft:   仅上传新包为草稿，不提交审核
const VALID_MODES = new Set(['publish', 'staged', 'draft']);
const IN_PROGRESS_STATES = new Set(['IN_PROGRESS', 'UPLOAD_IN_PROGRESS']);
const POLL_INTERVAL_MS = 3000;
const POLL_MAX_ATTEMPTS = 20;

function parseArgs(argv, env = process.env) {
  const opts = {
    zip: 'release/google-ai-hub-chrome.zip',
    mode: env.CWS_PUBLISH_MODE || 'publish',
    expectedVersion: (env.CWS_EXPECTED_VERSION || '').trim().replace(/^v/i, ''),
    expectedSha256: (env.CWS_EXPECTED_SHA256 || '').trim().toLowerCase(),
    dryRun: false,
    allowMissingSecrets: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--zip' && argv[i + 1]) {
      opts.zip = argv[++i];
    } else if (arg === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (arg === '--expected-version' && argv[i + 1]) {
      opts.expectedVersion = argv[++i].trim().replace(/^v/i, '');
    } else if (arg === '--expected-sha256' && argv[i + 1]) {
      opts.expectedSha256 = argv[++i].trim().toLowerCase();
    } else if (arg === '--dry-run' || arg === '-n') {
      opts.dryRun = true;
    } else if (arg === '--allow-missing-secrets') {
      opts.allowMissingSecrets = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        '用法：node scripts/publish-cws.mjs [--zip release/google-ai-hub-chrome.zip] [--mode publish|staged|draft] [--expected-version x.y.z] [--expected-sha256 <hex>] [--dry-run] [--allow-missing-secrets]'
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

function writeSummary(markdown, env = process.env) {
  const summaryPath = env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
  } catch {
    // 忽略摘要写入失败
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function readManifestVersionFromZip(zipPath) {
  let raw;
  try {
    raw = execFileSync('unzip', ['-p', zipPath, 'manifest.json'], {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    });
  } catch (err) {
    throw new Error(`无法从 ${zipPath} 读取 manifest.json：${err.message}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch {
    throw new Error(`ZIP 内的 manifest.json 不是合法 JSON：${zipPath}`);
  }
  if (!manifest?.version || typeof manifest.version !== 'string') {
    throw new Error(`ZIP 内的 manifest.json 缺少有效的 version 字段：${zipPath}`);
  }
  return manifest.version.trim();
}

async function fetchAccessToken({ clientId, clientSecret, refreshToken, fetchImpl = fetch }) {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const resp = await fetchImpl('https://oauth2.googleapis.com/token', {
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

function createCwsClient({ publisherId, extensionId, accessToken, fetchImpl = fetch }) {
  const itemPath = `publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(extensionId)}`;
  const authHeaders = { Authorization: `Bearer ${accessToken}` };

  async function uploadZip(zipBuffer) {
    const url = `https://chromewebstore.googleapis.com/upload/v2/${itemPath}:upload`;
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/zip',
      },
      body: zipBuffer,
    });
    const text = await resp.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`上传扩展包到 Chrome Web Store API v2 失败（HTTP ${resp.status}）：${text.slice(0, 300)}`);
    }
    if (!resp.ok || data.uploadState === 'FAILED') {
      const detail = data.error?.message || text.slice(0, 400);
      throw new Error(`上传扩展包失败（uploadState=${data.uploadState || resp.status}）：${detail}`);
    }
    return data;
  }

  async function fetchStatus() {
    const url = `https://chromewebstore.googleapis.com/v2/${itemPath}:fetchStatus`;
    const resp = await fetchImpl(url, {
      method: 'GET',
      headers: authHeaders,
    });
    const text = await resp.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`查询 Chrome Web Store API v2 状态失败（HTTP ${resp.status}）：${text.slice(0, 300)}`);
    }
    if (!resp.ok) {
      const detail = data.error?.message || text.slice(0, 400);
      throw new Error(`查询商店状态失败（HTTP ${resp.status}）：${detail}`);
    }
    return data;
  }

  async function waitForAsyncUpload(sleepImpl = sleep) {
    for (let attempt = 1; attempt <= POLL_MAX_ATTEMPTS; attempt++) {
      await sleepImpl(POLL_INTERVAL_MS);
      const status = await fetchStatus();
      const state = status.lastAsyncUploadState;
      console.log(`   轮询异步上传状态（${attempt}/${POLL_MAX_ATTEMPTS}）：lastAsyncUploadState=${state || 'UNKNOWN'}`);
      if (state === 'SUCCEEDED') {
        return status;
      }
      if (state === 'FAILED' || state === 'NOT_FOUND') {
        throw new Error(`异步上传处理失败（lastAsyncUploadState=${state}），请前往 Chrome Web Store 开发者后台查看详情。`);
      }
      if (!IN_PROGRESS_STATES.has(state)) {
        throw new Error(`收到未预期的异步上传状态：${state || 'UNKNOWN'}`);
      }
    }
    throw new Error(`等待异步上传完成超时（已轮询 ${POLL_MAX_ATTEMPTS} 次），请前往开发者后台确认状态后再发布。`);
  }

  async function publish(publishType) {
    const url = `https://chromewebstore.googleapis.com/v2/${itemPath}:publish`;
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ publishType }),
    });
    const text = await resp.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`提交 Chrome Web Store API v2 发布失败（HTTP ${resp.status}）：${text.slice(0, 300)}`);
    }
    if (!resp.ok) {
      const detail = data.error?.message || text.slice(0, 400);
      throw new Error(`提交商店发布失败（HTTP ${resp.status}）：${detail}`);
    }
    return data;
  }

  return { uploadZip, fetchStatus, waitForAsyncUpload, publish };
}

export async function runPublish(
  argv = process.argv.slice(2),
  { fetchImpl = fetch, sleepImpl = sleep, env = process.env, cwd = process.cwd() } = {}
) {
  const opts = parseArgs(argv, env);
  if (!VALID_MODES.has(opts.mode)) {
    throw new Error(`不支持的发布模式：${opts.mode}（可选：publish / staged / draft）`);
  }

  const extensionId = (env.CHROME_EXTENSION_ID || DEFAULT_EXTENSION_ID).trim();
  if (!/^[a-p]{32}$/.test(extensionId)) {
    throw new Error(`无效的 CHROME_EXTENSION_ID：${extensionId}（应为 32 位小写 a-p 字母）`);
  }

  const zipPath = resolve(cwd, opts.zip);
  if (!existsSync(zipPath)) {
    throw new Error(`找不到扩展压缩包：${zipPath}`);
  }
  const stat = statSync(zipPath);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`扩展压缩包为空或不是有效文件：${zipPath}`);
  }

  const zipBuffer = readFileSync(zipPath);
  const actualSha256 = createHash('sha256').update(zipBuffer).digest('hex');
  if (opts.expectedSha256 && actualSha256 !== opts.expectedSha256) {
    throw new Error(
      `扩展压缩包 SHA-256 校验失败：\n  期望：${opts.expectedSha256}\n  实际：${actualSha256}`
    );
  }

  const manifestVersion = readManifestVersionFromZip(zipPath);
  if (opts.expectedVersion && manifestVersion !== opts.expectedVersion) {
    throw new Error(
      `版本号不一致：标签期望版本为 ${opts.expectedVersion}，但 ZIP 内 manifest.json 的 version 为 ${manifestVersion}`
    );
  }

  const publisherId = (env.CHROME_PUBLISHER_ID || '').trim();
  const clientId = (env.CHROME_CLIENT_ID || '').trim();
  const clientSecret = (env.CHROME_CLIENT_SECRET || '').trim();
  const refreshToken = (env.CHROME_REFRESH_TOKEN || '').trim();
  const missingSecrets = [
    !publisherId && 'CHROME_PUBLISHER_ID',
    !clientId && 'CHROME_CLIENT_ID',
    !clientSecret && 'CHROME_CLIENT_SECRET',
    !refreshToken && 'CHROME_REFRESH_TOKEN',
  ].filter(Boolean);

  const publishType = opts.mode === 'staged' ? 'STAGED_PUBLISH' : 'DEFAULT_PUBLISH';

  if (opts.dryRun) {
    console.log('[DRY RUN] Chrome Web Store API v2 自动发布预检通过：');
    console.log(`  - API Version: v2 (chromewebstore.googleapis.com)`);
    console.log(`  - Publisher ID: ${publisherId ? `${publisherId.slice(0, 8)}…` : '(未配置 CHROME_PUBLISHER_ID)'}`);
    console.log(`  - Extension ID: ${extensionId}`);
    console.log(`  - ZIP 路径: ${zipPath} (${stat.size} bytes)`);
    console.log(`  - ZIP SHA-256: ${actualSha256}`);
    console.log(`  - Manifest 版本: ${manifestVersion}${opts.expectedVersion ? `（与期望版本 ${opts.expectedVersion} 一致）` : ''}`);
    console.log(`  - 发布模式: ${opts.mode}${opts.mode === 'draft' ? '（仅上传草稿）' : `（publishType=${publishType}）`}`);
    console.log(`  - 商店地址: https://chromewebstore.google.com/detail/${extensionId}`);
    console.log(
      `  - 凭据状态: ${missingSecrets.length === 0 ? '已就绪' : `缺少 ${missingSecrets.join(', ')}`}`
    );
    return { status: 'dry_run' };
  }

  if (missingSecrets.length > 0) {
    const msg = `未配置 Chrome 应用商店发布凭据（缺少：${missingSecrets.join(', ')}）。请参考 CHROMEWEBSTORE.md 在仓库 Settings → Environments → chrome-web-store 中配置。`;
    if (opts.allowMissingSecrets) {
      console.log(`::notice::${msg} 已跳过本次商店自动发布，不影响 GitHub Release。`);
      writeSummary(
        `### Chrome 应用商店自动发布：已跳过\n\n未检测到以下 Environment Secrets：\`${missingSecrets.join('`, `')}\`。\n\n配置完成后，可在 GitHub Actions 手动运行 **Publish to Chrome Web Store** 或推送新的 \`v*.*.*\` 标签自动发布。`,
        env
      );
      return { status: 'skipped' };
    }
    throw new Error(msg);
  }

  console.log(`==> 正在获取 Chrome Web Store OAuth2 访问令牌（Extension ID: ${extensionId}, v${manifestVersion}）...`);
  const accessToken = await fetchAccessToken({ clientId, clientSecret, refreshToken, fetchImpl });
  const cws = createCwsClient({ publisherId, extensionId, accessToken, fetchImpl });

  console.log(`==> 正在通过 API v2 上传扩展包 ${opts.zip} (${stat.size} bytes, sha256=${actualSha256.slice(0, 12)}…) ...`);
  const uploadResult = await cws.uploadZip(zipBuffer);
  console.log(
    `==> 上传响应：uploadState=${uploadResult.uploadState || 'MISSING'}, crxVersion=${uploadResult.crxVersion || manifestVersion}`
  );

  if (IN_PROGRESS_STATES.has(uploadResult.uploadState)) {
    console.log('==> 上传处于异步处理中，开始轮询 fetchStatus...');
    await cws.waitForAsyncUpload(sleepImpl);
  } else if (uploadResult.uploadState !== 'SUCCEEDED') {
    throw new Error(
      `上传未确认成功（uploadState=${uploadResult.uploadState || 'MISSING'}），已中止发布。`
    );
  }
  console.log('✅ 扩展包上传完成。');

  const storeUrl = `https://chromewebstore.google.com/detail/${extensionId}`;

  if (opts.mode === 'draft') {
    console.log('📦 当前为 draft 模式，已仅上传草稿，未提交审核发布。请前往开发者后台查看：https://chrome.google.com/webstore/devconsole');
    writeSummary(
      `### Chrome 应用商店自动上传（API v2）：草稿已更新\n\n- **Extension ID**: \`${extensionId}\`\n- **版本**: \`${manifestVersion}\`\n- **SHA-256**: \`${actualSha256}\`\n- **模式**: \`draft\`（仅上传草稿，未提交发布）\n- **商店页面**: ${storeUrl}`,
      env
    );
    return { status: 'draft' };
  }

  console.log(`==> 正在通过 API v2 提交发布（publishType=${publishType}）...`);
  const publishResult = await cws.publish(publishType);
  const warnings = publishResult.warningInfo?.warnings;
  if (Array.isArray(warnings) && warnings.length > 0) {
    for (const w of warnings) {
      console.log(`::warning::CWS publish warning [${w.reason || 'WARNING'}]: ${w.description || ''}`);
    }
  }
  console.log(`🚀 已提交发布（state=${publishResult.state || 'SUBMITTED'}）`);
  console.log(`   商店地址：${storeUrl}`);

  writeSummary(
    `### Chrome 应用商店自动发布（API v2）：已提交\n\n- **Extension ID**: \`${extensionId}\`\n- **版本**: \`${manifestVersion}\`\n- **SHA-256**: \`${actualSha256}\`\n- **发布类型**: \`${publishType}\`\n- **返回状态**: \`${publishResult.state || 'SUBMITTED'}\`\n- **商店页面**: ${storeUrl}`,
    env
  );
  return { status: 'published', publishState: publishResult.state || 'SUBMITTED' };
}

const currentFile = fileURLToPath(import.meta.url);
const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === currentFile &&
  basename(currentFile) === 'publish-cws.mjs';
if (isMain) {
  runPublish().catch((err) => {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  });
}
