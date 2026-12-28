// Picks the audit contests for the unseen test by rule, not by hand (see docs/COMPARISON.md).
// The rule was fixed, and this file committed, before any tool was run on any of them:
//
//   1. Every public contest repository of Sherlock (sherlock-audit) and Code4rena (code-423n4), newest first: by the
//      month in its name, then by the day the repository was made. No mitigation reviews, no bug bounties.
//   2. Its report is public: Sherlock's judging repository, or the page on code4rena.com.
//   3. A file in scope defines a contract that is a share vault: it inherits from something called ERC4626, ERC7540
//      or ERC7575, or it defines both totalAssets() and convertToShares() or convertToAssets() itself.
//   4. It is not a project that is already in the backtest (cases.json, live.json), nor one already picked.
//   5. The first TWELVE that compile. One that does not is listed with the reason, and the next one takes its place.
//
//   npx tsx backtest/contests/select.mts > backtest/contests/selected.json
// GitHub answers 60 questions an hour without a key; everything is kept in build/contests.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

/** More than twelve, so that there is a next one when something does not compile. */
const CANDIDATES = 24;
const CACHE = 'build/contests/select';
mkdirSync(CACHE, { recursive: true });

async function get(url: string): Promise<string | undefined> {
  const file = `${CACHE}/${url.replace(/^https:\/\//, '').replace(/[^\w.-]+/g, '_')}`;
  if (existsSync(file)) return readFileSync(file, 'utf8');
  if (existsSync(`${file}.404`)) return undefined;
  for (let i = 0; ; i++) {
    const r = await fetch(url).catch(() => undefined);
    if (r?.ok) {
      const text = await r.text();
      writeFileSync(file, text);
      return text;
    }
    if (r?.status === 404) {
      writeFileSync(`${file}.404`, '');
      return undefined;
    }
    if (i > 5) throw new Error(`${r?.status} for ${url}`);
    await new Promise((done) => setTimeout(done, 3000 * (i + 1)));
  }
}

interface Repo {
  name: string;
  created_at: string;
}
const repos: Array<Repo & { org: string; month: string }> = [];
for (const org of ['sherlock-audit', 'code-423n4'])
  for (let page = 1; page <= 3; page++)
    for (const r of JSON.parse((await get(`https://api.github.com/orgs/${org}/repos?per_page=100&sort=created&direction=desc&page=${page}`))!) as Repo[]) {
      const month = /^(\d{4}-\d\d)-/.exec(r.name)?.[1];
      if (month && !/-(judging|findings|validation)$|mitigation|bounty/.test(r.name)) repos.push({ ...r, org, month });
    }
repos.sort((a, b) => b.month.localeCompare(a.month) || b.created_at.localeCompare(a.created_at));

const known = [...JSON.parse(readFileSync('backtest/cases.json', 'utf8')).hacks, ...JSON.parse(readFileSync('backtest/live.json', 'utf8'))] as Array<{
  name: string;
}>;
/** Projects in the backtest, by the first word that says who they are. */
const inBacktest = new RegExp(
  `(^|-)(${[...new Set(known.flatMap((k) => k.name.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []))]
    .filter((w) => !/^(finance|vault|first|time|second|money|market|protocol|strategy|term|sets|supply|convex|meta|rebalancing|usdc|wbnb|wrapped)$/.test(w))
    .join('|')})(-|$)`,
);

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');
function isVault(source: string): string | undefined {
  // A contract's own text: from its header to the next one at the start of a line.
  for (const part of strip(source).split(/^(?=\s*(?:abstract\s+)?(?:contract|interface|library)\s+\w+)/m)) {
    const head = /^\s*(?:abstract\s+)?contract\s+(\w+)([^{]*)\{/.exec(part);
    if (!head) continue;
    if (/\bis\b[\s\S]*ERC(4626|7540|7575)/.test(head[2])) return head[1];
    if (/function\s+totalAssets\s*\(/.test(part) && /function\s+convertTo(Shares|Assets)\s*\(/.test(part)) return head[1];
  }
  return undefined;
}

/** Where the code is when it is not in the contest's own repository: the project's, at the commit the contest names. */
async function linked(r: Repo & { org: string }, readme: string): Promise<Array<[string, string]>> {
  const at = (repo: string, commit: string) => `https://raw.githubusercontent.com/${repo.replace(/\.git$/, '')}/${commit}`;
  const out: Array<[string, string]> = [
    ...readme.matchAll(/^\[([^\]@]+) @ [0-9a-f]{40}\]\(https:\/\/github\.com\/([^/]+\/[^/]+)\/tree\/([0-9a-f]{40})\)/gm),
  ].map((m) => [m[1].trim(), at(m[2], m[3])]);
  const modules = (await get(`https://raw.githubusercontent.com/${r.org}/${r.name}/main/.gitmodules`)) ?? '';
  for (const [, path, repo] of modules.matchAll(/path = (\S+)\s+url = https:\/\/github\.com\/(\S+)/g)) {
    if (path.includes('/')) continue; // a library
    const entry = await get(`https://api.github.com/repos/${r.org}/${r.name}/contents/${path}`);
    if (entry) out.push([path, at(repo, JSON.parse(entry).sha)]);
  }
  return out;
}

const log = (s: string) => process.stderr.write(`${s}\n`);
const picked: unknown[] = [];
const seen = new Set<string>();
let looked = 0;
for (const r of repos) {
  if (picked.length >= CANDIDATES) break;
  looked++;
  const project = r.name.slice(8).split('-')[0];
  const raw = `https://raw.githubusercontent.com/${r.org}/${r.name}/main`;
  const sherlock = r.org === 'sherlock-audit';
  const reportUrl = sherlock ? `https://raw.githubusercontent.com/${r.org}/${r.name}-judging/main/README.md` : `https://code4rena.com/reports/${r.name}`;
  const report = await get(reportUrl);
  if (!report || (sherlock ? !/^# Issue [HM]-\d+/m.test(report) : !/\[M-01\]|\[H-01\]/.test(report))) {
    log(`${r.name}: no public report with findings`);
    continue;
  }
  const readme = (await get(`${raw}/README.md`)) ?? '';
  const scopeText = sherlock ? (/^# Audit scope([\s\S]*)/m.exec(readme)?.[1] ?? '') : ((await get(`${raw}/scope.txt`)) ?? readme);
  const scope = [
    ...new Set(
      sherlock
        ? [...scopeText.matchAll(/^- \[[^\]]*\]\(([^)]+\.sol)\)/gm)].map((m) => m[1])
        : [...scopeText.matchAll(/(?:^|[\s(`|])(?:\.?\/)?([\w@./-]+\.sol)\b/gm)].map((m) => m[1]),
    ),
  ].filter((p) => !/^https?:|\.t\.sol$|(^|\/)(test|tests|mocks?|script|interfaces?)\//i.test(p));
  if (!scope.length) {
    log(`${r.name}: no Solidity in scope`);
    continue;
  }
  let vault: string | undefined;
  const links = await linked(r, readme);
  const files = await Promise.all(
    scope.map(async (path) => {
      const encoded = path.split('/').map(encodeURIComponent).join('/');
      const elsewhere = links.find(([dir]) => encoded.startsWith(`${dir}/`));
      return [path, (await get(`${raw}/${encoded}`)) ?? (elsewhere && (await get(`${elsewhere[1]}/${encoded.slice(elsewhere[0].length + 1)}`)))] as const;
    }),
  );
  for (const [path, text] of files) {
    const name = text && isVault(text);
    if (name && !vault) vault = `${path}:${name}`;
  }
  const missing = files.filter(([, t]) => t === undefined).length;
  if (!vault) {
    log(`${r.name}: no vault in ${scope.length} files${missing ? ` (${missing} could not be read)` : ''}`);
    continue;
  }
  if (inBacktest.test(r.name.slice(8))) {
    log(`${r.name}: already in the backtest`);
    continue;
  }
  if (seen.has(project)) {
    log(`${r.name}: a newer contest of ${project} is already picked`);
    continue;
  }
  seen.add(project);
  log(`${r.name}: PICKED, ${vault}`);
  picked.push({ id: r.name, repo: `${r.org}/${r.name}`, report: sherlock ? `https://github.com/${r.org}/${r.name}-judging` : reportUrl, vault, scope });
}
log(`${looked} contests looked at, ${picked.length} candidates`);
console.log(JSON.stringify(picked, null, 1));
