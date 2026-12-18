import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { computeExponentialBackoffMs } from '../src/shared/utils';
import { checkForUpdate } from '../src/shared/updateCheck';
import {
  computeFailureBackoffMs,
  FAILURE_BACKOFF_BASE_MS,
  FAILURE_BACKOFF_MAX_MS,
  syncAgyUsage,
} from '../agy-plugin/agy-usage.mjs';
import { createUpdateChecker } from '../agy-plugin/update-check.mjs';

const REPO_ROOT = resolve(process.cwd());

function setNavigatorOnline(online: boolean): () => void {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: online },
  });
  return () => {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, 'navigator', prevDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }
  };
}

describe('指数退避计算', () => {
  it('computeExponentialBackoffMs 按 2^(n-1) 递增并在上限封顶', () => {
    assert.equal(computeExponentialBackoffMs(0, 5_000, 60_000), 0);
    assert.equal(computeExponentialBackoffMs(-1, 5_000, 60_000), 0);
    assert.equal(computeExponentialBackoffMs(1, 5_000, 60_000), 5_000);
    assert.equal(computeExponentialBackoffMs(2, 5_000, 60_000), 10_000);
    assert.equal(computeExponentialBackoffMs(3, 5_000, 60_000), 20_000);
    assert.equal(computeExponentialBackoffMs(4, 5_000, 60_000), 40_000);
    assert.equal(computeExponentialBackoffMs(5, 5_000, 60_000), 60_000);
    assert.equal(computeExponentialBackoffMs(20, 5_000, 60_000), 60_000);
  });

  it('agy-usage computeFailureBackoffMs 从 5 分钟指数递增至 4 小时上限', () => {
    assert.equal(computeFailureBackoffMs(0), 0);
    assert.equal(computeFailureBackoffMs(1), FAILURE_BACKOFF_BASE_MS);
    assert.equal(computeFailureBackoffMs(2), FAILURE_BACKOFF_BASE_MS * 2);
    assert.equal(computeFailureBackoffMs(3), FAILURE_BACKOFF_BASE_MS * 4);
    assert.equal(computeFailureBackoffMs(10), FAILURE_BACKOFF_MAX_MS);
  });
});

describe('Chrome 扩展更新检查断网与指数退避', () => {
  const store: Record<string, unknown> = {};

  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k];
    (globalThis as Record<string, unknown>).chrome = {
      storage: {
        local: {
          async get(key: string) {
            return { [key]: store[key] === undefined ? undefined : structuredClone(store[key]) };
          },
          async set(items: Record<string, unknown>) {
            for (const [k, v] of Object.entries(items)) {
              store[k] = structuredClone(v);
            }
          },
        },
      },
      runtime: {
        id: 'dev-local-extension-id',
        getManifest: () => ({ version: '1.2.1' }),
      },
    };
  });

  it('断网时跳过网络请求并写入退避时间，退避期内再次调用不触发 fetch', async () => {
    let fetchCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('network down');
    }) as typeof fetch;

    const restoreOnline = setNavigatorOnline(false);
    try {
      const first = await checkForUpdate(false);
      assert.equal(first, null);
      assert.equal(fetchCalls, 0);

      // 恢复在线但仍在退避期内，非强制检查不应发起请求
      restoreOnline();
      const restoreOnlineTrue = setNavigatorOnline(true);
      try {
        const second = await checkForUpdate(false);
        assert.equal(second, null);
        assert.equal(fetchCalls, 0);
      } finally {
        restoreOnlineTrue();
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('在线但请求失败后进入指数退避，强制检查成功后清空退避状态', async () => {
    let fetchCalls = 0;
    let shouldFail = true;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      if (shouldFail) {
        throw new Error('ECONNREFUSED');
      }
      return new Response(
        JSON.stringify({
          manifestVersion: 1,
          chrome: {
            version: '1.3.0',
            releaseUrl: 'https://github.com/kirktools/google-ai-hub/releases/tag/v1.3.0',
            downloadUrl:
              'https://github.com/kirktools/google-ai-hub/releases/download/v1.3.0/google-ai-hub-chrome.zip',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const restoreOnline = setNavigatorOnline(true);
    try {
      const first = await checkForUpdate(false);
      assert.equal(first, null);
      const callsAfterFirstFail = fetchCalls;
      assert.ok(callsAfterFirstFail >= 1);

      // 退避期内再次非强制检查，不应再发请求
      const duringBackoff = await checkForUpdate(false);
      assert.equal(duringBackoff, null);
      assert.equal(fetchCalls, callsAfterFirstFail);

      // 网络恢复后用户手动强制检查应绕过退避并成功重置
      shouldFail = false;
      const forced = await checkForUpdate(true);
      assert.ok(forced);
      assert.equal(forced.latestVersion, '1.3.0');
      assert.equal(forced.hasUpdate, true);
    } finally {
      restoreOnline();
      globalThis.fetch = origFetch;
    }
  });
});

describe('AGY 插件指数退避与关闭清理', () => {
  it('agy-usage 在退避期内跳过非强制同步并返回 backoff', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'google-ai-hub-agy-backoff-'));
    const prevDir = process.env.GOOGLE_AI_HUB_DATA_DIR;
    process.env.GOOGLE_AI_HUB_DATA_DIR = tmpDir;
    try {
      const now = Date.now();
      writeFileSync(
        join(tmpDir, 'agy-usage.json'),
        JSON.stringify({
          schemaVersion: 1,
          source: 'agy_cli',
          fetchedAt: null,
          lastAttemptAt: now - 10 * 60 * 1000,
          lastErrorCode: 'exec_failed',
          consecutiveFailures: 2,
          nextRetryAt: now + 10 * 60 * 1000,
          platform: null,
        })
      );

      const res = await syncAgyUsage({ reason: 'hook', force: false });
      assert.equal(res.ok, true);
      assert.equal(res.skipped, true);
      assert.equal(res.code, 'backoff');
    } finally {
      if (prevDir === undefined) delete process.env.GOOGLE_AI_HUB_DATA_DIR;
      else process.env.GOOGLE_AI_HUB_DATA_DIR = prevDir;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('agy-plugin update-check 失败后进入退避期，不再重复请求', async () => {
    let fetchCalls = 0;
    let shouldFail = true;
    const check = createUpdateChecker('0.3.1', async () => {
      fetchCalls += 1;
      if (shouldFail) throw new Error('offline');
      return {
        ok: true,
        json: async () => ({
          manifestVersion: 1,
          agyPlugin: {
            version: '0.3.2',
            tag: 'agy-v0.3.2',
            releaseUrl: 'https://github.com/kirktools/google-ai-hub/releases/tag/agy-v0.3.2',
          },
        }),
      };
    });

    const first = await check(false);
    assert.equal(first.status, 'error');
    assert.equal(fetchCalls, 1);

    // 退避期内再次非强制检查，跳过 fetch
    const second = await check(false);
    assert.equal(second.status, 'error');
    assert.equal(fetchCalls, 1);

    // 强制检查绕过退避并重置
    shouldFail = false;
    const third = await check(true);
    assert.equal(third.status, 'available');
    assert.equal(third.version, '0.3.2');
    assert.equal(fetchCalls, 2);
  });

  it('agy-plugin server.mjs 在 stdin 关闭（插件关闭）后立即停止轮询并退出', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'google-ai-hub-server-exit-'));
    try {
      const child = spawn(process.execPath, [join(REPO_ROOT, 'agy-plugin', 'server.mjs')], {
        env: {
          ...process.env,
          GOOGLE_AI_HUB_DATA_DIR: tmpDir,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
        const timeout = setTimeout(() => {
          child.kill('SIGKILL');
          rejectExit(new Error('server.mjs did not exit after stdin closed'));
        }, 3000);
        child.once('exit', (code) => {
          clearTimeout(timeout);
          resolveExit(code);
        });
        child.stdin.end();
      });

      assert.equal(exitCode, 0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('agy-plugin update-check 并发共享同一失败请求时只累加一次退避计数', async () => {
    const origNow = Date.now;
    let fakeNow = 1_700_000_000_000;
    Date.now = () => fakeNow;

    let fetchCalls = 0;
    const check = createUpdateChecker('0.3.1', async () => {
      fetchCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      throw new Error('offline');
    });

    try {
      const [r1, r2, r3] = await Promise.all([check(false), check(false), check(false)]);
      assert.equal(r1.status, 'error');
      assert.equal(r2.status, 'error');
      assert.equal(r3.status, 'error');
      assert.equal(fetchCalls, 1);

      // 若只累加了 1 次，退避应为 5 分钟（若累加 3 次则会变成 20 分钟）
      fakeNow += 6 * 60 * 1000;
      const after5m = await check(false);
      assert.equal(after5m.status, 'error');
      assert.equal(fetchCalls, 2);
    } finally {
      Date.now = origNow;
    }
  });

  it('agy-plugin server.mjs 在 stdin 立即关闭前会等待在途 JSON-RPC 请求写出响应', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'google-ai-hub-server-drain-'));
    try {
      const child = spawn(process.execPath, [join(REPO_ROOT, 'agy-plugin', 'server.mjs')], {
        env: {
          ...process.env,
          GOOGLE_AI_HUB_DATA_DIR: tmpDir,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });

      const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
        const timeout = setTimeout(() => {
          child.kill('SIGKILL');
          rejectExit(new Error('server.mjs did not exit after draining in-flight request'));
        }, 3000);
        child.once('exit', (code) => {
          clearTimeout(timeout);
          resolveExit(code);
        });
        child.stdin.write(
          JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'tools/list', params: {} }) + '\n'
        );
        child.stdin.end();
      });

      assert.equal(exitCode, 0);
      const line = stdout.trim().split('\n').find(Boolean);
      assert.ok(line, 'expected JSON-RPC response before process exit');
      const parsed = JSON.parse(line);
      assert.equal(parsed.id, 42);
      assert.ok(Array.isArray(parsed.result?.tools));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Chrome 扩展强制更新检查失败仅写入一次退避存储', () => {
  it('force === true 且远端返回 500 (!fetched) 时只写入一次 chrome.storage.local', async () => {
    const store: Record<string, unknown> = {};
    let setCalls = 0;
    (globalThis as Record<string, unknown>).chrome = {
      storage: {
        local: {
          async get(key: string) {
            return { [key]: store[key] === undefined ? undefined : structuredClone(store[key]) };
          },
          async set(items: Record<string, unknown>) {
            setCalls += 1;
            for (const [k, v] of Object.entries(items)) {
              store[k] = structuredClone(v);
            }
          },
        },
      },
      runtime: {
        id: 'dev-local-extension-id',
        getManifest: () => ({ version: '1.2.1' }),
      },
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('error', { status: 503 })) as typeof fetch;
    const restoreOnline = setNavigatorOnline(true);

    try {
      await assert.rejects(() => checkForUpdate(true), /UPDATE_SOURCE_UNAVAILABLE/);
      assert.equal(setCalls, 1);
    } finally {
      restoreOnline();
      globalThis.fetch = origFetch;
    }
  });
});
