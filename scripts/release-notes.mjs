import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const tag = process.argv[2];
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

// 只查当前 Chrome 标签的先祖，避免把桌面端预览标签当作比较基准。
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

process.stdout.write(`${notes}\n`);
