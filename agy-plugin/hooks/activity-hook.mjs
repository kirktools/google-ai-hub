import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIVITY_TTL_MS,
  HOOK_COOLDOWN_MS,
  atomicWriteJson,
  getAgyActivityPath,
  readCachedAgyUsage,
  readLocalAgyConfig,
} from '../agy-usage.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = resolve(__dirname, 'sync-worker.mjs');

function readStdin(timeoutMs = 1500) {
  return new Promise((resolveStdin) => {
    let data = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolveStdin(data);
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      finish();
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      finish();
    });
  });
}

function readRawActivity() {
  try {
    const p = getAgyActivityPath();
    if (!existsSync(p)) return {};
    const parsed = JSON.parse(readFileSync(p, 'utf8'));
    return parsed?.activeRuns && typeof parsed.activeRuns === 'object' ? parsed.activeRuns : {};
  } catch {
    return {};
  }
}

const ACTIVITY_HEARTBEAT_MIN_WRITE_MS = 30 * 1000;

function updateActivity(conversationId, eventName) {
  const now = Date.now();
  const prev = readRawActivity();
  const nextRuns = {};
  let prunedAny = false;

  for (const [id, entry] of Object.entries(prev)) {
    const lastEventAt = Number(entry?.lastEventAt || 0);
    if (lastEventAt > 0 && now - lastEventAt <= ACTIVITY_TTL_MS) {
      nextRuns[id] = entry;
    } else {
      prunedAny = true;
    }
  }

  if (eventName === 'Stop') {
    const existed = Object.prototype.hasOwnProperty.call(nextRuns, conversationId);
    if (!existed && !prunedAny) {
      return;
    }
    delete nextRuns[conversationId];
  } else if (eventName === 'PreInvocation' || eventName === 'PostToolUse' || eventName === 'SessionStart') {
    const existing = nextRuns[conversationId];
    const lastEventAt = Number(existing?.lastEventAt || 0);
    // 同一活跃会话在 30 秒内重复续期时跳过写盘（TTL 为 10 分钟），减少磁盘 I/O 与菜单栏唤醒
    if (existing && !prunedAny && now - lastEventAt < ACTIVITY_HEARTBEAT_MIN_WRITE_MS) {
      return;
    }
    nextRuns[conversationId] = {
      startedAt: Number(existing?.startedAt || now),
      lastEventAt: now,
      event: eventName,
    };
  } else {
    return;
  }

  atomicWriteJson(getAgyActivityPath(), {
    schemaVersion: 1,
    updatedAt: now,
    activeRuns: nextRuns,
  });
}

function triggerDetachedSyncIfDue() {
  const config = readLocalAgyConfig();
  if (!config.preferLocalAgyCli) return;

  const cached = readCachedAgyUsage();
  const now = Date.now();
  if (cached?.nextRetryAt && now < cached.nextRetryAt) {
    return;
  }
  if (cached?.lastAttemptAt && now - cached.lastAttemptAt < HOOK_COOLDOWN_MS) {
    return;
  }

  try {
    const child = spawn(process.execPath, [WORKER_PATH], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch {
    // 忽略后台拉起失败，绝不阻塞主对话
  }
}

async function main() {
  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const eventName = typeof payload?.hookEventName === 'string' ? payload.hookEventName : '';
    const rawConvId = typeof payload?.conversationId === 'string' ? payload.conversationId.trim() : '';
    // 仅使用不透明会话 ID，绝不存储用户输入、工作区路径或日志路径
    const conversationId = rawConvId.slice(0, 80) || 'default';

    if (eventName) {
      updateActivity(conversationId, eventName);
    }
    if (eventName === 'Stop') {
      triggerDetachedSyncIfDue();
    }
  } catch {
    // 钩子异常时静默放行，避免影响 Agent 正常执行
  }

  process.stdout.write('{}\n');
}

void main();
