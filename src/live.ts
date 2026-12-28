// A deployed vault, checked with everything the chain can add: the code its proxy really runs, the
// contracts it asks for its numbers, and what it is set to.
import { connect, type Chain, type ConnectOptions } from './chain';
import type { CompileResult } from './compile-core';
import { deployedOptions, fetchDeployed, ownFiles, type Deployed } from './deployed';
import { audit, type Finding } from './detectors';
import { follow, implementationOf, type Contract, type FollowTools } from './follow';
import { readSettings, type Settings } from './settings';

export interface Live {
  findings: Finding[];
  settings: Settings;
  contracts: Contract[];
  /** The text of every file that was read, the followed contracts' under "0x…/path.sol". */
  sources: Record<string, string>;
}

/**
 * The published source of an address, and the chain it is on. Sourcify remembers one implementation
 * for a proxy; the chain knows which one runs. Without a chain the source is still worth having.
 */
export async function fetchLive(
  address: string,
  id: number,
  options: ConnectOptions & { source?: typeof fetch } = {},
): Promise<{ deployed: Deployed; chain?: Chain; trouble?: string }> {
  const get = options.get ?? fetch;
  let chain: Chain | undefined;
  let behind: string | undefined;
  let trouble: string | undefined;
  if (/^0x[0-9a-fA-F]{40}$/.test(address))
    try {
      chain = await connect(id, options);
      behind = await implementationOf(chain, address);
    } catch (e) {
      chain = undefined;
      trouble = e instanceof Error ? e.message : String(e);
    }
  return { deployed: await fetchDeployed(address, id, options.source ?? get, behind), chain, trouble };
}

export async function auditLive(deployed: Deployed, compiled: CompileResult, tools: FollowTools): Promise<Live> {
  const world = await follow(deployed, compiled, tools);
  const findings = audit(world.result, ownFiles(deployed), { ...deployedOptions(deployed), links: world.links, self: world.self });
  const sources = Object.fromEntries(Object.values(world.result.sources).map((s) => [s.path, s.content]));
  return { findings, settings: await readSettings(deployed, compiled, world, findings, tools), contracts: world.contracts, sources };
}

/** What was and was not read, for the terminal. */
export function contractsText(contracts: Contract[]): string {
  if (!contracts.length) return '';
  const name = (c: Contract) => `${c.name || 'unknown'} ${c.address}`;
  const unread = contracts.filter((c) => c.unread);
  const read = contracts.filter((c) => !c.unread);
  return [
    read.length ? `Also read, because the vault gets its numbers from them: ${read.map(name).join(', ')}\n` : '',
    unread.length ? `Not read: ${unread.map((c) => `${name(c)} (${c.unread})`).join(', ')}\n` : '',
  ].join('');
}
