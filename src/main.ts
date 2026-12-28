// The command line, as a function: cli.ts connects it to the process, the tests call it directly.
import { type FSWatcher, mkdirSync, watch, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { asyncInvariantSuite } from './async-invariants';
import { BASELINE } from './baseline';
import { diskStore, memoryStore } from './check';
import { bundled } from './compile';
import type { Solc } from './compile-core';
import { CONFIG } from './config';
import { CHAINS, compileDeployed, deployedOptions, fetchDeployed, ownFiles } from './deployed';
import { auditLive, contractsText, fetchLive } from './live';
import { settingsText } from './settings';
import { audit, RULES, type Severity } from './detectors';
import { closest, explainText, SEVERITIES } from './explain';
import { applyFixes, suggestFix } from './fixes';
import { toHtml } from './html';
import { invariantSuite } from './invariants';
import { serve } from './lsp';
import { findProjects, findRoot, isDir } from './project';
import { toCompact, toGithub, toJson, toMarkdown, toSarif, toText } from './report';
import { atLeast, auditFiles, count, type Outcome, type RunOptions, SETTINGS } from './run';
import { cacheDir, reach, solcRelease } from './solc-release';
import { findTargets } from './targets';

export interface Io {
  cwd: string;
  /** Report output. */
  out: (text: string) => unknown;
  /** Everything about the run itself. */
  err: (text: string) => unknown;
  color?: boolean;
  version?: string;
  /** Names the exact build. Without one, results are not kept between runs. */
  build?: string;
  /** Where results are kept, instead of the user's cache folder. */
  cache?: string;
  worker?: URL;
  /** Ends `--watch` and `lsp`. */
  signal?: AbortSignal;
  input?: Readable;
  output?: Writable;
}

const USAGE = `vaultlint: defensive checks for ERC-4626, ERC-7540 and confidential (fhEVM) vaults

  vaultlint                          check the Foundry or Hardhat project in this folder
  vaultlint audit [path...]          check a project, a folder, files or a pattern such as "src/**/*Vault.sol"
  vaultlint audit --address 0x… [--chain ethereum]     check a deployed contract: its verified source, the contracts it asks
                                     for its numbers, and what it is set to
  vaultlint explain <rule>           what a rule means, what it has cost, and how to fix it
  vaultlint rules                    list the rules
  vaultlint invariants …             write Foundry property tests for a vault (vaultlint invariants --help)
  vaultlint lsp                      language server on stdin and stdout, for editors

What to report
  --fail-on <severity>      exit with 1 for this severity and up: critical, high (default), medium, low, none
  --report <severity>       leave out anything below this severity
  --changed                 only files with uncommitted changes, and the files that import them
  --changed-since <ref>     the same, for everything since the branch left <ref>
  --write-baseline          accept today's findings (${BASELINE}); later runs report only new ones
  --baseline <file>, --no-baseline

How to report
  --format <format>         text (default), compact, github, json, sarif, html, markdown
  --out <file>              write the report to a file
  --sarif <file>  --html <file>  --markdown <file>     more reports from the same run
  --fix                     apply the suggested fixes to the files, then report what is left
  --watch                   check again whenever a file changes

Finding libraries (foundry.toml, remappings.txt and node_modules are read by themselves)
  --include <folder>        another folder with libraries
  --remap <prefix=path>     another remapping

For a deployed contract (--address)
  --block <number>          read the chain as it was at this block
  --rpc <url>               ask your own node instead of public ones
  --code-only               read no chain, only the source

  --jobs <n>                compilers to run side by side (default: chosen by project size and free memory)
  --no-cache                check everything again, also what did not change

Settings for a team go into ${CONFIG}: rules, severities, paths. Exit code: 0 fine, 1 findings, 2 something could not be checked.
`;

const INVARIANTS_USAGE = `vaultlint invariants: Foundry property tests for a vault

  vaultlint invariants --vault MyVault --import ../src/MyVault.sol [--decimals 18] [--max-loss-bps 100] [--out test/MyVault.t.sol]
  vaultlint invariants --async --vault MyVault --import ../src/MyVault.sol --fulfill "v.fulfillRedeem(controller, assets);" [--deploy "new MyVault(asset_, address(this))"]
`;

/** A message for the person at the keyboard; the usage text does not help with it. */
class Wrong extends Error {}

const FORMATS = ['text', 'compact', 'github', 'json', 'sarif', 'html', 'markdown'] as const;
type Format = (typeof FORMATS)[number];

const oneOf = <T extends string>(name: string, value: string, allowed: readonly T[]): T => {
  if (allowed.includes(value as T)) return value as T;
  const near = closest(value, [...allowed]);
  throw new Wrong(`--${name} ${value}: ${near ? `did you mean ${near}? It` : 'it'} has to be one of ${allowed.join(', ')}.`);
};

const AUDIT_OPTIONS = {
  include: { type: 'string', multiple: true },
  remap: { type: 'string', multiple: true },
  format: { type: 'string', default: 'text' },
  out: { type: 'string' },
  'fail-on': { type: 'string' },
  report: { type: 'string' },
  sarif: { type: 'string' },
  html: { type: 'string' },
  markdown: { type: 'string' },
  fix: { type: 'boolean', default: false },
  address: { type: 'string' },
  chain: { type: 'string', default: '1' },
  block: { type: 'string' },
  rpc: { type: 'string', multiple: true },
  'code-only': { type: 'boolean', default: false },
  changed: { type: 'boolean', default: false },
  'changed-since': { type: 'string' },
  baseline: { type: 'string' },
  'no-baseline': { type: 'boolean', default: false },
  'write-baseline': { type: 'boolean', default: false },
  watch: { type: 'boolean', default: false },
  jobs: { type: 'string' },
  'no-cache': { type: 'boolean', default: false },
} as const;

const parseAudit = (args: string[]) => parseArgs({ args, allowPositionals: true, options: AUDIT_OPTIONS });
type AuditValues = ReturnType<typeof parseAudit>['values'];

function print(o: Outcome, values: AuditValues, format: Format, io: Io): void {
  const { findings, sources } = o;
  const render = (f: Format): string => {
    if (f === 'json') return toJson(findings, o.problems);
    if (f === 'sarif') return toSarif(findings, io.version);
    if (f === 'markdown') return toMarkdown(findings, o.files);
    if (f === 'html') return toHtml({ findings, files: o.files, sources, compiler: o.compiler, version: io.version });
    if (f === 'compact') return toCompact(findings);
    const text = toText(findings, { sources, color: io.color && !values.out });
    return f === 'github' ? `${toGithub(findings)}${text}` : text;
  };
  const save = (path: string, text: string) => {
    const full = resolve(io.cwd, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  const text = render(format);
  if (values.out) save(values.out, text);
  else io.out(text.endsWith('\n') || !text ? text : `${text}\n`);
  // One compile, several reports (CI wants SARIF, a summary and a page at once).
  for (const f of ['sarif', 'html', 'markdown'] as const) if (values[f]) save(values[f], render(f));
  for (const p of o.problems)
    io.err(`\nNot checked: ${p.files.slice(0, 5).join(', ')}${p.files.length > 5 ? ` and ${p.files.length - 5} more` : ''}\n${p.message}\n`);
  if (o.notes.length) io.err(`${o.notes.join('\n')}\n`);
}

async function auditDeployed(values: AuditValues, format: Format, failOn: Severity | 'none', io: Io): Promise<number> {
  if (values.fix || values.watch || values.changed || values['changed-since'] || values['write-baseline'])
    throw new Wrong('--address checks a contract that is already deployed. There are no files to fix, watch or compare.');
  const chain = Number(CHAINS[values.chain!.toLowerCase()] ?? values.chain);
  if (!Number.isInteger(chain)) throw new Wrong(`Unknown chain "${values.chain}". Use its number, or one of: ${Object.keys(CHAINS).join(', ')}.`);
  const block = values.block === undefined ? undefined : Number(values.block);
  if (block !== undefined && !(Number.isSafeInteger(block) && block > 0)) throw new Wrong(`--block takes a block number, not "${values.block}".`);
  if (values['code-only'] && (block || values.rpc)) throw new Wrong('--code-only reads no chain, so --block and --rpc have nothing to do.');
  const source = ((url: string) => reach(url, 'the source of a deployed contract comes from there')) as typeof fetch;
  const live = values['code-only']
    ? { deployed: await fetchDeployed(values.address!, chain, source), chain: undefined, trouble: undefined }
    : await fetchLive(values.address!, chain, { block, urls: values.rpc, source });
  const { deployed } = live;
  const files = ownFiles(deployed);
  io.err(
    `${deployed.name.slice(deployed.name.lastIndexOf(':') + 1)}  ${deployed.address}${deployed.proxy ? `, behind the proxy ${deployed.proxy}` : ''}\n` +
      `solc ${deployed.compiler}, verified source from Sourcify, ${files.length} of ${Object.keys(deployed.sources).length} files are its own\n\n`,
  );
  const compiler: Solc = /^0\.[89]\./.test(deployed.compiler) ? bundled : await solcRelease(deployed.compiler);
  const result = compileDeployed(compiler, deployed);
  if (result.errors.length) throw new Wrong(`Compilation failed (${result.compiler}):\n${result.errors.join('\n')}`);
  let found = audit(result, files, deployedOptions(deployed));
  let sources: Record<string, string> = deployed.sources;
  // A chain that does not answer costs the settings, never the findings in the code.
  let { trouble } = live;
  if (live.chain)
    try {
      const compilerFor = async (version: string) => (/^0\.[89]\./.test(version) ? bundled : solcRelease(version));
      const more = await auditLive(deployed, result, { chain: live.chain, compiler: compilerFor });
      found = more.findings;
      sources = { ...more.sources, ...sources };
      io.err(`${contractsText(more.contracts)}${settingsText(more.settings)}\n`);
    } catch (e) {
      trouble = e instanceof Error ? e.message : String(e);
    }
  if (trouble) io.err(`Only the code was checked, not the contracts it asks or its settings. ${trouble}\n\n`);
  const findings = found
    .filter((f) => atLeast((values.report as Severity) ?? 'low', f.severity))
    .map((f) => {
      const fix = deployed.sources[f.file] === undefined ? undefined : suggestFix(f, deployed.sources[f.file]);
      return fix ? { ...f, fix } : f;
    });
  print({ findings, files, sources, problems: [], compiler: result.compiler, failOn, notes: [] }, values, format, io);
  return findings.some((f) => atLeast(failOn, f.severity)) ? 1 : 0;
}

/** Writes the suggested fixes into the files. */
function applyAll(o: Outcome, io: Io): number {
  let total = 0;
  for (const file of o.files) {
    const fixes = o.findings.filter((f) => f.file === file && f.fix).map((f) => f.fix!);
    if (!fixes.length) continue;
    const { source, applied } = applyFixes(o.sources[file], fixes);
    writeFileSync(resolve(io.cwd, file), source);
    total += applied;
    io.err(`Applied ${count(applied, 'fix').replace(/fixs$/, 'fixes')} to ${file}\n`);
  }
  return total;
}

/** Runs `again` after every change under `roots`, until `signal`. */
function onChange(roots: string[], again: () => Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((done) => {
    let timer: NodeJS.Timeout | undefined;
    let busy = Promise.resolve();
    const watchers: FSWatcher[] = roots.map((root) =>
      watch(root, { recursive: true }, (_, name) => {
        const file = String(name ?? '');
        if (!(file.endsWith('.sol') || SETTINGS.test(file)) || /(^|[\\/])(out|artifacts|cache)[\\/]/.test(file)) return;
        clearTimeout(timer);
        // Editors write a file in several steps.
        timer = setTimeout(() => {
          busy = busy.then(again);
        }, 120);
      }),
    );
    const stop = () => {
      clearTimeout(timer);
      for (const w of watchers) w.close();
      busy.then(done);
    };
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

async function auditCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseAudit(args);
  const format = oneOf('format', values.format!, FORMATS);
  const failOn = values['fail-on'] === undefined ? undefined : oneOf('fail-on', values['fail-on'], [...SEVERITIES, 'none']);
  if (values.report !== undefined) oneOf('report', values.report, SEVERITIES);
  if (values.jobs !== undefined && !/^[1-9]\d?$/.test(values.jobs)) throw new Wrong(`--jobs ${values.jobs}: it has to be a number from 1 to 99.`);
  if (values.address) {
    if (positionals.length) throw new Wrong('Give either --address or files, not both.');
    return auditDeployed(values, format, failOn ?? 'high', io);
  }
  if (values.address === '') throw new Wrong('--address needs an address (0x and 40 hexadecimal digits).');
  for (const only of ['block', 'rpc', 'code-only'] as const) if (values[only]) throw new Wrong(`--${only} belongs to --address.`);

  const targets = () => findTargets(positionals, io.cwd, values.remap);
  const keeps = !values['no-cache'] && !!io.build;
  const store = keeps ? diskStore(join(io.cache ?? cacheDir(), 'results')) : values.watch ? memoryStore() : undefined;
  const options: RunOptions = {
    cwd: io.cwd,
    include: values.include,
    store,
    build: io.build,
    jobs: values.jobs === undefined ? undefined : Number(values.jobs),
    worker: io.worker,
    since: values['changed-since'] ?? (values.changed ? 'HEAD' : undefined),
    report: values.report as Severity | undefined,
    baseline: values.baseline,
    noBaseline: values['no-baseline'],
    writeBaseline: values['write-baseline'],
  };
  const once = async (): Promise<number> => {
    let o = await auditFiles(targets(), options);
    if (values.fix && applyAll(o, io)) {
      const before = o.problems.length;
      o = await auditFiles(targets(), options);
      if (o.problems.length > before) io.err('The fixed files no longer compile. The compiler says why below; git shows what was changed.\n');
    }
    print(o, values, format, io);
    if (o.problems.length) return 2;
    return o.findings.some((f) => atLeast(failOn ?? o.failOn, f.severity)) ? 1 : 0;
  };
  if (!values.watch) return once();

  const attempt = async () => {
    try {
      await once();
    } catch (e) {
      io.err(`${(e as Error).message}\n`);
    }
    io.err('Waiting for changes. Ctrl+C stops.\n');
  };
  const roots = targets().map((t) => t.project.root);
  await attempt();
  await onChange(
    roots,
    async () => {
      io.err('\nChecking again.\n');
      await attempt();
    },
    io.signal,
  );
  return 0;
}

function invariantsCommand(args: string[], io: Io): number {
  const { values } = parseArgs({
    args,
    options: {
      vault: { type: 'string' },
      import: { type: 'string' },
      decimals: { type: 'string', default: '18' },
      'max-loss-bps': { type: 'string', default: '100' },
      out: { type: 'string' },
      async: { type: 'boolean', default: false },
      deploy: { type: 'string' },
      fulfill: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    io.out(INVARIANTS_USAGE);
    return 0;
  }
  if (!values.vault || !values.import) {
    io.err(INVARIANTS_USAGE);
    return 2;
  }
  const suite = values.async
    ? asyncInvariantSuite({
        vault: values.vault,
        importPath: values.import,
        deploy: values.deploy,
        fulfill: values.fulfill,
        assetDecimals: Number(values.decimals),
      })
    : invariantSuite({
        vault: values.vault,
        importPath: values.import,
        assetDecimals: Number(values.decimals),
        maxLossBps: Number(values['max-loss-bps']),
      });
  if (values.out) {
    const path = resolve(io.cwd, values.out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, suite);
    io.err(`Wrote ${values.out}\n`);
  } else io.out(suite);
  return 0;
}

const COMMANDS = ['audit', 'explain', 'rules', 'invariants', 'lsp', 'help'];

async function run(argv: string[], io: Io): Promise<number> {
  const [command, ...rest] = argv;
  if (command === '--version' || command === '-v') {
    io.out(`${io.version ?? 'dev'}\n`);
    return 0;
  }
  if (command === '--help' || command === '-h' || command === 'help' || (command === 'audit' && rest.some((a) => a === '--help' || a === '-h'))) {
    io.out(USAGE);
    return 0;
  }
  if (command === 'audit') return auditCommand(rest, io);
  if (command === 'rules') {
    for (const r of RULES) io.out(`${r.id.padEnd(24)} ${r.severity.padEnd(8)} ${r.title}\n`);
    return 0;
  }
  if (command === 'explain') {
    if (!rest.length) throw new Wrong('Which rule? For example: vaultlint explain 4626-AUTH. vaultlint rules lists them all.');
    for (const id of rest) {
      const text = explainText(id);
      const near = closest(id);
      if (!text) throw new Wrong(`There is no rule "${id}".${near ? ` Did you mean ${near}?` : ' vaultlint rules lists them all.'}`);
      io.out(text);
    }
    return 0;
  }
  if (command === 'invariants') return invariantsCommand(rest, io);
  if (command === 'lsp') return serve({ input: io.input!, output: io.output!, version: io.version, signal: io.signal, log: io.err });
  if (command === undefined) {
    const root = findRoot(io.cwd);
    if ((root && findProjects(root, 0).length) || findProjects(io.cwd).length) return auditCommand([], io);
    io.out(USAGE);
    return 0;
  }
  // `vaultlint src/Vault.sol` and `vaultlint --changed` can only mean one thing.
  if (command.startsWith('-') || /\.sol$|[\\/*]/.test(command) || isDir(resolve(io.cwd, command))) return auditCommand(argv, io);
  const near = closest(command, COMMANDS);
  throw new Wrong(`There is no command "${command}".${near ? ` Did you mean vaultlint ${near}?` : ''} vaultlint --help lists them.`);
}

/** Exit code: 0 nothing at or above the threshold, 1 findings, 2 something could not be checked. */
export async function main(argv: string[], io: Io): Promise<number> {
  try {
    return await run(argv, io);
  } catch (e) {
    io.err(`${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
}
