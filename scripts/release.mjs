import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(import.meta.dirname, '..');
const pkgPath = resolve(rootDir, 'package.json');
const manifestPath = resolve(rootDir, 'public/manifest.json');
const changelogPath = resolve(rootDir, 'CHANGELOG.md');
const desktopComponents = new Map([
  ['macos', {
    manifest: 'desktop/macos/Info.plist',
    build: 'desktop/macos/build-macos.sh',
    version: () => execFileSync('/usr/libexec/PlistBuddy', [
      '-c', 'Print CFBundleShortVersionString', 'desktop/macos/Info.plist',
    ], { cwd: rootDir, encoding: 'utf8' }).trim(),
    setVersion: (path, version) => {
      const build = Number(execFileSync('/usr/libexec/PlistBuddy', [
        '-c', 'Print CFBundleVersion', path,
      ], { encoding: 'utf8' }).trim());
      if (!Number.isSafeInteger(build) || build < 1 || build >= Number.MAX_SAFE_INTEGER) {
        throw new Error('macOS CFBundleVersion 必须是正整数。');
      }
      execFileSync('/usr/libexec/PlistBuddy', [
        '-c', `Set CFBundleShortVersionString ${version}`,
        '-c', `Set CFBundleVersion ${build + 1}`,
        path,
      ]);
    },
  }],
  ['agy', {
    manifest: 'agy-plugin/plugin.json',
    build: 'agy-plugin/package-agy.sh',
    version: () => JSON.parse(readFileSync(resolve(rootDir, 'agy-plugin/plugin.json'), 'utf8')).version,
    setVersion: (path, version) => {
      const plugin = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, `${JSON.stringify({ ...plugin, version }, null, 2)}\n`, 'utf8');
    },
  }],
]);

function run(cmd, options = {}) {
  return execSync(cmd, { cwd: rootDir, encoding: 'utf8', ...options });
}

export function assertRemoteBranchUpToDate(branch, { cwd = rootDir } = {}) {
  if (!branch) {
    throw new Error('当前处于 detached HEAD 状态，请先切回目标分支后再发布。');
  }

  const runGit = (gitArgs) =>
    execFileSync('git', gitArgs, { cwd, encoding: 'utf8' }).trim();
  const targetRef = `refs/heads/${branch}`;
  const matchedLine = runGit(['ls-remote', '--heads', 'origin', targetRef])
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.split(/\s+/)[1] === targetRef);

  if (!matchedLine) {
    return { status: 'no-remote-branch' };
  }

  const remoteSha = matchedLine.split(/\s+/)[0];
  if (!/^[0-9a-f]{40,64}$/i.test(remoteSha)) {
    throw new Error(`无法解析远端 origin/${branch} 的提交哈希：${matchedLine}`);
  }

  const localHead = runGit(['rev-parse', 'HEAD']);
  if (remoteSha === localHead) {
    return { status: 'up-to-date', remoteSha, localHead };
  }

  const ancestorCheck = spawnSync('git', ['merge-base', '--is-ancestor', remoteSha, 'HEAD'], {
    cwd,
    encoding: 'utf8',
  });
  if (ancestorCheck.error) {
    throw ancestorCheck.error;
  }
  if (ancestorCheck.status === 0) {
    return { status: 'ahead', remoteSha, localHead };
  }

  const stderr = (ancestorCheck.stderr || '').trim();
  const isMissingObject =
    ancestorCheck.status === 128 &&
    /(?:not a valid (?:commit|object) name|bad object)/i.test(stderr);
  if (ancestorCheck.status === 1 || isMissingObject) {
    throw new Error(
      `远端 origin/${branch}（${remoteSha.slice(0, 7)}）包含本地尚未同步的提交，请先执行 git pull（或 git pull --rebase）同步后再发布。`
    );
  }

  throw new Error(
    `校验远端 origin/${branch} 同步状态失败（exit=${ancestorCheck.status ?? ancestorCheck.signal}）${stderr ? `：${stderr}` : ''}`
  );
}

function bumpVersion(current, mode) {
  const parts = current.split('.').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    throw new Error(`当前版本号格式不合法: ${current}`);
  }
  const [major, minor, patch] = parts;

  if (mode === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (mode === 'minor') return `${major}.${minor + 1}.0`;
  if (mode === 'major') return `${major + 1}.0.0`;
  if (mode === 'current') return current;
  if (/^\d+\.\d+\.\d+$/.test(mode)) return mode;

  throw new Error(
    `不支持的版本参数: "${mode}"。可选：patch（默认）、minor、major、current 或具体版本号（如 1.0.0）`
  );
}

function buildAutoChangelog(origText, targetTag) {
  const heading = `## ${targetTag}`;
  const lines = origText.split(/\r?\n/);
  if (lines.includes(heading)) {
    return { changed: false, nextText: origText, items: [] };
  }

  const previousTag = execFileSync('git', ['tag', '--merged', 'HEAD', '--sort=-version:refname'], {
    cwd: rootDir,
    encoding: 'utf8',
  })
    .split('\n')
    .map((t) => t.trim())
    .find((t) => /^v\d+\.\d+\.\d+$/.test(t) && t !== targetTag);

  const range = previousTag ? `${previousTag}..HEAD` : 'HEAD';
  const commits = execFileSync(
    'git',
    ['log', '--no-merges', '--format=%s', range, '--', 'src', 'public'],
    { cwd: rootDir, encoding: 'utf8' }
  );
  const items = [];
  const seen = new Set();
  for (const raw of commits.split('\n')) {
    const subject = raw.trim();
    if (!subject || /^chore(?:\(.*\))?: release\b/i.test(subject)) continue;
    const cleaned = subject
      .replace(/^(?:feat|fix|refactor|perf|style|docs|build|chore)(?:\([^)]+\))?!?:\s*/i, '')
      .trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    items.push(`- ${cleaned}`);
  }
  if (items.length === 0) {
    items.push('- 本次发布包含打包或发布流程调整。');
  }

  const section = `${heading}\n\n${items.join('\n')}`;
  const trimmed = origText.trim();
  let nextText;
  if (!trimmed) {
    nextText = `# 更新记录\n\n${section}\n`;
  } else if (/^#\s+.*\r?\n/.test(origText)) {
    nextText = origText.replace(/^(#\s+[^\r\n]+\r?\n)(?:\r?\n)*/, `$1\n${section}\n\n`);
  } else {
    nextText = `# 更新记录\n\n${section}\n\n${trimmed}\n`;
  }
  return { changed: true, nextText, items };
}

function main() {
// 桌面端按各自清单发版，避免写入 Chrome 版本或标签。
const args = process.argv.slice(2).filter((a) => a !== '--');
if (args.includes('--all')) {
  // TODO(TODO.md): 支持 --all 联合迭代发布，按「桌面端（macos/agy）→ Chrome」顺序自动编排。
  console.error('暂未支持 --all 联合发版（已记入 TODO.md）。请使用 pnpm release、pnpm release macos 或 pnpm release agy。');
  process.exit(1);
}
const isDryRun = args.includes('--dry-run') || args.includes('-n');
const modeArg = args.find((a) => !a.startsWith('-')) ?? 'patch';

if (desktopComponents.has(modeArg)) {
  const component = desktopComponents.get(modeArg);
  const componentPath = resolve(rootDir, component.manifest);
  const git = (gitArgs) =>
    execFileSync('git', gitArgs, { cwd: rootDir, encoding: 'utf8' }).trim();
  const positionals = args.filter(arg => !arg.startsWith('-'));
  const versionMode = positionals[1] ?? 'patch';
  const versionPattern = /^(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}$/;
  let originalManifest;
  let stagedVersion = false;
  let committedVersion = false;
  try {
    if (positionals.length > 2 || args.some(arg => arg.startsWith('-') && arg !== '--dry-run' && arg !== '-n')) {
      throw new Error(`用法：pnpm release ${modeArg} [patch|minor|major|current|x.y.z] [--dry-run]`);
    }
    const currentVersion = component.version();
    if (typeof currentVersion !== 'string' || !versionPattern.test(currentVersion)) {
      throw new Error(`组件版本号不合法：${component.manifest}`);
    }
    const version = bumpVersion(currentVersion, versionMode);
    if (!versionPattern.test(version)) throw new Error(`目标版本号不合法：${version}`);
    const versionChanged = version !== currentVersion;
    const tag = `${modeArg}-v${version}`;
    const tagRef = `refs/tags/${tag}`;
    const branch = git(['branch', '--show-current']);
    const status = git(['status', '--porcelain']);
    const localTag = git(['tag', '--list', tag]);
    const pushArgs = ['push', '--atomic', 'origin', 'HEAD:refs/heads/master', `HEAD:${tagRef}`];

    if (isDryRun) {
      console.log(`[DRY RUN] ${modeArg} ${currentVersion} → ${version}（${versionMode}）`);
      console.log(`当前分支：${branch || 'detached HEAD'}；工作区：${status ? '有未提交改动' : '干净'}`);
      console.log(`目标标签：${tag}${localTag ? '（本地已存在）' : ''}`);
      if (versionChanged) console.log(`更新并提交 ${component.manifest}`);
      console.log(`bash ${component.build}`);
      console.log(`git ${pushArgs.join(' ')}`);
      process.exit(0);
    }
    if (branch !== 'master' || status) throw new Error('请在干净的 master 分支上发布。');
    assertRemoteBranchUpToDate(branch);
    if (localTag || git(['ls-remote', '--tags', 'origin', tagRef])) {
      throw new Error(`标签 ${tag} 已存在，请先核对既有发布记录。`);
    }
    if (versionChanged) {
      originalManifest = readFileSync(componentPath);
      component.setVersion(componentPath, version);
    }
    execFileSync('bash', [component.build], { cwd: rootDir, stdio: 'inherit' });
    if (versionChanged) {
      git(['add', '--', component.manifest]);
      stagedVersion = true;
      git(['commit', '-m', `chore: release ${tag}`, '--', component.manifest]);
      committedVersion = true;
    }
    execFileSync('git', pushArgs, { cwd: rootDir, stdio: 'inherit' });
    console.log(`已推送 ${tag}，查看构建、Release 及 Pages 部署进度：https://github.com/kirktools/google-ai-hub/actions`);
  } catch (error) {
    console.error(`发布中断：${error.message}`);
    if (committedVersion) {
      console.error(`本地版本提交已保留；排查推送问题后运行 pnpm release ${modeArg} current 重试。`);
    } else if (originalManifest) {
      if (stagedVersion) git(['restore', '--staged', '--', component.manifest]);
      writeFileSync(componentPath, originalManifest);
      console.error(`已恢复 ${component.manifest}。`);
    }
    process.exit(1);
  }
  process.exit(0);
}

const origPkgText = readFileSync(pkgPath, 'utf8');
const origManifestText = readFileSync(manifestPath, 'utf8');
const changelogExisted = existsSync(changelogPath);
const origChangelogText = changelogExisted ? readFileSync(changelogPath, 'utf8') : '';
const pkg = JSON.parse(origPkgText);
const manifest = JSON.parse(origManifestText);

const nextVersion = bumpVersion(pkg.version, modeArg);
const tag = `v${nextVersion}`;
const versionChanged = pkg.version !== nextVersion || manifest.version !== nextVersion;
const autoChangelog = buildAutoChangelog(origChangelogText, tag);
const filesToCommit = [
  ...(versionChanged ? ['package.json', 'public/manifest.json'] : []),
  ...(autoChangelog.changed ? ['CHANGELOG.md'] : []),
];

// 2. 检查工作区与标签状态
const status = run('git status --porcelain').trim();
const tagRef = `refs/tags/${tag}`;
const git = (gitArgs) =>
  execFileSync('git', gitArgs, { cwd: rootDir, encoding: 'utf8' }).trim();
const tagExists = Boolean(git(['tag', '--list', tag]));
const retryableTag = tagExists && modeArg === 'current' && filesToCommit.length === 0 &&
  git(['rev-parse', `${tagRef}^{commit}`]) === git(['rev-parse', 'HEAD']);

if (isDryRun) {
  console.log('🧪 [DRY RUN] 预演模式（不会修改文件、不会 commit、不会打标签或推送）');
  console.log(`   当前版本: ${pkg.version}`);
  console.log(`   目标版本: ${nextVersion}（模式: ${modeArg}）`);
  console.log(`   目标标签: ${tag}${retryableTag ? '（复用本地标签）' : tagExists ? '  ⚠️ 本地已存在同名标签' : ''}`);
  console.log(`   工作区状态: ${status ? '⚠️ 存在未提交改动' : '✅ 干净'}`);
  console.log('\n将按顺序执行：');
  if (versionChanged) {
    console.log(`   1. 更新 package.json 与 public/manifest.json 版本号 -> ${nextVersion}`);
  }
  if (autoChangelog.changed) {
    console.log(`   2. 自动生成 CHANGELOG.md 的 ## ${tag} 条目：`);
    for (const item of autoChangelog.items) console.log(`      ${item}`);
  }
  console.log('   3. 运行 pnpm package（类型检查 + 生产构建 + 生成 release/*.zip 与 SHA256SUMS.txt）');
  if (filesToCommit.length > 0) {
    console.log(`   4. git add ${filesToCommit.join(' ')} && git commit -m "chore: release ${tag}"`);
  }
  if (!retryableTag) console.log(`   5. git tag -a "${tag}" -m "Release ${tag}"`);
  console.log(`   6. git push --atomic origin HEAD "${tagRef}"\n`);
  process.exit(0);
}

if (status) {
  console.error('❌ 当前 git 工作区还有未提交的改动，请先 commit 后再执行 pnpm release：');
  console.error(status);
  process.exit(1);
}

if (tagExists && !retryableTag) {
  console.error(`❌ 本地已存在标签 ${tag}，请更换版本递增方式或指定新版本号。`);
  process.exit(1);
}

let preparedFiles = false;
let attemptedStaging = false;
let committedRelease = false;

try {
  const currentBranch = git(['branch', '--show-current']);
  assertRemoteBranchUpToDate(currentBranch);
  if (git(['ls-remote', '--refs', 'origin', tagRef])) {
    throw new Error(`远端标签 ${tag} 已存在，请查看已有发布。`);
  }

  // 3. 更新版本号与自动生成的 CHANGELOG.md
  preparedFiles = filesToCommit.length > 0;
  if (versionChanged) {
    pkg.version = nextVersion;
    manifest.version = nextVersion;
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`==> 版本号已更新为 ${nextVersion}`);
  }
  if (autoChangelog.changed) {
    writeFileSync(changelogPath, autoChangelog.nextText, 'utf8');
    console.log(`==> 已自动写入 CHANGELOG.md（## ${tag}）`);
  }

  // 4. 本地校验、构建并打包 ZIP（失败则回滚版本号与 CHANGELOG）
  console.log(`==> 正在校验并预打包 ${tag}...`);
  execSync('pnpm package', { cwd: rootDir, stdio: 'inherit' });

  // 5. 提交改动并推送当前分支 + 标签
  if (filesToCommit.length > 0) {
    attemptedStaging = true;
    execFileSync('git', ['add', '--', ...filesToCommit], { cwd: rootDir, stdio: 'inherit' });
    execFileSync('git', ['commit', '-m', `chore: release ${tag}`, '--', ...filesToCommit], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    committedRelease = true;
  }

  if (!retryableTag) {
    git(['tag', '-a', tag, '-m', `Release ${tag}`]);
  }
  console.log(`==> 推送代码与标签 ${tag} 到 origin...`);
  execFileSync('git', ['push', '--atomic', 'origin', 'HEAD', tagRef], {
    cwd: rootDir, stdio: 'inherit',
  });

  console.log(`\n🚀 已发布 ${tag}！GitHub Actions 正在自动构建并发布 GitHub Release：`);
  console.log('   查看构建进度：https://github.com/kirktools/google-ai-hub/actions');
  console.log('   查看正式版本：https://github.com/kirktools/google-ai-hub/releases\n');
} catch (error) {
  console.error(`\n❌ 发布中断：${error.message}`);
  if (committedRelease || (modeArg === 'current' && !preparedFiles)) {
    console.error('本地发布提交和已创建的标签会保留。排查远端状态后，可运行 pnpm release current 重试。');
  } else if (preparedFiles) {
    if (attemptedStaging) git(['restore', '--staged', '--', ...filesToCommit]);
    if (versionChanged) {
      writeFileSync(pkgPath, origPkgText, 'utf8');
      writeFileSync(manifestPath, origManifestText, 'utf8');
    }
    if (autoChangelog.changed) {
      if (changelogExisted) writeFileSync(changelogPath, origChangelogText, 'utf8');
      else if (existsSync(changelogPath)) unlinkSync(changelogPath);
    }
    console.error('已恢复发布前的版本号与 CHANGELOG 文件。');
  }
  process.exit(1);
}
}

const currentFile = fileURLToPath(import.meta.url);
const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === currentFile &&
  basename(currentFile) === 'release.mjs';
if (isMain) {
  main();
}
