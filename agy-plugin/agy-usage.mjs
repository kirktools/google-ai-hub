import { execFile } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_REFRESH_INTERVAL_MINUTES = 30;
export const HOOK_COOLDOWN_MS = 3 * 60 * 1000;
export const MANUAL_COOLDOWN_MS = 30 * 1000;
export const ACTIVITY_TTL_MS = 10 * 60 * 1000;
export const FAILURE_BACKOFF_BASE_MS = 5 * 60 * 1000;
export const FAILURE_BACKOFF_MAX_MS = 4 * 60 * 60 * 1000;
const LOCK_TTL_MS = 45 * 1000;
const EXEC_TIMEOUT_MS = 30 * 1000;
const WINDOW_DURATION_MS = {
  '5h': 5 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

/** 连续失败指数退避（第 1 次 5 分钟，之后翻倍，上限 4 小时） */
export function computeFailureBackoffMs(
  consecutiveFailures,
  baseMs = FAILURE_BACKOFF_BASE_MS,
  maxMs = FAILURE_BACKOFF_MAX_MS
) {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures <= 0) {
    return 0;
  }
  const safeBase = Math.max(0, baseMs);
  const safeMax = Math.max(safeBase, maxMs);
  const exponent = Math.min(Math.floor(consecutiveFailures) - 1, 16);
  return Math.min(safeBase * 2 ** exponent, safeMax);
}

export function getDataDir() {
  if (process.env.GOOGLE_AI_HUB_DATA_DIR) {
    return process.env.GOOGLE_AI_HUB_DATA_DIR;
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(localAppData, 'GoogleAIHub');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'GoogleAIHub');
  }
  return join(homedir(), '.local', 'share', 'GoogleAIHub');
}

export function getAgyUsagePath() {
  return join(getDataDir(), 'agy-usage.json');
}

export function getAgyActivityPath() {
  return join(getDataDir(), 'agy-activity.json');
}

export function getAgyConfigPath() {
  return join(getDataDir(), 'agy-local-config.json');
}

function getLockPath() {
  return join(getDataDir(), 'agy-usage.lock');
}

function ensureDataDir() {
  mkdirSync(getDataDir(), { recursive: true, mode: 0o700 });
}

export function atomicWriteJson(filePath, data) {
  ensureDataDir();
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
}

export function readLocalAgyConfig() {
  const defaults = {
    schemaVersion: 1,
    preferLocalAgyCli: true,
    refreshIntervalMinutes: DEFAULT_REFRESH_INTERVAL_MINUTES,
  };
  try {
    const p = getAgyConfigPath();
    if (!existsSync(p)) return defaults;
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    const preferLocalAgyCli =
      typeof raw?.preferLocalAgyCli === 'boolean' ? raw.preferLocalAgyCli : true;
    const rawInterval = Number(raw?.refreshIntervalMinutes);
    const refreshIntervalMinutes =
      Number.isFinite(rawInterval) && rawInterval >= 5 && rawInterval <= 720
        ? Math.round(rawInterval)
        : DEFAULT_REFRESH_INTERVAL_MINUTES;
    return { schemaVersion: 1, preferLocalAgyCli, refreshIntervalMinutes };
  } catch {
    return defaults;
  }
}

export function writeLocalAgyConfig(patch) {
  const current = readLocalAgyConfig();
  const next = {
    schemaVersion: 1,
    preferLocalAgyCli:
      typeof patch?.preferLocalAgyCli === 'boolean'
        ? patch.preferLocalAgyCli
        : current.preferLocalAgyCli,
    refreshIntervalMinutes:
      typeof patch?.refreshIntervalMinutes === 'number' &&
      Number.isFinite(patch.refreshIntervalMinutes) &&
      patch.refreshIntervalMinutes >= 5 &&
      patch.refreshIntervalMinutes <= 720
        ? Math.round(patch.refreshIntervalMinutes)
        : current.refreshIntervalMinutes,
  };
  atomicWriteJson(getAgyConfigPath(), next);
  return next;
}

/** 仅检查受信任的固定路径，不盲信可能被劫持的 PATH */
export function resolveTrustedAgyBinary() {
  const home = homedir();
  const candidates =
    process.platform === 'win32'
      ? [
          join(home, '.local', 'bin', 'agy.exe'),
          join(home, '.antigravity', 'bin', 'agy.exe'),
        ]
      : [
          join(home, '.local', 'bin', 'agy'),
          '/opt/homebrew/bin/agy',
          '/usr/local/bin/agy',
          join(home, '.antigravity', 'bin', 'agy'),
          '/Applications/Antigravity.app/Contents/Resources/app/bin/agy',
        ];

  const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;

  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      const real = realpathSync(candidate);
      const st = statSync(real);
      if (!st.isFile()) continue;
      // Unix 下拒绝全局可写文件，并要求属主为当前用户或 root
      if (process.platform !== 'win32') {
        if ((st.mode & 0o002) !== 0) continue;
        if (currentUid !== null && st.uid !== currentUid && st.uid !== 0) continue;
      }
      return real;
    } catch {
      // 继续尝试下一个候选路径
    }
  }
  return null;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function acquireSyncLock() {
  ensureDataDir();
  const lockPath = getLockPath();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
      closeSync(fd);
      return true;
    } catch (err) {
      if (err?.code !== 'EEXIST') return false;
      try {
        const raw = JSON.parse(readFileSync(lockPath, 'utf8'));
        const age = Date.now() - Number(raw?.startedAt || 0);
        if (age < LOCK_TTL_MS && isPidAlive(Number(raw?.pid))) {
          return false;
        }
        unlinkSync(lockPath);
      } catch {
        try {
          unlinkSync(lockPath);
        } catch {
          return false;
        }
      }
    }
  }
  return false;
}

function releaseSyncLock() {
  try {
    const lockPath = getLockPath();
    if (!existsSync(lockPath)) return;
    const raw = JSON.parse(readFileSync(lockPath, 'utf8'));
    if (Number(raw?.pid) === process.pid) {
      unlinkSync(lockPath);
    }
  } catch {
    // 忽略解锁异常
  }
}

function formatDurationZh(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const totalMins = Math.max(1, Math.round(ms / 60000));
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;
  const parts = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (days === 0 && mins > 0) parts.push(`${mins} 分`);
  return parts.join(' ') || '不足 1 分';
}

function parseValidResetTimeMs(isoString, refMs) {
  if (typeof isoString !== 'string' || !isoString) return null;
  const ms = Date.parse(isoString);
  // 过滤 1970-01-01 哨兵值及无效时间
  if (!Number.isFinite(ms) || ms <= 946684800000) return null;
  if (ms <= refMs) return null;
  return ms;
}

function buildBarFromBucket(bucket, key, label, kind, fetchedAt) {
  const frac = Number(bucket?.remaining_fraction);
  if (!Number.isFinite(frac)) return null;
  const clampedFrac = Math.max(0, Math.min(1, frac));
  const remainingPercent = Math.round(clampedFrac * 100);
  const usedPercent = Math.max(0, Math.min(100, 100 - remainingPercent));
  const resetMs = parseValidResetTimeMs(bucket?.reset_time, fetchedAt);

  const bar = {
    key,
    label,
    usedPercent,
    remainingPercent,
  };

  if (resetMs !== null) {
    const windowMs = WINDOW_DURATION_MS[kind];
    const remainingWindowMs = Math.max(0, Math.min(windowMs, resetMs - fetchedAt));
    const expectedRemaining = (remainingWindowMs / windowMs) * 100;
    const actualRemainingExact = clampedFrac * 100;
    bar.expectedRemainingPercent = Math.round(expectedRemaining * 10) / 10;
    bar.paceDeltaPercent = Math.round((actualRemainingExact - expectedRemaining) * 10) / 10;
  }

  return { bar, resetMs };
}

function detectAuthErrorFromOutput(text) {
  if (typeof text !== 'string' || !text) return false;
  return /(?:not\s+signed\s+in|not\s+logged\s+in|please\s+sign\s+in|unauthenticated|unauthorized|login\s+required|auth(?:entication)?\s+(?:required|failed|expired)|re-?authenticate)/i.test(
    text
  );
}

/** 仅按白名单解析 agy usage --json 输出，绝不保留原始 stderr 或无关字段 */
export function parseAgyUsageJson(stdout, fetchedAt = Date.now()) {
  const parsed = JSON.parse(stdout);
  if (parsed?.status !== 'SUCCESS' || !Array.isArray(parsed?.command?.data?.groups)) {
    return null;
  }

  const groups = [];
  let gemini5hRem;
  let geminiWeeklyRem;
  let claude5hRem;
  let claudeWeeklyRem;

  for (const rawGroup of parsed.command.data.groups) {
    const rawName = typeof rawGroup?.name === 'string' ? rawGroup.name : '';
    const isGemini = /gemini/i.test(rawName);
    const isThirdParty = /claude|gpt/i.test(rawName);
    const title = isGemini
      ? 'Gemini 模型'
      : isThirdParty
        ? 'Claude / GPT 模型'
        : rawName || '其他模型';
    const prefix = isGemini ? 'gemini' : isThirdParty ? 'claude' : 'other';
    const buckets = Array.isArray(rawGroup?.buckets) ? rawGroup.buckets : [];

    const bucket5h = buckets.find((b) => b?.window === '5h' || /5h|five\s*hour/i.test(String(b?.id || b?.name || '')));
    const bucketWeekly = buckets.find((b) => b?.window === 'weekly' || /weekly/i.test(String(b?.id || b?.name || '')));

    const bars = [];
    const resetParts = [];

    if (bucket5h) {
      const built = buildBarFromBucket(bucket5h, `${prefix}_5h`, '5 小时窗口', '5h', fetchedAt);
      if (built) {
        bars.push(built.bar);
        if (isGemini) gemini5hRem = built.bar.remainingPercent;
        if (isThirdParty) claude5hRem = built.bar.remainingPercent;
        if (built.resetMs !== null) {
          const dur = formatDurationZh(built.resetMs - fetchedAt);
          if (dur) resetParts.push(`5h 重置：${dur}后`);
        }
      }
    }

    if (bucketWeekly) {
      const built = buildBarFromBucket(bucketWeekly, `${prefix}_weekly`, '每周限额', 'weekly', fetchedAt);
      if (built) {
        bars.push(built.bar);
        if (isGemini) geminiWeeklyRem = built.bar.remainingPercent;
        if (isThirdParty) claudeWeeklyRem = built.bar.remainingPercent;
        if (built.resetMs !== null) {
          const dur = formatDurationZh(built.resetMs - fetchedAt);
          if (dur) resetParts.push(`每周重置：${dur}后`);
        }
      }
    }

    if (bars.length > 0) {
      groups.push({
        title,
        bars,
        resetText: resetParts.length > 0 ? resetParts.join(' · ') : undefined,
      });
    }
  }

  if (groups.length === 0) return null;

  const summaryParts = [];
  if (gemini5hRem !== undefined) summaryParts.push(`Gemini 5h 剩 ${gemini5hRem}%`);
  if (geminiWeeklyRem !== undefined) summaryParts.push(`每周剩 ${geminiWeeklyRem}%`);
  if (summaryParts.length === 0) {
    if (claude5hRem !== undefined) summaryParts.push(`Claude/GPT 5h 剩 ${claude5hRem}%`);
    if (claudeWeeklyRem !== undefined) summaryParts.push(`每周剩 ${claudeWeeklyRem}%`);
  }

  return {
    schemaVersion: 1,
    source: 'agy_cli',
    fetchedAt,
    lastAttemptAt: fetchedAt,
    lastErrorCode: null,
    consecutiveFailures: 0,
    nextRetryAt: null,
    platform: {
      id: 'antigravity',
      title: 'Google Antigravity',
      status: 'synced',
      isCached: false,
      lastSuccessAt: fetchedAt,
      lastAttemptAt: fetchedAt,
      summaryText: summaryParts.join(' · ') || '来自本机 agy CLI 实时额度',
      source: 'agy_cli',
      sourceLabel: '本机 agy CLI',
      groups,
    },
  };
}

export function readCachedAgyUsage() {
  try {
    const p = getAgyUsagePath();
    if (!existsSync(p)) return null;
    const info = lstatSync(p);
    if (!info.isFile() || info.size > 128 * 1024) return null;
    const parsed = JSON.parse(readFileSync(p, 'utf8'));
    if (!parsed || parsed.schemaVersion !== 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

function recordFailureMetadata(errorCode) {
  const existing = readCachedAgyUsage();
  const now = Date.now();
  const prevFailures =
    typeof existing?.consecutiveFailures === 'number' && Number.isFinite(existing.consecutiveFailures)
      ? Math.max(0, Math.floor(existing.consecutiveFailures))
      : 0;
  const consecutiveFailures = Math.min(16, prevFailures + 1);
  const nextRetryAt = now + computeFailureBackoffMs(consecutiveFailures);
  const next = existing
    ? {
        ...existing,
        lastAttemptAt: now,
        lastErrorCode: errorCode,
        consecutiveFailures,
        nextRetryAt,
      }
    : {
        schemaVersion: 1,
        source: 'agy_cli',
        fetchedAt: null,
        lastAttemptAt: now,
        lastErrorCode: errorCode,
        consecutiveFailures,
        nextRetryAt,
        platform: null,
      };
  try {
    atomicWriteJson(getAgyUsagePath(), next);
  } catch {
    // 忽略写入异常
  }
  return next;
}

export async function syncAgyUsage({ reason = 'manual', force = false } = {}) {
  const config = readLocalAgyConfig();
  if (!config.preferLocalAgyCli && reason !== 'manual') {
    return { ok: false, skipped: true, code: 'disabled' };
  }

  const cached = readCachedAgyUsage();
  const now = Date.now();
  const cooldownMs =
    reason === 'hook'
      ? HOOK_COOLDOWN_MS
      : reason === 'timer'
        ? config.refreshIntervalMinutes * 60 * 1000
        : MANUAL_COOLDOWN_MS;

  if (!force && cached?.nextRetryAt && now < cached.nextRetryAt) {
    return {
      ok: true,
      skipped: true,
      code: 'backoff',
      nextRetryAt: cached.nextRetryAt,
      cached,
    };
  }

  if (!force && reason === 'timer' && (cached?.consecutiveFailures || 0) > 0 && cached?.lastAttemptAt) {
    const timerBackoffMs = computeFailureBackoffMs(
      cached.consecutiveFailures,
      cooldownMs * 2,
      FAILURE_BACKOFF_MAX_MS
    );
    const timerNextRetryAt = cached.lastAttemptAt + timerBackoffMs;
    if (now < timerNextRetryAt) {
      return {
        ok: true,
        skipped: true,
        code: 'backoff',
        nextRetryAt: timerNextRetryAt,
        cached,
      };
    }
  }

  if (!force && cached?.lastAttemptAt && now - cached.lastAttemptAt < cooldownMs) {
    return { ok: true, skipped: true, code: 'cooldown', cached };
  }

  const agyPath = resolveTrustedAgyBinary();
  if (!agyPath) {
    recordFailureMetadata('not_installed');
    return { ok: false, code: 'not_installed' };
  }

  if (!acquireSyncLock()) {
    return { ok: true, skipped: true, code: 'busy', cached };
  }

  try {
    const { stdout } = await execFileAsync(agyPath, ['usage', '--json'], {
      timeout: EXEC_TIMEOUT_MS,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    let record = null;
    try {
      record = parseAgyUsageJson(stdout, Date.now());
    } catch {
      record = null;
    }
    if (!record) {
      const code = detectAuthErrorFromOutput(stdout) ? 'auth_required' : 'parse_failed';
      recordFailureMetadata(code);
      return { ok: false, code };
    }
    atomicWriteJson(getAgyUsagePath(), record);
    return { ok: true, code: 'synced', record };
  } catch (err) {
    const code =
      err?.killed || err?.signal === 'SIGTERM'
        ? 'timeout'
        : detectAuthErrorFromOutput(err?.stdout) || detectAuthErrorFromOutput(err?.stderr)
          ? 'auth_required'
          : 'exec_failed';
    recordFailureMetadata(code);
    return { ok: false, code };
  } finally {
    releaseSyncLock();
  }
}

export function readAgyActivity(now = Date.now()) {
  try {
    const p = getAgyActivityPath();
    if (!existsSync(p)) {
      return { isRunning: false, activeCount: 0, updatedAt: null };
    }
    const info = lstatSync(p);
    if (!info.isFile() || info.size > 64 * 1024) {
      return { isRunning: false, activeCount: 0, updatedAt: null };
    }
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    const runs = raw?.activeRuns && typeof raw.activeRuns === 'object' ? raw.activeRuns : {};
    let activeCount = 0;
    for (const entry of Object.values(runs)) {
      const lastEventAt = Number(entry?.lastEventAt || 0);
      if (lastEventAt > 0 && now - lastEventAt <= ACTIVITY_TTL_MS) {
        activeCount += 1;
      }
    }
    return {
      isRunning: activeCount > 0,
      activeCount,
      updatedAt: typeof raw?.updatedAt === 'number' ? raw.updatedAt : null,
    };
  } catch {
    return { isRunning: false, activeCount: 0, updatedAt: null };
  }
}

/**
 * 将本地 agy CLI 额度与 Chrome 扩展快照合并：
 * - preferLocalAgyCli 开启且存在有效 agy 缓存时，Antigravity 卡片优先使用本机 agy CLI，其余 6 张卡片保持 Chrome 快照；
 * - 未绑定 Chrome 快照但已有本机 agy 缓存时，也能独立展示 Antigravity 卡片；
 * - agy 不可用或未就绪时无缝兜底回 Chrome 快照。
 */
export function mergeSnapshotWithLocalAgy(chromeSnapshot, agyRecord, config) {
  const preferLocal = config?.preferLocalAgyCli !== false;
  const agyPlatform = preferLocal && agyRecord?.platform ? agyRecord.platform : null;

  if (!chromeSnapshot && !agyPlatform) {
    return null;
  }

  if (!chromeSnapshot && agyPlatform) {
    return {
      schemaVersion: 1,
      publisherId: 'local-agy-cli',
      exportedAt: agyRecord.fetchedAt || Date.now(),
      plan: {
        id: 'unknown',
        name: '仅本机 Antigravity',
        source: 'agy_cli',
      },
      progressBarMode: 'remaining',
      showUsagePace: true,
      cardOrder: ['antigravity'],
      platforms: {
        antigravity: {
          ...agyPlatform,
          source: 'agy_cli',
          sourceLabel: '本机 agy CLI',
        },
      },
      _meta: {
        hasChromeSnapshot: false,
        antigravitySource: 'agy_cli',
      },
    };
  }

  const platforms = { ...(chromeSnapshot.platforms || {}) };
  let antigravitySource = platforms.antigravity ? 'chrome' : 'none';

  if (platforms.antigravity && !platforms.antigravity.sourceLabel) {
    platforms.antigravity = {
      ...platforms.antigravity,
      source: 'chrome',
      sourceLabel: 'Chrome 快照',
    };
  }

  if (agyPlatform) {
    const isStaleError = Boolean(agyRecord?.lastErrorCode);
    const chromeAg = platforms.antigravity;
    const chromeSyncedFresh =
      chromeAg &&
      chromeAg.status === 'synced' &&
      Number(chromeAg.lastSuccessAt || 0) > Number(agyRecord?.fetchedAt || 0);
    const shouldFallbackToChrome =
      Boolean(chromeAg) &&
      (agyRecord?.lastErrorCode === 'not_installed' || (isStaleError && chromeSyncedFresh));

    if (shouldFallbackToChrome) {
      platforms.antigravity = {
        ...chromeAg,
        source: 'chrome_fallback',
        sourceLabel: 'Chrome 快照（agy 兜底）',
      };
      antigravitySource = 'chrome_fallback';
    } else {
      platforms.antigravity = {
        ...agyPlatform,
        isCached: isStaleError,
        source: 'agy_cli',
        sourceLabel: isStaleError ? '本机 agy CLI（缓存）' : '本机 agy CLI',
      };
      antigravitySource = 'agy_cli';
    }
  } else if (preferLocal && platforms.antigravity) {
    platforms.antigravity = {
      ...platforms.antigravity,
      source: 'chrome_fallback',
      sourceLabel: 'Chrome 快照（agy 兜底）',
    };
    antigravitySource = 'chrome_fallback';
  }

  const cardOrder = Array.isArray(chromeSnapshot.cardOrder) ? [...chromeSnapshot.cardOrder] : [];
  if (platforms.antigravity && !cardOrder.includes('antigravity')) {
    cardOrder.unshift('antigravity');
  }

  return {
    ...chromeSnapshot,
    cardOrder,
    platforms,
    _meta: {
      hasChromeSnapshot: true,
      antigravitySource,
    },
  };
}
