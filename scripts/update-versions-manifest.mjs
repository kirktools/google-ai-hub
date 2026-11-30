import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const manifestPath = resolve(rootDir, 'site/versions.json');

const ALLOWED_COMPONENTS = new Set(['chrome', 'macos', 'agyPlugin', 'windows']);
const RELEASE_SPECS = [
  {
    component: 'chrome',
    tagPattern: /^v(\d+\.\d+\.\d+)$/,
    assetName: 'google-ai-hub-chrome.zip',
  },
  {
    component: 'macos',
    tagPattern: /^macos-v(\d+\.\d+\.\d+)$/,
    assetName: 'google-ai-hub-macos.zip',
  },
  {
    component: 'agyPlugin',
    tagPattern: /^agy-v(\d+\.\d+\.\d+)$/,
    assetName: 'google-ai-hub-agy-plugin.zip',
  },
];

function getArg(name) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1 || idx + 1 >= process.argv.length) return undefined;
  return process.argv[idx + 1];
}

function compareSemver(a, b) {
  const pa = String(a ?? '').replace(/^v/i, '').split('.').map(Number);
  const pb = String(b ?? '').replace(/^v/i, '').split('.').map(Number);
  if (pa.length !== 3 || pb.length !== 3 || pa.some(Number.isNaN) || pb.some(Number.isNaN)) {
    return 0;
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function entryMatches(a, b) {
  if (!a || !b) return false;
  return (
    a.version === b.version &&
    a.tag === b.tag &&
    a.downloadUrl === b.downloadUrl &&
    a.releaseUrl === b.releaseUrl &&
    a.sha256 === b.sha256 &&
    a.minCompatibleSchemaVersion === b.minCompatibleSchemaVersion
  );
}

function mergeEntry(existing, candidate) {
  if (!candidate) return existing;
  if (!existing) return candidate;
  const cmp = compareSemver(candidate.version, existing.version);
  if (cmp > 0) return candidate;
  if (cmp < 0) return existing;
  // 同版本时优先保留非空 sha256
  return {
    ...existing,
    ...candidate,
    sha256: candidate.sha256 || existing.sha256 || '',
  };
}

function extractEntriesFromReleases(releasesFile, repo, minSchema) {
  const raw = JSON.parse(readFileSync(releasesFile, 'utf8'));
  const releases = Array.isArray(raw) ? raw.flat() : [];
  const releaseRoot = `https://github.com/${repo}/releases`;
  const result = {};

  for (const spec of RELEASE_SPECS) {
    let best = null;
    for (const release of releases) {
      if (!release || release.draft || release.prerelease) continue;
      const match = spec.tagPattern.exec(release.tag_name ?? '');
      if (!match) continue;
      const asset = Array.isArray(release.assets)
        ? release.assets.find((item) => item?.name === spec.assetName && item?.state === 'uploaded')
        : undefined;
      if (!asset) continue;

      const version = match[1];
      const tag = release.tag_name;
      const digestMatch = typeof asset.digest === 'string'
        ? /^sha256:([0-9a-f]{64})$/i.exec(asset.digest)
        : null;
      const candidate = {
        version,
        tag,
        downloadUrl: `${releaseRoot}/download/${tag}/${spec.assetName}`,
        releaseUrl: `${releaseRoot}/tag/${tag}`,
        sha256: digestMatch ? digestMatch[1].toLowerCase() : '',
        minCompatibleSchemaVersion: minSchema,
      };
      best = mergeEntry(best, candidate);
    }
    if (best) result[spec.component] = best;
  }

  return result;
}

const releasesFile = getArg('releases-file');
const repo = getArg('repo') ?? 'kirktools/google-ai-hub';
const component = getArg('component');
const version = getArg('version');
const tag = getArg('tag');
const downloadUrl = getArg('download-url');
const releaseUrl = getArg('release-url');
const sha256 = getArg('sha256') ?? '';
const minSchema = Number.parseInt(getArg('min-schema') ?? '1', 10) || 1;

if (!releasesFile && !component) {
  console.error('Provide --releases-file and/or --component');
  process.exit(1);
}
if (component) {
  if (!ALLOWED_COMPONENTS.has(component)) {
    console.error('Missing or invalid --component (chrome | macos | agyPlugin | windows)');
    process.exit(1);
  }
  if (!version || !tag || !downloadUrl || !releaseUrl) {
    console.error('Required args when --component is set: --version --tag --download-url --release-url');
    process.exit(1);
  }
}

let current = {
  manifestVersion: 1,
  updatedAt: new Date().toISOString(),
};
if (existsSync(manifestPath)) {
  try {
    current = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    // 忽略旧文件解析异常，重建清单
  }
}

const mergedComponents = {};
for (const key of ALLOWED_COMPONENTS) {
  if (current[key]) mergedComponents[key] = current[key];
}

if (releasesFile) {
  const fromReleases = extractEntriesFromReleases(releasesFile, repo, minSchema);
  for (const [key, entry] of Object.entries(fromReleases)) {
    mergedComponents[key] = mergeEntry(mergedComponents[key], entry);
  }
}

if (component) {
  const incoming = {
    version: version.replace(/^v/i, ''),
    tag,
    downloadUrl,
    releaseUrl,
    sha256,
    minCompatibleSchemaVersion: minSchema,
  };
  mergedComponents[component] = mergeEntry(mergedComponents[component], incoming);
}

const unchanged =
  current.manifestVersion === 1 &&
  [...ALLOWED_COMPONENTS].every((key) =>
    !current[key] && !mergedComponents[key]
      ? true
      : entryMatches(current[key], mergedComponents[key])
  );

if (unchanged) {
  console.log('site/versions.json is already up to date');
  process.exit(0);
}

const next = {
  manifestVersion: 1,
  updatedAt: new Date().toISOString(),
  ...mergedComponents,
};

writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
const summary = [...ALLOWED_COMPONENTS]
  .filter((key) => next[key])
  .map((key) => `${key}=${next[key].tag}`)
  .join(', ');
console.log(`Updated site/versions.json (${summary})`);
