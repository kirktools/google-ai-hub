import type { Locale } from './i18n';
import { computeExponentialBackoffMs, isNavigatorOffline } from './utils';

const VERSIONS_MANIFEST_URL =
  'https://kirktools.github.io/google-ai-hub/versions.json';
const RELEASES_API_URL =
  'https://api.github.com/repos/kirktools/google-ai-hub/releases/latest';
const CHROME_ZIP_FILENAME = 'google-ai-hub-chrome.zip';
const ALLOWED_DOWNLOAD_PREFIX =
  'https://github.com/kirktools/google-ai-hub/releases/';
export const LATEST_ZIP_URL =
  'https://github.com/kirktools/google-ai-hub/releases/latest/download/google-ai-hub-chrome.zip';
export const RELEASES_PAGE_URL =
  'https://github.com/kirktools/google-ai-hub/releases/latest';

export function buildAiUpdatePrompt(
  downloadUrl = LATEST_ZIP_URL,
  locale: Locale = 'zh'
): string {
  if (locale === 'en') {
    return `Please download the latest Google AI Hub extension from ${downloadUrl}, extract it to overwrite my existing google-ai-hub folder (keep the same folder path so local data is preserved), then help me open chrome://extensions/ and reload the extension (if browser security prevents clicking, guide me to click reload).`;
  }
  return `请帮我下载最新版 Google AI Hub 扩展 ${downloadUrl}，解压并覆盖我本地原有的 google-ai-hub 扩展目录（保持原目录路径不变以保留本地数据），然后帮我打开 Chrome 的 chrome://extensions/ 并刷新该扩展（若受浏览器安全限制无法自动点击，请指引我点一下刷新）。`;
}

const UPDATE_CACHE_KEY = 'google_ai_hub_update_check_v1';
const UPDATE_CHECK_TTL_MS = 12 * 60 * 60 * 1000; // 12 小时缓存，避免频繁请求
const UPDATE_FAILURE_BACKOFF_BASE_MS = 5 * 60 * 1000; // 失败/断网时首次退避 5 分钟，指数递增至 12 小时

interface VersionComponentEntry {
  version?: string;
  tag?: string;
  downloadUrl?: string;
  releaseUrl?: string;
  sha256?: string;
  minCompatibleSchemaVersion?: number;
}

interface VersionsManifest {
  manifestVersion?: number;
  chrome?: VersionComponentEntry;
}

interface StoredUpdateCache {
  latestVersion?: string;
  releaseUrl?: string;
  downloadUrl?: string;
  sha256?: string;
  checkedAt?: number;
  dismissedVersion?: string;
  consecutiveFailures?: number;
  nextRetryAt?: number;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  downloadUrl: string;
  sha256?: string;
  checkedAt: number;
  dismissed: boolean;
}

export const CHROME_WEB_STORE_EXTENSION_ID = 'pcikojpobkohmeahagbdimhofmcddbbg';
export const CHROME_WEB_STORE_URL = `https://chromewebstore.google.com/detail/${CHROME_WEB_STORE_EXTENSION_ID}`;

export function isChromeWebStoreBuild(): boolean {
  try {
    const updateUrl = chrome.runtime.getManifest().update_url;
    if (typeof updateUrl === 'string' && updateUrl.includes('clients2.google.com')) {
      return true;
    }
    return chrome.runtime.id === CHROME_WEB_STORE_EXTENSION_ID;
  } catch {
    return false;
  }
}

export function getCurrentExtensionVersion(): string {
  try {
    return chrome.runtime.getManifest().version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function normalizeVersion(v: string): string {
  return v.trim().replace(/^v/i, '');
}

/** 返回 > 0 表示 a > b，0 表示相等，< 0 表示 a < b */
export function compareVersions(a: string, b: string): number {
  const pa = normalizeVersion(a)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = normalizeVersion(b)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function readCache(): Promise<StoredUpdateCache | null> {
  try {
    const res = await chrome.storage.local.get(UPDATE_CACHE_KEY);
    const raw = res[UPDATE_CACHE_KEY] as StoredUpdateCache | undefined;
    if (raw && typeof raw === 'object') {
      const hasVersion = typeof raw.latestVersion === 'string' && typeof raw.checkedAt === 'number';
      const hasBackoff = typeof raw.nextRetryAt === 'number' && Number.isFinite(raw.nextRetryAt);
      if (hasVersion || hasBackoff) {
        return raw;
      }
    }
  } catch {
    // 忽略读取异常
  }
  return null;
}

async function writeCache(cache: StoredUpdateCache): Promise<void> {
  try {
    await chrome.storage.local.set({ [UPDATE_CACHE_KEY]: cache });
  } catch {
    // 忽略写入异常
  }
}

function isSafeChromeDownloadUrl(url?: string): url is string {
  return Boolean(
    url &&
      url.startsWith(ALLOWED_DOWNLOAD_PREFIX) &&
      url.endsWith(`/${CHROME_ZIP_FILENAME}`)
  );
}

function toResult(cache: StoredUpdateCache): UpdateCheckResult | null {
  if (!cache.latestVersion || typeof cache.checkedAt !== 'number') {
    return null;
  }
  const currentVersion = normalizeVersion(getCurrentExtensionVersion());
  const latestVersion = normalizeVersion(cache.latestVersion);
  const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
  return {
    currentVersion,
    latestVersion,
    hasUpdate,
    releaseUrl: cache.releaseUrl || RELEASES_PAGE_URL,
    downloadUrl: isSafeChromeDownloadUrl(cache.downloadUrl)
      ? cache.downloadUrl
      : LATEST_ZIP_URL,
    sha256: cache.sha256,
    checkedAt: cache.checkedAt,
    dismissed: Boolean(cache.dismissedVersion && cache.dismissedVersion === latestVersion),
  };
}

async function recordFailureBackoff(cached: StoredUpdateCache | null): Promise<void> {
  const consecutiveFailures = Math.min(16, (cached?.consecutiveFailures ?? 0) + 1);
  const backoffMs = computeExponentialBackoffMs(
    consecutiveFailures,
    UPDATE_FAILURE_BACKOFF_BASE_MS,
    UPDATE_CHECK_TTL_MS
  );
  await writeCache({
    ...(cached ?? {}),
    consecutiveFailures,
    nextRetryAt: Date.now() + backoffMs,
  });
}

async function fetchFromVersionsManifest(
  signal: AbortSignal,
  force: boolean
): Promise<Pick<StoredUpdateCache, 'latestVersion' | 'releaseUrl' | 'downloadUrl' | 'sha256'> | null> {
  const url = force
    ? `${VERSIONS_MANIFEST_URL}?t=${Date.now()}`
    : VERSIONS_MANIFEST_URL;
  const resp = await fetch(url, {
    cache: force ? 'no-store' : 'default',
    signal,
  });
  if (!resp.ok) return null;

  const data = (await resp.json()) as VersionsManifest;
  const entry = data?.chrome;
  if (!entry?.version || !/^\d+\.\d+\.\d+$/.test(normalizeVersion(entry.version))) {
    return null;
  }

  return {
    latestVersion: normalizeVersion(entry.version),
    releaseUrl: entry.releaseUrl || RELEASES_PAGE_URL,
    downloadUrl: isSafeChromeDownloadUrl(entry.downloadUrl)
      ? entry.downloadUrl
      : LATEST_ZIP_URL,
    sha256: entry.sha256 || undefined,
  };
}

async function fetchFromGithubReleasesFallback(
  signal: AbortSignal
): Promise<Pick<StoredUpdateCache, 'latestVersion' | 'releaseUrl' | 'downloadUrl' | 'sha256'> | null> {
  const resp = await fetch(RELEASES_API_URL, {
    headers: { Accept: 'application/vnd.github+json' },
    signal,
  });
  if (!resp.ok) return null;

  const data = (await resp.json()) as {
    tag_name?: string;
    html_url?: string;
    assets?: Array<{ name?: string; browser_download_url?: string }>;
  };

  const tag = data.tag_name?.trim();
  // 仅接受 Chrome 主版本号标签（vX.Y.Z），忽略 macos-v* / agy-v* 等其他端标签
  if (!tag || !/^v?\d+\.\d+\.\d+$/.test(tag)) {
    return null;
  }

  // 严格按固定文件名匹配 Chrome 扩展 ZIP，绝不盲选第一个 .zip
  const chromeAsset = data.assets?.find(
    (a) =>
      a.name === CHROME_ZIP_FILENAME &&
      typeof a.browser_download_url === 'string' &&
      isSafeChromeDownloadUrl(a.browser_download_url)
  );

  return {
    latestVersion: normalizeVersion(tag),
    releaseUrl: data.html_url || RELEASES_PAGE_URL,
    downloadUrl: chromeAsset?.browser_download_url || LATEST_ZIP_URL,
  };
}

/**
 * 检查 Chrome 扩展最新版本：
 * 1. 优先读取分端版本清单 versions.json 中的 chrome 字段；
 * 2. 若清单暂不可达，回退读取 GitHub Releases latest（严格校验 vX.Y.Z 与固定文件名 google-ai-hub-chrome.zip）；
 * 3. 断网或请求失败时自动指数退避（5 分钟起，最高 12 小时），避免反复发起无效请求。
 */
export async function checkForUpdate(force = false): Promise<UpdateCheckResult | null> {
  if (isChromeWebStoreBuild()) {
    return null;
  }
  const cached = await readCache();
  const now = Date.now();
  if (!force) {
    if (
      cached?.latestVersion &&
      typeof cached.checkedAt === 'number' &&
      now - cached.checkedAt < UPDATE_CHECK_TTL_MS
    ) {
      return toResult(cached);
    }
    if (cached?.nextRetryAt && now < cached.nextRetryAt) {
      return toResult(cached);
    }
    if (isNavigatorOffline()) {
      await recordFailureBackoff(cached);
      return cached ? toResult(cached) : null;
    }
  }

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 8000);

  try {
    let fetched = await fetchFromVersionsManifest(controller.signal, force).catch(
      () => null
    );
    if (!fetched && !isNavigatorOffline() && !controller.signal.aborted) {
      fetched = await fetchFromGithubReleasesFallback(controller.signal);
    }

    if (!fetched) {
      await recordFailureBackoff(cached);
      if (force) throw new Error('UPDATE_SOURCE_UNAVAILABLE');
      return cached ? toResult(cached) : null;
    }

    const nextCache: StoredUpdateCache = {
      ...fetched,
      checkedAt: Date.now(),
      dismissedVersion: force ? undefined : cached?.dismissedVersion,
      consecutiveFailures: 0,
      nextRetryAt: undefined,
    };

    await writeCache(nextCache);
    return toResult(nextCache);
  } catch (err) {
    await recordFailureBackoff(cached);
    if (force) throw err;
    return cached ? toResult(cached) : null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function dismissUpdateNotice(version: string): Promise<void> {
  const cached = await readCache();
  if (!cached || !cached.latestVersion) return;
  await writeCache({
    ...cached,
    dismissedVersion: normalizeVersion(version),
  });
}
