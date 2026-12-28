// The second half of a check: the contracts the vault asks, and what it is set to, both read at one block.
// For a robbed vault that is the last block before the attack, which takes a node that keeps old state.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { bundled } from '../src/compile';
import { connect } from '../src/chain';
import { compileDeployed, deployedOptions, fetchDeployed, ownFiles, type Deployed } from '../src/deployed';
import { audit, type Finding } from '../src/detectors';
import { follow, type Contract } from '../src/follow';
import { readSettings, type Reading } from '../src/settings';
import { solcRelease } from '../src/solc-release';
import { CACHE, source, type Case } from './engine';

export interface OnChain {
  block: number;
  findings: Finding[];
  readings: Reading[];
  contracts: Array<Omit<Contract, 'bases'>>;
}

const read = <T>(file: string): T | undefined => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined);

export async function checkOnChain(c: Case): Promise<OnChain> {
  // `at` is where the vault lives when the case is about its implementation, or about a contract it asks.
  const at = (c.at ?? c.address)!.toLowerCase();
  const answers = `${CACHE}/${c.id}.answers.json`;
  const memory = read<Record<string, string | null>>(answers) ?? {};
  const chain = await connect(c.chain ?? 1, { block: c.block, memory });
  const compiler = async (version: string) => (/^0\.[89]\./.test(version) ? bundled : solcRelease(version));
  const published = async (address: string, on: number, implementation?: string): Promise<Deployed> => {
    const file = `${CACHE}/at-${on}-${address}${implementation ? `-${implementation}` : ''}.json`;
    const before = read<Deployed | { missing: string }>(file);
    if (before && 'missing' in before) throw new Error(before.missing);
    if (before) return before;
    try {
      const d = await fetchDeployed(address, on, fetch, implementation);
      writeFileSync(file, JSON.stringify(d));
      return d;
    } catch (e) {
      // Worth remembering that there is nothing; not that the service was busy.
      if (/no verified source|is written in/.test(String(e))) writeFileSync(file, JSON.stringify({ missing: (e as Error).message }));
      throw e;
    }
  };
  const d = c.at ? { ...(await source(c)), proxy: at } : await source(c);
  const compiled = compileDeployed(await compiler(d.compiler), d);
  if (compiled.errors.length) throw new Error(compiled.errors[0]);
  const tools = { chain, compiler, source: published };
  const world = await follow(d, compiled, tools);
  const findings = audit(world.result, ownFiles(d), { ...deployedOptions(d), links: world.links, self: world.self });
  const settings = await readSettings(d, compiled, world, findings, tools);
  writeFileSync(answers, JSON.stringify(chain.memory));
  return { block: chain.block, findings, readings: settings.readings, contracts: world.contracts.map(({ bases: _, ...rest }) => rest) };
}
