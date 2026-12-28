import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { type Job, runJob } from './check';
import { main } from './main';

declare const __VERSION__: string | undefined;
declare const __BUILD__: string | undefined;

if (!isMainThread && workerData?.vaultlint) {
  // This same file, started by check.ts to compile a part of a large project.
  parentPort!.postMessage(await runJob(workerData.vaultlint as Job));
} else {
  const build = typeof __BUILD__ === 'string' ? __BUILD__ : undefined;
  // `vaultlint audit | head` closes the pipe early.
  process.stdout.on('error', (e: NodeJS.ErrnoException) => process.exit(e.code === 'EPIPE' ? 0 : 2));
  process.exitCode = await main(process.argv.slice(2), {
    cwd: process.cwd(),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    color: (process.stdout.isTTY && !process.env.NO_COLOR) || !!process.env.FORCE_COLOR,
    version: typeof __VERSION__ === 'string' ? __VERSION__ : undefined,
    build,
    worker: build ? new URL(import.meta.url) : undefined,
    // Only the language server reads it.
    get input() {
      return process.stdin;
    },
    output: process.stdout,
  });
}
