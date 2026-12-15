import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
// @ts-expect-error scripts/release.mjs 为纯 ESM 脚本
import { assertRemoteBranchUpToDate } from '../scripts/release.mjs';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function commitFile(repoDir: string, filename: string, content: string, message: string) {
  writeFileSync(join(repoDir, filename), content, 'utf8');
  git(repoDir, ['add', '--', filename]);
  git(repoDir, [
    '-c', 'user.name=Test User',
    '-c', 'user.email=test@example.com',
    'commit', '-m', message,
  ]);
}

describe('release.mjs 远端分支同步检查', () => {
  const tempDirs: string[] = [];

  function createFixture() {
    const base = mkdtempSync(join(tmpdir(), 'google-ai-hub-release-test-'));
    tempDirs.push(base);
    const bareDir = join(base, 'origin.git');
    const cloneA = join(base, 'local');
    const cloneB = join(base, 'peer');

    git(base, ['init', '--bare', '--initial-branch=master', bareDir]);
    git(base, ['clone', bareDir, cloneA]);
    git(cloneA, ['checkout', '-B', 'master']);
    commitFile(cloneA, 'README.md', 'v1\n', 'init');
    git(cloneA, ['push', '-u', 'origin', 'master']);

    git(base, ['clone', bareDir, cloneB]);
    return { bareDir, cloneA, cloneB };
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('本地 master 与 origin/master 一致时通过', () => {
    const { cloneA } = createFixture();
    const res = assertRemoteBranchUpToDate('master', { cwd: cloneA });
    assert.equal(res.status, 'up-to-date');
  });

  it('远端有未 fetch 的新提交（模拟刚合并 PR）时直接阻断发布', () => {
    const { cloneA, cloneB } = createFixture();
    commitFile(cloneB, 'pr.txt', 'merged pr\n', 'feat: merged PR');
    git(cloneB, ['push', 'origin', 'master']);

    assert.throws(
      () => assertRemoteBranchUpToDate('master', { cwd: cloneA }),
      /远端 origin\/master（[0-9a-f]{7}）包含本地尚未同步的提交/
    );
  });

  it('远端有新提交且本地已 fetch 但未 pull 时阻断发布', () => {
    const { cloneA, cloneB } = createFixture();
    commitFile(cloneB, 'pr.txt', 'merged pr\n', 'feat: merged PR');
    git(cloneB, ['push', 'origin', 'master']);
    git(cloneA, ['fetch', 'origin']);

    assert.throws(
      () => assertRemoteBranchUpToDate('master', { cwd: cloneA }),
      /远端 origin\/master（[0-9a-f]{7}）包含本地尚未同步的提交/
    );
  });

  it('本地与远端分叉（各自有提交）时阻断发布', () => {
    const { cloneA, cloneB } = createFixture();
    commitFile(cloneB, 'pr.txt', 'merged pr\n', 'feat: merged PR');
    git(cloneB, ['push', 'origin', 'master']);

    commitFile(cloneA, 'local.txt', 'local change\n', 'chore: local release');

    assert.throws(
      () => assertRemoteBranchUpToDate('master', { cwd: cloneA }),
      /远端 origin\/master（[0-9a-f]{7}）包含本地尚未同步的提交/
    );
  });

  it('本地严格领先于远端（如重试 current 或有待推送本地提交）时允许发布', () => {
    const { cloneA } = createFixture();
    commitFile(cloneA, 'local.txt', 'local change\n', 'chore: release macos-v0.3.2');

    const res = assertRemoteBranchUpToDate('master', { cwd: cloneA });
    assert.equal(res.status, 'ahead');
  });

  it('远端尚无对应分支时允许首次推送', () => {
    const { cloneA } = createFixture();
    git(cloneA, ['checkout', '-b', 'release-new']);

    const res = assertRemoteBranchUpToDate('release-new', { cwd: cloneA });
    assert.equal(res.status, 'no-remote-branch');
  });

  it('detached HEAD 时直接报错', () => {
    const { cloneA } = createFixture();
    assert.throws(
      () => assertRemoteBranchUpToDate('', { cwd: cloneA }),
      /detached HEAD/
    );
  });
});
