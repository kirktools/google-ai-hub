import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const site = resolve(import.meta.dirname, '../site');
const marker = 'deploy-fingerprint.json';
const hash = createHash('sha256');

function addFiles(relativeDir = '') {
  const directory = join(site, relativeDir);
  for (const name of readdirSync(directory).sort()) {
    const path = relativeDir ? `${relativeDir}/${name}` : name;
    if (path === marker) continue;
    const file = join(site, path);
    const entry = lstatSync(file);
    if (entry.isDirectory()) {
      addFiles(path);
    } else if (entry.isFile()) {
      const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
      hash.update(`${JSON.stringify([path, digest])}\n`);
    } else {
      throw new Error(`官网目录包含无法打包的文件：${path}`);
    }
  }
}

addFiles();
const sha256 = hash.digest('hex');
writeFileSync(join(site, marker), `${JSON.stringify({ sha256 })}\n`);
console.log(sha256);
