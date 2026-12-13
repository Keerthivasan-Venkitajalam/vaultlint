import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compile } from '../src/compile';
import { audit, type Finding } from '../src/detectors';

// Runs the worker exactly as built into build/playground.html, outside a browser.
const SHIM = `const { parentPort } = require('node:worker_threads');
globalThis.postMessage = (m) => parentPort.postMessage(m);
globalThis.addEventListener = (type, f) => parentPort.on(type, (data) => f({ data }));`;
let page: string;
let worker: Worker;
const next = () => new Promise<any>((resolve, reject) => worker.once('message', resolve).once('error', reject));

beforeAll(async () => {
  execFileSync(process.execPath, ['scripts/build-playground.mjs']);
  page = readFileSync('build/playground.html', 'utf8');
  const code = [...page.matchAll(/<script type="text\/worker">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  expect(code).toHaveLength(2);
  worker = new Worker([SHIM, ...code].join('\n'), { eval: true });
  expect(await next()).toMatchObject({ kind: 'ready', compiler: expect.stringMatching(/^0\.8\./) });
}, 120_000);
afterAll(() => worker?.terminate());

const check = (source: string) => {
  const answer = next();
  worker.postMessage({ id: 1, source });
  return answer;
};

describe('playground', () => {
  it('is one page that loads nothing and stays under common size limits', () => {
    expect(page).not.toMatch(/<script[^>]+src=|<link[^>]+href=|@import|url\(["']?https?:/);
    expect(page.length).toBeLessThan(12 * 1024 * 1024);
  });

  it('finds what the command line finds', async () => {
    const bare = ({ file: _f, fix: _x, ...rest }: Finding) => rest;
    for (const file of ['fixtures/PlainVaults.sol', 'fixtures/AsyncVaults.sol', 'fixtures/ConfidentialVaultFlawed.sol', 'fixtures/ConfidentialVaultSafe.sol']) {
      const { findings, errors } = await check(readFileSync(file, 'utf8'));
      expect(errors).toEqual([]);
      expect(findings.map(bare)).toEqual(audit(compile([file]), [file]).map(bare));
    }
  });

  it('offers fixes, reports compiler errors and names imports it does not have', async () => {
    expect((await check(readFileSync('fixtures/PlainVaults.sol', 'utf8'))).findings.filter((f: Finding) => f.fix)).toHaveLength(2);
    expect((await check('contract A { uint x = "no"; }')).errors[0]).toContain('TypeError');
    expect((await check('import "./Other.sol";')).errors[0]).toContain('"Other.sol" is not in the playground');
  });
});
