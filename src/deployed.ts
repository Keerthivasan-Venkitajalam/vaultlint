// The source of a contract that is already deployed, as verified on Sourcify (https://sourcify.dev),
// the public registry of verified contracts. Works the same in Node and in a page.
import { compileSources, type CompileResult, type Solc } from './compile-core';
import type { AuditOptions } from './detectors';

export interface Deployed {
  /** The contract whose source this is: the implementation, when `address` is a proxy. */
  address: string;
  proxy?: string;
  chain: number;
  /** "src/Vault.sol:Vault" */
  name: string;
  /** Compiler it was deployed with. */
  compiler: string;
  sources: Record<string, string>;
  remappings: string[];
}

export const CHAINS: Record<string, number> = {
  ethereum: 1,
  mainnet: 1,
  optimism: 10,
  bnb: 56,
  bsc: 56,
  gnosis: 100,
  unichain: 130,
  polygon: 137,
  sonic: 146,
  base: 8453,
  arbitrum: 42161,
  avalanche: 43114,
  linea: 59144,
  scroll: 534352,
  sepolia: 11155111,
};

interface Answer {
  sources?: Record<string, { content: string }>;
  compilation?: { language: string; compilerVersion: string; fullyQualifiedName: string; compilerSettings?: { remappings?: string[] } };
  proxyResolution?: { isProxy?: boolean; implementations?: Array<{ address: string }> };
}

/**
 * Looks an address up on Sourcify and follows a proxy to its implementation. Sourcify knows today's
 * implementation; pass `behind` when the chain itself was asked which one runs.
 */
export async function fetchDeployed(address: string, chain = 1, get: typeof fetch = fetch, behind?: string): Promise<Deployed> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`"${address}" is not an address (0x and 40 hexadecimal digits).`);
  const ask = async (a: string): Promise<Answer | undefined> => {
    for (let attempt = 1; ; attempt++) {
      const r = await get(`https://sourcify.dev/server/v2/contract/${chain}/${a}?fields=sources,compilation,proxyResolution`);
      if (r.ok) return (await r.json()) as Answer;
      if (r.status === 404) return undefined;
      if (r.status === 400) throw new Error(`Sourcify does not accept ${a} on chain ${chain}. Check the address and the chain.`);
      // Sourcify is free and shared, and says so when it is busy.
      if (r.status !== 429 || attempt > 4) throw new Error(`Sourcify is busy (it answered ${r.status}). Try again in a minute.`);
      await new Promise((done) => setTimeout(done, attempt * 1500));
    }
  };
  let found = behind ? undefined : await ask(address);
  const missing = (a: string, what: string) =>
    new Error(
      `${what} ${a} has no verified source on Sourcify for chain ${chain}. If it is verified on a block explorer, download the source and audit the files.`,
    );
  if (!found && !behind) throw missing(address, 'The contract at');
  let at = address;
  const implementation = behind ? behind : found?.proxyResolution?.isProxy ? found.proxyResolution.implementations?.[0]?.address : undefined;
  if (implementation) {
    at = implementation;
    found = await ask(implementation);
    if (!found) throw missing(implementation, `${address} is a proxy, and its implementation`);
  }
  if (!found?.sources || !found.compilation) throw new Error('Sourcify sent no source for this contract.');
  if (found.compilation.language !== 'Solidity') throw new Error(`This contract is written in ${found.compilation.language}. vaultlint reads Solidity.`);
  return {
    address: at,
    proxy: implementation ? address : undefined,
    chain,
    name: found.compilation.fullyQualifiedName,
    compiler: found.compilation.compilerVersion,
    sources: Object.fromEntries(Object.entries(found.sources).map(([path, { content }]) => [path, content])),
    remappings: found.compilation.compilerSettings?.remappings ?? [],
  };
}

/** Third-party code that comes with a contract. It is compiled, but findings in it are not the vault's. */
const LIBRARY =
  /(^|\/)(node_modules|lib|dependencies|@[\w-]+|openzeppelin[\w-]*|solmate|solady|forge-std|ds-test|prb-math|permit2|v3-(core|periphery)|chainlink[\w-]*)\//i;
/** Library contracts, for sources that were flattened into a single file. */
const LIBRARY_CONTRACT =
  /^(I[A-Z]\w*|Context|Ownable\w*|AccessControl\w*|Pausable\w*|ReentrancyGuard\w*|Initializable|ERC(20|165|721|1155|4626|1967)\w*|UUPSUpgradeable|Proxy|EIP712\w*|Nonces\w*|Multicall)$/;

/** The files of a deployed contract that are its own. */
export function ownFiles(d: Deployed): string[] {
  const main = d.name.slice(0, d.name.lastIndexOf(':'));
  const root = main.includes('/') ? '' : undefined;
  return Object.keys(d.sources).filter((path) => path === main || (root !== undefined && !LIBRARY.test(path)));
}

/** How to audit a deployed contract: its own code, and not library contracts copied into a flattened file. */
export function deployedOptions(d: Deployed): AuditOptions {
  const main = d.name.slice(d.name.lastIndexOf(':') + 1);
  const flattened = Object.keys(d.sources).length === 1;
  return { main, skip: (contract) => flattened && contract !== main && LIBRARY_CONTRACT.test(contract) };
}

export function compileDeployed(solc: Solc, d: Deployed): CompileResult {
  const own = Object.fromEntries(ownFiles(d).map((path) => [path, d.sources[path]]));
  return compileSources(
    solc,
    own,
    (path) => (d.sources[path] === undefined ? { error: `${path} is not part of the verified source` } : { contents: d.sources[path] }),
    { remappings: d.remappings },
  );
}
