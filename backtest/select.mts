// Finds candidates for the backtest by rule, not by hand (they are then read one by one, see docs/BACKTEST.md): every incident in DeFiHackLabs (github.com/SunWeb3Sec/DeFiHackLabs)
// from a range of years with a contract that is verified on Sourcify and looks like a share vault from its ABI. The
// contract is the one the incident file calls vulnerable; where it names none, every address in the file is tried.
//   npx tsx backtest/select.mts <path to a DeFiHackLabs clone> 2020 2024 > build/heldout.json
import { readdirSync, readFileSync } from 'node:fs';

const [repo, from, to] = process.argv.slice(2);
const HOSTS: Record<string, number> = {
  'etherscan.io': 1,
  'optimistic.etherscan.io': 10,
  'bscscan.com': 56,
  'gnosisscan.io': 100,
  'polygonscan.com': 137,
  'ftmscan.com': 250,
  'basescan.org': 8453,
  'arbiscan.io': 42161,
  'snowtrace.io': 43114,
};
const files = readdirSync(`${repo}/src/test`)
  .filter((month) => /^\d{4}-\d\d$/.test(month) && Number(month.slice(0, 4)) >= Number(from) && Number(month.slice(0, 4)) <= Number(to))
  .flatMap((month) =>
    readdirSync(`${repo}/src/test/${month}`)
      .filter((f) => f.endsWith('.sol'))
      .map((f) => `src/test/${month}/${f}`),
  );

interface Incident {
  id: string;
  date: string;
  lost: string;
  chain: number;
  address: string;
  /** False when the incident file does not say which contract was at fault. */
  named?: false;
}
const incidents: Incident[] = [];
let without = 0;
for (const f of files) {
  const text = readFileSync(`${repo}/${f}`, 'utf8');
  const id = f
    .split('/')
    .pop()!
    .replace(/(_exp)?\.(t\.)?sol$/, '');
  const lost = /Total Lost\s*:?\s*(.+)/i.exec(text)?.[1].trim() ?? '';
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    if (!/vuln|victim/i.test(line)) continue;
    const m = /https?:\/\/(?:www\.)?([\w.]+)\/(?:address|token)\/(0x[0-9a-fA-F]{40})/.exec(line);
    if (!m || !HOSTS[m[1]] || seen.has(m[2].toLowerCase())) continue;
    seen.add(m[2].toLowerCase());
    incidents.push({ id, date: f.split('/')[2], lost, chain: HOSTS[m[1]], address: m[2] });
  }
  if (seen.size) continue;
  without++;
  const fork = /create(?:Select)?Fork\(\s*(?:vm\.rpcUrl\()?"(\w+)"/.exec(text)?.[1].toLowerCase();
  const chain = { mainnet: 1, eth: 1, optimism: 10, bsc: 56, gnosis: 100, polygon: 137, fantom: 250, base: 8453, arbitrum: 42161, avalanche: 43114 }[
    fork ?? ''
  ];
  for (const [address] of chain ? text.matchAll(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) : []) {
    if (seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    incidents.push({ id, date: f.split('/')[2], lost, chain: chain!, address, named: false });
  }
}
process.stderr.write(`${files.length} incidents, ${without} without a named vulnerable contract, ${incidents.length} addresses\n`);

// biome-ignore lint/suspicious/noExplicitAny: Sourcify's answer is untyped JSON.
const asked = new Map<string, Promise<any>>();
const ask = (chain: number, address: string) => {
  const key = `${chain}/${address.toLowerCase()}`;
  if (!asked.has(key)) asked.set(key, lookUp(chain, address));
  return asked.get(key);
};
const lookUp = async (chain: number, address: string) => {
  // Sourcify is a free public service: go slowly, and wait whenever it asks to.
  for (let i = 0; ; i++) {
    const r = await fetch(`https://sourcify.dev/server/v2/contract/${chain}/${address}?fields=abi,compilation,proxyResolution`).catch(() => undefined);
    if (r?.ok) return r.json();
    if (r && r.status !== 429 && r.status < 500) return undefined;
    if (i > 20) throw new Error(`no answer for ${chain}/${address}`);
    await new Promise((res) => setTimeout(res, 1000 * Number(r?.headers.get('retry-after') ?? 5)));
  }
};
// A share vault: people put assets in, get shares, and the contract itself says what a share is worth.
const isVault = (abi: Array<{ type: string; name?: string }>) => {
  const has = (re: RegExp) => abi.some((x) => x.type === 'function' && re.test(x.name ?? ''));
  return (
    has(/^(deposit|mint|enter|stake)/) &&
    has(/^(withdraw|redeem|leave|unstake)/) &&
    has(/^(totalAssets|convertToAssets|pricePerShare|getPricePerFullShare|getPricePerShare|pricePerFullShare)$/)
  );
};
const out: unknown[] = [];
let verified = 0;
const queue = [...incidents];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      let found = await ask(c.chain, c.address);
      const implementation = found?.proxyResolution?.isProxy ? found.proxyResolution.implementations?.[0]?.address : undefined;
      if (implementation) found = await ask(c.chain, implementation);
      if (!found?.abi) continue;
      verified++;
      if (isVault(found.abi))
        out.push({ ...c, implementation, language: found.compilation?.language, contract: found.compilation?.fullyQualifiedName?.split(':').pop() });
    }
  }),
);
process.stderr.write(`${verified} verified on Sourcify, ${out.length} are share vaults\n`);
console.log(
  JSON.stringify(
    (out as Incident[]).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
    null,
    2,
  ),
);
