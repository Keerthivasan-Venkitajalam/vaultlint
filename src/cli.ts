import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { bundled, compile } from './compile';
import type { Solc } from './compile-core';
import { CHAINS, compileDeployed, fetchDeployed, deployedOptions, ownFiles } from './deployed';
import { solcRelease } from './solc-release';
import { audit, RULES, type Severity } from './detectors';
import { applyFixes, suggestFix } from './fixes';
import { asyncInvariantSuite } from './async-invariants';
import { invariantSuite } from './invariants';
import { toHtml } from './html';
import { toJson, toMarkdown, toSarif, toText } from './report';

const USAGE = `vaultlint: defensive checks for confidential (fhEVM) and ERC-4626 vaults

  vaultlint audit --address 0x… [--chain ethereum]     check a deployed contract, from its verified source
  vaultlint audit <file.sol>... [--include node_modules] [--remap prefix=path]
                  [--format text|json|sarif|html|markdown] [--out report] [--fail-on high]
                  [--sarif file] [--html file] [--markdown file]   (extra reports from the same run)
                  [--fix]   apply the suggested fixes to the files, then report what is left
  vaultlint invariants --vault MyVault --import ../src/MyVault.sol [--decimals 18] [--max-loss-bps 100] [--out test/MyVault.t.sol]
  vaultlint invariants --async --vault MyVault --import ../src/MyVault.sol --fulfill "v.fulfillRedeem(controller, assets);" [--deploy "new MyVault(asset_, address(this))"]
  vaultlint rules
  vaultlint --version
`;

declare const __VERSION__: string | undefined;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === '--version' || command === '-v') {
    console.log(typeof __VERSION__ === 'string' ? __VERSION__ : 'dev');
    return 0;
  }
  if (command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE);
    return 0;
  }
  if (command === 'rules') {
    for (const r of RULES) console.log(`${r.id.padEnd(24)} ${r.severity.padEnd(8)} ${r.title}`);
    return 0;
  }
  if (command === 'audit') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        include: { type: 'string', multiple: true, default: ['node_modules', 'lib'] },
        remap: { type: 'string', multiple: true, default: [] },
        format: { type: 'string', default: 'text' },
        out: { type: 'string' },
        'fail-on': { type: 'string', default: 'high' },
        sarif: { type: 'string' },
        html: { type: 'string' },
        markdown: { type: 'string' },
        fix: { type: 'boolean', default: false },
        address: { type: 'string' },
        chain: { type: 'string', default: '1' },
      },
    });
    if (!values.address === !positionals.length) {
      console.error(USAGE);
      return 2;
    }
    const remappings = Object.fromEntries(values.remap!.map((r) => r.split('=') as [string, string]));
    if (values.address && values.fix) {
      console.error('--fix changes files on disk; a deployed contract has none.');
      return 2;
    }
    const chain = Number(CHAINS[values.chain!.toLowerCase()] ?? values.chain);
    if (!Number.isInteger(chain)) {
      console.error(`Unknown chain "${values.chain}". Use its number, or one of: ${Object.keys(CHAINS).join(', ')}.`);
      return 2;
    }
    const deployed = values.address ? await fetchDeployed(values.address, chain) : undefined;
    const keys = deployed ? ownFiles(deployed) : positionals.map((p) => relative(process.cwd(), resolve(p)).split(sep).join('/'));
    let compiler: Solc = bundled;
    if (deployed) {
      const lines = [
        `${deployed.name.slice(deployed.name.lastIndexOf(':') + 1)}  ${deployed.address}${deployed.proxy ? `, behind the proxy ${deployed.proxy}` : ''}`,
        `solc ${deployed.compiler}, verified source from Sourcify, ${keys.length} of ${Object.keys(deployed.sources).length} files are its own`,
      ];
      console.error(`${lines.join('\n')}\n`);
      if (!/^0\.[89]\./.test(deployed.compiler)) compiler = await solcRelease(deployed.compiler);
    }
    const run = () => {
      const result = deployed ? compileDeployed(compiler, deployed) : compile(positionals, { includePaths: values.include, remappings });
      const sources: Record<string, string> = deployed ? deployed.sources : Object.fromEntries(keys.map((k, i) => [k, readFileSync(positionals[i], 'utf8')]));
      if (result.errors.length) return { result, findings: [], sources };
      const findings = audit(result, keys, deployed && deployedOptions(deployed));
      for (const f of findings) {
        const fix = sources[f.file] === undefined ? undefined : suggestFix(f, sources[f.file]);
        if (fix) f.fix = fix;
      }
      return { result, findings, sources };
    };
    let { result, findings, sources } = run();
    if (result.errors.length) {
      console.error(`Compilation failed (${result.compiler}):\n${result.errors.join('\n')}`);
      return 2;
    }
    if (values.fix) {
      let total = 0;
      keys.forEach((k, i) => {
        const fixes = findings.filter((f) => f.file === k && f.fix).map((f) => f.fix!);
        if (!fixes.length) return;
        const { source, applied } = applyFixes(sources[k], fixes);
        writeFileSync(positionals[i], source);
        total += applied;
        console.error(`Applied ${applied} fix${applied === 1 ? '' : 'es'} to ${k}`);
      });
      if (total) {
        ({ result, findings, sources } = run());
        if (result.errors.length) {
          console.error(`The fixed files no longer compile (${result.compiler}):\n${result.errors.join('\n')}`);
          return 2;
        }
      }
    }
    const version = typeof __VERSION__ === 'string' ? __VERSION__ : undefined;
    const render = (format: string | undefined) =>
      format === 'json'
        ? toJson(findings)
        : format === 'sarif'
          ? toSarif(findings, version)
          : format === 'markdown'
            ? toMarkdown(findings, keys)
            : format === 'html'
              ? toHtml({
                  findings,
                  files: keys,
                  sources,
                  compiler: result.compiler,
                  version,
                })
              : toText(findings);
    const out = render(values.format);
    if (values.out) writeFileSync(values.out, out);
    else process.stdout.write(out);
    // One compile, several reports (CI wants SARIF, a summary and a page at once).
    for (const format of ['sarif', 'html', 'markdown'] as const) {
      const path = values[format];
      if (path) writeFileSync(path, render(format));
    }
    const order: Severity[] = ['critical', 'high', 'medium', 'low'];
    const threshold = order.indexOf(values['fail-on'] as Severity);
    return threshold >= 0 && findings.some((f) => order.indexOf(f.severity) <= threshold) ? 1 : 0;
  }
  if (command === 'invariants') {
    const { values } = parseArgs({
      args: rest,
      options: {
        vault: { type: 'string' },
        import: { type: 'string' },
        decimals: { type: 'string', default: '18' },
        'max-loss-bps': { type: 'string', default: '100' },
        out: { type: 'string' },
        async: { type: 'boolean', default: false },
        deploy: { type: 'string' },
        fulfill: { type: 'string' },
      },
    });
    if (!values.vault || !values.import) {
      console.error(USAGE);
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
      mkdirSync(dirname(values.out), { recursive: true });
      writeFileSync(values.out, suite);
      console.error(`Wrote ${values.out}`);
    } else process.stdout.write(suite);
    return 0;
  }
  console.error(USAGE);
  return command ? 2 : 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  },
);
