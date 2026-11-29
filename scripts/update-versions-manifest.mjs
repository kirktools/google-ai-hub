import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const manifestPath = resolve(rootDir, 'site/versions.json');

function getArg(name) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1 || idx + 1 >= process.argv.length) return undefined;
  return process.argv[idx + 1];
}

const component = getArg('component');
const version = getArg('version');
const tag = getArg('tag');
const downloadUrl = getArg('download-url');
const releaseUrl = getArg('release-url');
const sha256 = getArg('sha256') ?? '';
const minSchema = Number.parseInt(getArg('min-schema') ?? '1', 10) || 1;

const ALLOWED_COMPONENTS = new Set(['chrome', 'macos', 'agyPlugin', 'windows']);
if (!component || !ALLOWED_COMPONENTS.has(component)) {
  console.error('Missing or invalid --component (chrome | macos | agyPlugin | windows)');
  process.exit(1);
}
if (!version || !tag || !downloadUrl || !releaseUrl) {
  console.error('Required args: --version --tag --download-url --release-url');
  process.exit(1);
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

const entry = {
  version: version.replace(/^v/i, ''),
  tag,
  downloadUrl,
  releaseUrl,
  sha256,
  minCompatibleSchemaVersion: minSchema,
};

if (current.manifestVersion === 1 && Object.entries(entry).every(([key, value]) => current[component]?.[key] === value)) {
  console.log(`site/versions.json [${component}] already matches ${version} (${tag})`);
  process.exit(0);
}

const next = {
  ...current,
  manifestVersion: 1,
  updatedAt: new Date().toISOString(),
  [component]: entry,
};

writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
console.log(`Updated site/versions.json [${component}] -> ${version} (${tag})`);
