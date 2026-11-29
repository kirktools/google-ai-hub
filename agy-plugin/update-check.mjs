const MANIFEST_URL = 'https://kirktools.github.io/google-ai-hub/versions.json';
const RELEASE_ROOT = 'https://github.com/kirktools/google-ai-hub/releases';
const CACHE_TTL = 12 * 60 * 60 * 1000;
const VERSION_PATTERN = /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/;

export function createUpdateChecker(currentVersion, fetchManifest = fetch) {
  let cache;
  let pending;

  async function readManifest(force) {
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

    const { version, tag, downloadUrl, releaseUrl, sha256 } = manifest.agyPlugin ?? {};
    if (
      typeof version !== 'string' || !VERSION_PATTERN.test(version) ||
      tag !== `agy-v${version}` ||
      downloadUrl !== `${RELEASE_ROOT}/download/${tag}/google-ai-hub-agy-plugin.zip` ||
      releaseUrl !== `${RELEASE_ROOT}/tag/${tag}` ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)
    ) {
      throw new Error('AGY 版本信息无效');
    }
    const installed = currentVersion.split('.').map(Number);
    const difference = version.split('.').map((part, index) => Number(part) - installed[index]).find(Boolean);
    if (!(difference > 0)) return { currentVersion, status: 'current' };

    return {
      currentVersion, status: 'available', version, downloadUrl, releaseUrl,
      updatePrompt: `请帮我将 Google AI Hub AGY 插件更新到 v${version}。官方安装包：${downloadUrl}\n请先校验 ZIP 的 SHA-256 为 ${sha256}，解压到临时目录并核对 plugin.json 的名称和版本。先确认当前插件的安装来源和位置并备份，再按 Antigravity 的本地插件安装方式更新（可用 agy plugin install <解压后的目录>）。保留现有插件配置和本地用量快照，最后确认已安装版本并重新打开看板。`,
    };
  }

  return async function check(force = false) {
    if (!force && cache && Date.now() - cache.checkedAt < CACHE_TTL) return cache.result;
    pending ??= readManifest(force).then(result => {
      cache = { result, checkedAt: Date.now() };
      return result;
    }).finally(() => { pending = undefined; });
    try {
      return await pending;
    } catch {
      return (!force && cache?.result) || { currentVersion, status: 'error' };
    }
  };
}
