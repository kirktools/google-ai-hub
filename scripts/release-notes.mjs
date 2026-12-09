import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const tag = process.argv[2];
const releaseList = process.argv[3];
const releasesUrl = 'https://github.com/kirktools/google-ai-hub/releases';
const agyInstallCmd = 'agy plugin install https://github.com/kirktools/google-ai-hub/tree/master/agy-plugin';
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '')) {
  throw new Error('用法：node scripts/release-notes.mjs v版本号');
}

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

const changelog = readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8');
const lines = changelog.split(/\r?\n/);
const heading = lines.indexOf(`## ${tag}`);
const nextHeading = lines.findIndex((line, index) => index > heading && line.startsWith('## '));
const written = heading === -1
  ? ''
  : lines.slice(heading + 1, nextHeading === -1 ? undefined : nextHeading).join('\n').trim();

// 只在当前 Chrome 标签的先祖中查找上一个 Chrome 版本。
const commit = git('rev-parse', '--verify', `${tag}^{commit}`);
const ancestors = git('rev-list', '--parents', '-n', '1', commit).split(' ');
const previous = ancestors.length === 1
  ? undefined
  : git('tag', '--merged', ancestors[1], '--sort=-version:refname')
    .split('\n')
    .find(name => /^v\d+\.\d+\.\d+$/.test(name));

let notes = written;
if (!notes) {
  const commits = git('log', '--no-merges', '--format=%s', previous ? `${previous}..${commit}` : commit, '--', 'src', 'public');
  const changes = commits.split('\n')
    .filter(subject => subject && !/^chore(?:\(.*\))?: release\b/i.test(subject))
    .map(subject => subject.replace(/^(?:feat|fix|refactor|perf|style|docs|build|chore)(?:\([^)]+\))?!?:\s*/, ''))
    .filter(Boolean)
    .map(subject => `- ${subject.replace(/[\\`*_{}[\]<>#]/g, '\\$&')}`);
  notes = changes.join('\n') || '本次发布包含打包或发布流程调整。';
}

if (previous) {
  const comparison = `${previous}...${tag}`;
  notes += `\n\n[完整变更 ${comparison}](https://github.com/kirktools/google-ai-hub/compare/${comparison})`;
}

const releases = releaseList ? JSON.parse(readFileSync(releaseList, 'utf8')).flat() : [];
const chromeWebStoreUrl = 'https://chromewebstore.google.com/detail/pcikojpobkohmeahagbdimhofmcddbbg';
const downloads = [
  `- [Chrome 应用商店一键安装（推荐）](${chromeWebStoreUrl})`,
  `- [Chrome 扩展离线 ZIP ${tag}](${releasesUrl}/download/${tag}/google-ai-hub-chrome.zip)`,
];
const macosPattern = /^macos-v\d+\.\d+\.\d+$/;
const macosFiles = ['google-ai-hub-macos.dmg', 'google-ai-hub-macos.zip', 'google-ai-hub-macos-preview.zip'];
const macosCandidates = releases
  .filter(release => !release.draft && macosPattern.test(release.tag_name))
  .sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }));
for (const release of macosCandidates) {
  const file = macosFiles.find(name => release.assets?.some(asset => asset.name === name && asset.state === 'uploaded'));
  if (!file) continue;
  const version = release.tag_name.slice('macos-'.length);
  downloads.push(`- [macOS 菜单栏 App ${version}](${releasesUrl}/download/${release.tag_name}/${file})`);
  break;
}

const agyPattern = /^agy-v\d+\.\d+\.\d+$/;
const latestAgy = releases
  .filter(release => !release.draft && agyPattern.test(release.tag_name))
  .sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }))[0];
const agyLabel = latestAgy
  ? `[AGY 插件 ${latestAgy.tag_name.slice('agy-'.length)}](${releasesUrl}/tag/${latestAgy.tag_name})`
  : 'AGY 插件';
downloads.push(`- ${agyLabel}：\`${agyInstallCmd}\``);

process.stdout.write(`${notes}\n\n## 下载与安装\n\n${downloads.join('\n')}\n`);
