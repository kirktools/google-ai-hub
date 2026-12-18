import { computeFailureBackoffMs } from './agy-usage.mjs';

const MANIFEST_URL = 'https://kirktools.github.io/google-ai-hub/versions.json';
const RELEASE_ROOT = 'https://github.com/kirktools/google-ai-hub/releases';
const GITHUB_INSTALL_CMD = 'agy plugin install https://github.com/kirktools/google-ai-hub/tree/master/agy-plugin';
const CACHE_TTL = 12 * 60 * 60 * 1000;
const FAILURE_BACKOFF_BASE_MS = 5 * 60 * 1000;
const VERSION_PATTERN = /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/;

export function createUpdateChecker(getCurrentVersion, fetchManifest = fetch) {
  const resolveVersion =
    typeof getCurrentVersion === 'function' ? getCurrentVersion : () => String(getCurrentVersion || '0.0.0');
  let cache;
  let pending;
  let consecutiveFailures = 0;
  let nextRetryAt = 0;

  async function readManifest(force, currentVersion) {
    const url = new URL(MANIFEST_URL);
    if (force) url.searchParams.set('t', String(Date.now()));
    const response = await fetchManifest(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('版本清单暂不可用');
    const manifest = await response.json();
    if (manifest?.manifestVersion !== 1) throw new Error('版本清单格式有误');
    if (manifest.agyPlugin === undefined) return { currentVersion, status: 'unpublished' };

    const { version, tag, releaseUrl } = manifest.agyPlugin ?? {};
    if (
      typeof version !== 'string' || !VERSION_PATTERN.test(version) ||
      tag !== `agy-v${version}` ||
      releaseUrl !== `${RELEASE_ROOT}/tag/${tag}`
    ) {
      throw new Error('AGY 版本信息无效');
    }
    const installed = currentVersion.split('.').map(Number);
    const difference = version.split('.').map((part, index) => Number(part) - installed[index]).find(Boolean);
    if (!(difference > 0)) return { currentVersion, status: 'current' };

    return {
      currentVersion,
      status: 'available',
      version,
      releaseUrl,
      installCommand: GITHUB_INSTALL_CMD,
      updatePrompt: `请帮我将 Google AI Hub AGY 插件更新到 v${version}，直接执行：${GITHUB_INSTALL_CMD}。完成后提醒我重启 Antigravity App 并重新打开 Google AI Hub 看板确认版本。`,
    };
  }

  return async function check(force = false) {
    const currentVersion = resolveVersion();
    // 若磁盘 plugin.json 版本已变更，立即失效旧缓存
    if (cache && cache.currentVersion !== currentVersion) {
      cache = undefined;
    }
    const now = Date.now();
    if (!force && cache && now - cache.checkedAt < CACHE_TTL) return cache.result;
    if (!force && nextRetryAt > 0 && now < nextRetryAt) {
      return cache?.result || { currentVersion, status: 'error' };
    }
    pending ??= readManifest(force, currentVersion)
      .then((result) => {
        consecutiveFailures = 0;
        nextRetryAt = 0;
        cache = { currentVersion, result, checkedAt: Date.now() };
        return result;
      })
      .catch((err) => {
        consecutiveFailures = Math.min(16, consecutiveFailures + 1);
        const backoffMs = computeFailureBackoffMs(
          consecutiveFailures,
          FAILURE_BACKOFF_BASE_MS,
          CACHE_TTL
        );
        nextRetryAt = Date.now() + backoffMs;
        throw err;
      })
      .finally(() => {
        pending = undefined;
      });
    try {
      return await pending;
    } catch {
      return (!force && cache?.result) || { currentVersion, status: 'error' };
    }
  };
}
