// The playground's engine: the real Solidity compiler (solc, WebAssembly) and vaultlint's
// rules in a Web Worker, so typing never waits for a compile. The build puts solc's own
// script in front of this one, which leaves its `Module` in scope.
import wrapper from 'solc/wrapper';
import { compileSources, type Solc } from '../src/compile-core';
import { audit, type Finding } from '../src/detectors';
import { suggestFix } from '../src/fixes';

declare const Module: unknown;
/** OpenZeppelin and fhEVM sources: gzipped JSON { path: text }, base64. Filled in by the build. */
declare const LIBRARIES: string;

export interface Request {
  id: number;
  source: string;
}
export type Response =
  | { kind: 'ready'; compiler: string; libraries: number }
  | { kind: 'result'; id: number; findings: Finding[]; errors: string[]; compiler: string; ms: number }
  | { kind: 'failed'; message: string };

export const FILE = 'Vault.sol';
const post = (m: Response) => (postMessage as (m: Response) => void)(m);

async function inflate(b64: string): Promise<Record<string, string>> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new globalThis.Response(stream).text());
}

async function start() {
  const libraries = await inflate(LIBRARIES);
  const solc = (wrapper as (m: unknown) => Solc)(Module);
  post({ kind: 'ready', compiler: solc.version(), libraries: Object.keys(libraries).length });
  addEventListener('message', ({ data }: MessageEvent<Request>) => {
    const started = performance.now();
    try {
      const result = compileSources(solc, { [FILE]: data.source }, (path) =>
        libraries[path] === undefined
          ? { error: `"${path}" is not in the playground. It has @openzeppelin/contracts and @fhevm/solidity.` }
          : { contents: libraries[path] },
      );
      const findings = result.errors.length ? [] : audit(result, [FILE]);
      for (const f of findings) {
        const fix = suggestFix(f, data.source);
        if (fix) f.fix = fix;
      }
      post({ kind: 'result', id: data.id, findings, errors: result.errors, compiler: result.compiler, ms: Math.round(performance.now() - started) });
    } catch (e) {
      post({ kind: 'result', id: data.id, findings: [], errors: [e instanceof Error ? e.message : String(e)], compiler: solc.version(), ms: 0 });
    }
  });
}
start().catch((e) => post({ kind: 'failed', message: e instanceof Error ? e.message : String(e) }));
