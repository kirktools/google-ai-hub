import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
// @ts-expect-error scripts/publish-cws.mjs 为纯 ESM 脚本
import { runPublish } from '../scripts/publish-cws.mjs';

const TEST_ENV = {
  CHROME_PUBLISHER_ID: 'pub-test-12345678',
  CHROME_EXTENSION_ID: 'pcikojpobkohmeahagbdimhofmcddbbg',
  CHROME_CLIENT_ID: 'client-id',
  CHROME_CLIENT_SECRET: 'client-secret',
  CHROME_REFRESH_TOKEN: 'refresh-token',
};

function makeJsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

function createMockFetch(handlers: {
  upload: () => unknown;
  fetchStatus?: () => unknown;
  publish?: () => unknown;
}) {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    if (url.includes('oauth2.googleapis.com/token')) {
      return makeJsonResponse({ access_token: 'tok' });
    }
    if (url.includes(':upload')) {
      return makeJsonResponse(handlers.upload());
    }
    if (url.includes(':fetchStatus') && handlers.fetchStatus) {
      return makeJsonResponse(handlers.fetchStatus());
    }
    if (url.includes(':publish') && handlers.publish) {
      return makeJsonResponse(handlers.publish());
    }
    throw new Error(`不应调用后续接口：${url}`);
  };
  return { fetchImpl, calls };
}

describe('publish-cws 上传状态校验', () => {
  let tempDir = '';
  let zipPath = '';

  before(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'google-ai-hub-cws-test-'));
    const manifestPath = join(tempDir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify({ manifest_version: 3, name: 'Test', version: '1.1.0' }));
    zipPath = join(tempDir, 'ext.zip');
    execFileSync('zip', ['-j', zipPath, manifestPath], { stdio: 'ignore' });
  });

  after(() => {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  it('上传返回 HTTP 200 但缺少 uploadState 时报错退出且不调用 publish', async () => {
    const { fetchImpl, calls } = createMockFetch({ upload: () => ({}) });

    await assert.rejects(
      runPublish(['--zip', zipPath, '--mode', 'publish'], {
        fetchImpl,
        sleepImpl: async () => {},
        env: TEST_ENV,
      }),
      /上传未确认成功/
    );
    assert.equal(
      calls.some((u) => u.includes(':publish')),
      false
    );
  });

  it('draft 模式下上传缺少 uploadState 同样报错退出，不误报草稿已更新', async () => {
    const { fetchImpl } = createMockFetch({ upload: () => ({}) });

    await assert.rejects(
      runPublish(['--zip', zipPath, '--mode', 'draft'], {
        fetchImpl,
        sleepImpl: async () => {},
        env: TEST_ENV,
      }),
      /上传未确认成功/
    );
  });

  it('上传返回未知 uploadState 时报错退出且不调用 publish', async () => {
    const { fetchImpl, calls } = createMockFetch({
      upload: () => ({ uploadState: 'UNEXPECTED_STATE' }),
    });

    await assert.rejects(
      runPublish(['--zip', zipPath, '--mode', 'publish'], {
        fetchImpl,
        sleepImpl: async () => {},
        env: TEST_ENV,
      }),
      /UNEXPECTED_STATE/
    );
    assert.equal(
      calls.some((u) => u.includes(':publish')),
      false
    );
  });

  it('上传返回 IN_PROGRESS 后轮询得到 SUCCEEDED 才提交 publish', async () => {
    let pollCount = 0;
    const { fetchImpl, calls } = createMockFetch({
      upload: () => ({ uploadState: 'IN_PROGRESS', crxVersion: '1.1.0' }),
      fetchStatus: () => {
        pollCount += 1;
        return { lastAsyncUploadState: pollCount === 1 ? 'IN_PROGRESS' : 'SUCCEEDED' };
      },
      publish: () => ({ state: 'PENDING_REVIEW' }),
    });

    const res = await runPublish(['--zip', zipPath, '--mode', 'publish'], {
      fetchImpl,
      sleepImpl: async () => {},
      env: TEST_ENV,
    });
    assert.equal(res.status, 'published');
    assert.equal(pollCount, 2);
    assert.equal(
      calls.some((u) => u.includes(':publish')),
      true
    );
  });

  it('draft 模式仅在上传明确 SUCCEEDED 时成功返回且不调用 publish', async () => {
    const { fetchImpl, calls } = createMockFetch({
      upload: () => ({ uploadState: 'SUCCEEDED', crxVersion: '1.1.0' }),
    });

    const res = await runPublish(['--zip', zipPath, '--mode', 'draft'], {
      fetchImpl,
      sleepImpl: async () => {},
      env: TEST_ENV,
    });
    assert.equal(res.status, 'draft');
    assert.equal(
      calls.some((u) => u.includes(':publish')),
      false
    );
  });

  it('传入自定义 env 时不读取 process.env 的 CWS_* 且不写入 process.env.GITHUB_STEP_SUMMARY', async () => {
    const hostSummaryPath = join(tempDir, 'host-summary.md');
    const injectedSummaryPath = join(tempDir, 'injected-summary.md');
    const prevEnv = {
      GITHUB_STEP_SUMMARY: process.env.GITHUB_STEP_SUMMARY,
      CWS_PUBLISH_MODE: process.env.CWS_PUBLISH_MODE,
      CWS_EXPECTED_VERSION: process.env.CWS_EXPECTED_VERSION,
      CWS_EXPECTED_SHA256: process.env.CWS_EXPECTED_SHA256,
    };

    process.env.GITHUB_STEP_SUMMARY = hostSummaryPath;
    process.env.CWS_PUBLISH_MODE = 'publish';
    process.env.CWS_EXPECTED_VERSION = '9.9.9';
    process.env.CWS_EXPECTED_SHA256 = '0'.repeat(64);

    try {
      const { fetchImpl } = createMockFetch({
        upload: () => ({ uploadState: 'SUCCEEDED', crxVersion: '1.1.0' }),
      });

      const res = await runPublish(['--zip', zipPath], {
        fetchImpl,
        sleepImpl: async () => {},
        env: {
          ...TEST_ENV,
          CWS_PUBLISH_MODE: 'draft',
          GITHUB_STEP_SUMMARY: injectedSummaryPath,
        },
      });

      assert.equal(res.status, 'draft');
      assert.equal(existsSync(hostSummaryPath), false, '不应写入宿主 process.env.GITHUB_STEP_SUMMARY');
      assert.equal(existsSync(injectedSummaryPath), true, '应写入注入 env 的 GITHUB_STEP_SUMMARY');
      assert.match(readFileSync(injectedSummaryPath, 'utf8'), /草稿已更新/);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
