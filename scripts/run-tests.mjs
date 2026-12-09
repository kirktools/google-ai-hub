import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { build } from 'vite';

const rootDir = resolve(import.meta.dirname, '..');
const testsDir = join(rootDir, 'tests');

const testFiles = readdirSync(testsDir)
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .map((name) => join(testsDir, name));

if (testFiles.length === 0) {
  console.error('未找到 tests/*.test.ts 测试文件');
  process.exit(1);
}

const outDir = mkdtempSync(join(tmpdir(), 'google-ai-hub-tests-'));

try {
  const input = Object.fromEntries(
    testFiles.map((file) => [basename(file, '.ts'), file])
  );

  await build({
    root: rootDir,
    configFile: false,
    logLevel: 'silent',
    build: {
      ssr: true,
      outDir,
      emptyOutDir: true,
      target: 'node22',
      rollupOptions: {
        input,
        output: {
          format: 'es',
          entryFileNames: '[name].mjs',
        },
      },
    },
  });

  const builtFiles = Object.keys(input).map((name) => join(outDir, `${name}.mjs`));
  const result = spawnSync(process.execPath, ['--test', ...builtFiles], {
    cwd: rootDir,
    stdio: 'inherit',
  });

  process.exit(result.status ?? 1);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
