import { type Finding, RULES, type Severity } from './detectors';
import type { Fix } from './fixes';

/** What the HTML report needs besides the findings. */
export interface HtmlReportInput {
  findings: Finding[];
  /** The files that were audited, as shown in findings. */
  files: string[];
  /** Source text per file, for code excerpts. Files missing here are shown without excerpts. */
  sources: Record<string, string>;
  compiler: string;
  version?: string;
  /** ISO timestamp; injected so tests are reproducible. */
  generatedAt?: string;
}

const ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];
const CONTEXT = 3;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Solidity, roughly: enough to make excerpts readable, never wrong about what text is shown.
const KEYWORDS = new Set(
  (
    'pragma import contract interface library abstract is using for function modifier event error struct enum mapping ' +
    'public private internal external view pure payable virtual override returns return if else while do break continue ' +
    'require revert emit new delete memory storage calldata constant immutable unchecked try catch assembly constructor ' +
    'receive fallback this super true false indexed anonymous'
  ).split(' '),
);
const TYPE = /^(u?int\d*|bytes\d*|bool|address|string|e(u?int\d*|bool|address)|external(Euint\d*|Ebool|Eaddress))$/;
const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\b0x[0-9a-fA-F]+\b|\b\d[\d_]*(?:\.\d+)?(?:e\d+)?\b)|([A-Za-z_$][\w$]*)/g;

export function highlight(line: string): string {
  let out = '';
  let last = 0;
  for (const m of line.matchAll(TOKEN)) {
    out += esc(line.slice(last, m.index));
    const [text, comment, str, num, word] = m;
    const cls = comment ? 'c' : str ? 's' : num ? 'n' : word && KEYWORDS.has(word) ? 'k' : word && TYPE.test(word) ? 't' : word === 'FHE' ? 'f' : '';
    out += cls ? `<span class="${cls}">${esc(text)}</span>` : esc(text);
    last = m.index + text.length;
  }
  return out + esc(line.slice(last));
}

function excerpt(source: string | undefined, line: number): string {
  if (!source) return '';
  const lines = source.split(/\r?\n/);
  if (line < 1 || line > lines.length) return '';
  const from = Math.max(1, line - CONTEXT);
  const to = Math.min(lines.length, line + CONTEXT);
  // Drop the common indentation so excerpts start at the left edge.
  const slice = lines.slice(from - 1, to);
  const indent = Math.min(...slice.filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length));
  const rows = slice.map((text, i) => {
    const n = from + i;
    return `<div class="ln${n === line ? ' hit' : ''}"><span class="no">${n}</span><code>${highlight(text.slice(indent)) || ' '}</code></div>`;
  });
  return `<div class="code" role="figure" aria-label="Source lines ${from} to ${to}">${rows.join('')}</div>`;
}

/** A suggested fix as a unified diff with one line of context on each side. */
function fixDiff(source: string | undefined, fix: Fix): string {
  if (!source) return '';
  const lines = source.split(/\r?\n/);
  const row = (cls: string, no: string, mark: string, text: string) =>
    `<div class="ln ${cls}"><span class="no">${no}</span><span class="mk">${mark}</span><code>${highlight(text) || ' '}</code></div>`;
  const hunks = fix.edits.map((e) => {
    const out: string[] = [];
    if (e.line > 1) out.push(row('ctx', String(e.line - 1), ' ', lines[e.line - 2]));
    for (let i = 0; i < e.remove; i++) out.push(row('del', String(e.line + i), '−', lines[e.line - 1 + i]));
    for (const l of e.insert) out.push(row('add', '', '+', l));
    const after = e.line + e.remove;
    if (after <= lines.length) out.push(row('ctx', String(after), ' ', lines[after - 1]));
    return out.join('');
  });
  return `<div class="fix"><p class="fixhead"><span class="badge">Suggested fix</span>${esc(fix.description)} <code>vaultlint audit --fix</code> applies it.</p><div class="code diff">${hunks.join('<div class="gap"></div>')}</div></div>`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function toHtml(input: HtmlReportInput): string {
  const { findings, files, sources, compiler } = input;
  const sorted = [...findings].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line);
  const counts = Object.fromEntries(ORDER.map((s) => [s, findings.filter((f) => f.severity === s).length])) as Record<Severity, number>;
  const fired = new Map<string, number>();
  for (const f of findings) fired.set(f.rule, (fired.get(f.rule) ?? 0) + 1);
  const worst = ORDER.find((s) => counts[s] > 0);
  const generated = input.generatedAt ?? new Date().toISOString();
  const date = new Date(generated).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

  const verdict = !findings.length
    ? `<h1>No findings</h1><p class="lede">${plural(RULES.length, 'rule')} checked across ${plural(files.length, 'file')}. Static analysis prompts review; it is not a proof of safety.</p>`
    : `<h1>${plural(findings.length, 'issue')} to review</h1><p class="lede">${counts.critical + counts.high ? `${plural(counts.critical + counts.high, 'finding')} rated critical or high. ` : ''}Each one links a rule to the line it fired on, with why it matters and how to fix it.</p>`;

  const bar = findings.length
    ? `<div class="bar" aria-hidden="true">${ORDER.filter((s) => counts[s])
        .map((s) => `<span class="${s}" style="flex:${counts[s]}"></span>`)
        .join('')}</div>`
    : '';

  const tiles = ORDER.map(
    (s) =>
      `<label class="tile ${s}${counts[s] ? '' : ' zero'}"><input type="checkbox" checked data-sev="${s}" aria-label="Show ${s} findings"${counts[s] ? '' : ' disabled'}><b>${counts[s]}</b><span>${s}</span></label>`,
  ).join('');

  const cards = sorted
    .map((f, i) => {
      const rule = RULES.find((r) => r.id === f.rule);
      const where = `${f.contract}${f.function ? `.${f.function}` : ''}`;
      return `<article class="finding" data-sev="${f.severity}" id="f${i + 1}">
  <header><span class="pill ${f.severity}">${f.severity}</span><span class="rule">${esc(f.rule)}</span><a class="anchor" href="#f${i + 1}" aria-label="Link to this finding">#${i + 1}</a></header>
  <h3>${esc(f.title)}</h3>
  <p class="loc"><span class="file">${esc(f.file)}:${f.line}</span><span class="sep">·</span><span class="where">${esc(where)}</span></p>
  <p class="msg">${esc(f.message)}</p>
  ${excerpt(sources[f.file], f.line)}
  ${f.fix ? fixDiff(sources[f.file], f.fix) : ''}
  ${rule ? `<details><summary>Why it matters and how to fix it</summary><p>${esc(rule.help)}</p></details>` : ''}
</article>`;
    })
    .join('\n');

  // Rules that fired first (worst first), then the ones that passed.
  const byOutcome = [...RULES].sort((a, b) => Number(fired.has(b.id)) - Number(fired.has(a.id)) || ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  const ruleRows = byOutcome
    .map((r) => {
      const n = fired.get(r.id) ?? 0;
      return `<li class="${n ? 'hit' : 'pass'}"><span class="mark" aria-hidden="true">${n ? '●' : '✓'}</span><span class="rule">${esc(r.id)}</span><span class="title">${esc(r.title)}</span><span class="count">${n ? plural(n, 'finding') : 'passed'}</span><span class="pill ${r.severity}">${r.severity}</span></li>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="vaultlint ${esc(input.version ?? '')}">
<title>vaultlint report${worst ? ` · ${plural(findings.length, 'issue')}` : ' · no findings'}</title>
<style>
:root{--bg:#fbfbfd;--card:#fff;--fg:#1d1d1f;--muted:#6e6e73;--faint:#aeaeb2;--hair:rgba(0,0,0,.08);--fill:rgba(118,118,128,.1);
--critical:#d70015;--high:#e0570b;--medium:#b07800;--low:#0071e3;--ok:#1d8a3a;
--code:#f5f5f7;--hit:rgba(255,204,0,.18);--hitbar:#ffb000;--k:#ad3da4;--t:#3a7d8c;--s:#c41a16;--n:#1c00cf;--c:#6c7986;--f:#0b5cad;
--shadow:0 1px 2px rgba(0,0,0,.04),0 8px 28px rgba(0,0,0,.06);color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--fg:#f5f5f7;--muted:#98989d;--faint:#636366;--hair:rgba(255,255,255,.1);--fill:rgba(118,118,128,.24);
--critical:#ff453a;--high:#ff9f0a;--medium:#ffd60a;--low:#0a84ff;--ok:#30d158;--code:#0e0e10;--hit:rgba(255,214,10,.12);--hitbar:#ffd60a;
--k:#ff7ab2;--t:#acf2e4;--s:#ff8170;--n:#d9c97c;--c:#7f8c98;--f:#6bdfff;--shadow:none}}
*{box-sizing:border-box}html{-webkit-font-smoothing:antialiased}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Inter","Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;letter-spacing:-.01em}
main{max-width:920px;margin:0 auto;padding:72px 24px 96px}
.brand{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:14px;font-weight:600;margin:0 0 28px}
.brand svg{flex:none}
h1{font:700 48px/1.08 -apple-system,BlinkMacSystemFont,"SF Pro Display","Inter","Segoe UI Variable Display","Segoe UI",system-ui,sans-serif;letter-spacing:-.035em;margin:0}
.lede{font-size:19px;line-height:1.42;color:var(--muted);max-width:640px;margin:14px 0 0}
.meta{display:flex;flex-wrap:wrap;gap:6px 18px;margin:22px 0 0;padding:0;list-style:none;color:var(--muted);font-size:13px}
.meta b{color:var(--fg);font-weight:600}
.bar{display:flex;gap:3px;height:8px;margin:36px 0 14px;border-radius:99px;overflow:hidden}
.bar span{border-radius:2px}.bar .critical{background:var(--critical)}.bar .high{background:var(--high)}.bar .medium{background:var(--medium)}.bar .low{background:var(--low)}
.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:14px 0 0}
.tile{position:relative;background:var(--card);border-radius:16px;padding:16px 18px;box-shadow:var(--shadow);cursor:pointer;transition:opacity .2s,transform .2s}
.tile input{position:absolute;opacity:0;inset:0;margin:0;cursor:pointer}
.tile b{display:block;font-size:34px;line-height:1;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.tile span{display:block;margin-top:6px;font-size:13px;color:var(--muted);text-transform:capitalize}
.tile.critical b{color:var(--critical)}.tile.high b{color:var(--high)}.tile.medium b{color:var(--medium)}.tile.low b{color:var(--low)}
.tile.zero{cursor:default}.tile.zero b{color:var(--faint)}
.tile:has(input:not(:checked)){opacity:.4}
.tile:has(input:focus-visible){outline:3px solid color-mix(in srgb,var(--low) 45%,transparent)}
h2{font-size:28px;letter-spacing:-.025em;margin:72px 0 18px}
.finding{background:var(--card);border-radius:18px;box-shadow:var(--shadow);padding:22px 24px 18px;margin:0 0 16px;scroll-margin-top:24px}
.finding:target{box-shadow:0 0 0 2px var(--low),var(--shadow)}
.finding header{display:flex;align-items:center;gap:10px}
.pill{display:inline-block;font:600 11px/1 -apple-system,BlinkMacSystemFont,"Inter",system-ui,sans-serif;text-transform:uppercase;letter-spacing:.06em;padding:5px 9px;border-radius:99px;color:#fff}
.pill.critical{background:var(--critical)}.pill.high{background:var(--high)}.pill.medium{background:var(--medium)}.pill.low{background:var(--low)}
@media (prefers-color-scheme:dark){.pill.medium,.pill.high{color:#000}}
.rule{font:600 13px ui-monospace,"SF Mono","JetBrains Mono","Cascadia Code",Menlo,Consolas,monospace;letter-spacing:0;color:var(--muted)}
.anchor{margin-left:auto;color:var(--faint);text-decoration:none;font-size:13px}.anchor:hover{color:var(--low)}
.finding h3{font-size:21px;letter-spacing:-.02em;margin:12px 0 4px}
.loc{margin:0;color:var(--muted);font-size:14px}.loc .file{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,Consolas,monospace;font-size:13px;color:var(--fg)}.sep{margin:0 8px;color:var(--faint)}
.msg{margin:12px 0 0}
.code{margin:16px -24px 0;padding:12px 0;background:var(--code);font:13px/1.65 ui-monospace,"SF Mono","JetBrains Mono","Cascadia Code",Menlo,Consolas,monospace;overflow-x:auto;letter-spacing:0}
.ln{display:flex;min-width:max-content;padding-right:24px}
.ln .no{flex:none;width:56px;padding-right:16px;text-align:right;color:var(--faint);user-select:none}
.ln code{font:inherit;white-space:pre}
.ln.hit{background:var(--hit);box-shadow:inset 3px 0 0 var(--hitbar)}.ln.hit .no{color:var(--fg)}
.fix{margin-top:18px}.fixhead{margin:0 0 10px;font-size:14px;color:var(--muted)}.fixhead code{font-size:12.5px;color:var(--fg)}
.badge{display:inline-block;margin-right:8px;padding:3px 8px;border-radius:99px;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#fff;background:var(--ok)}
@media (prefers-color-scheme:dark){.badge{color:#000}}
.diff{margin-top:0}.diff .mk{flex:none;width:18px;color:var(--faint);user-select:none}
.diff .add{background:color-mix(in srgb,var(--ok) 13%,transparent)}.diff .add .mk{color:var(--ok)}
.diff .del{background:color-mix(in srgb,var(--critical) 11%,transparent)}.diff .del .mk{color:var(--critical)}
.diff .del code{text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--critical) 55%,transparent)}
.diff .gap{height:10px}
.k{color:var(--k)}.t{color:var(--t)}.s{color:var(--s)}.n{color:var(--n)}.c{color:var(--c);font-style:italic}.f{color:var(--f);font-weight:600}
details{margin-top:14px;font-size:15px}
summary{cursor:pointer;color:var(--low);font-weight:500;list-style:none}summary::-webkit-details-marker{display:none}
summary::before{content:"";display:inline-block;width:6px;height:6px;margin:0 10px 2px 2px;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(-45deg);transition:transform .2s}
details[open] summary::before{transform:rotate(45deg)}
details p{margin:10px 0 0;color:var(--muted);line-height:1.55}
.empty{background:var(--card);border-radius:18px;box-shadow:var(--shadow);padding:40px;text-align:center;color:var(--muted)}
.rules{list-style:none;margin:0;padding:0;background:var(--card);border-radius:18px;box-shadow:var(--shadow);overflow:hidden}
.rules li{display:grid;grid-template-columns:18px 190px 1fr auto 78px;align-items:center;gap:12px;padding:12px 20px;font-size:14px}
.rules li+li{border-top:.5px solid var(--hair)}
.rules .mark{color:var(--ok);font-size:13px;text-align:center}.rules .hit .mark{color:var(--critical);font-size:10px}
.rules .title{color:var(--muted)}.rules .hit .title{color:var(--fg)}
.rules .count{color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}.rules .hit .count{color:var(--fg);font-weight:600}
.rules .pill{justify-self:end;font-size:10px;padding:4px 7px;opacity:.85}
footer{margin-top:64px;padding-top:18px;border-top:.5px solid var(--hair);color:var(--muted);font-size:13px}
@media (max-width:720px){h1{font-size:34px}.tiles{grid-template-columns:repeat(2,1fr)}.rules li{grid-template-columns:18px 1fr auto}.rules .title,.rules li>.pill{display:none}}
@media print{body{background:#fff}.finding,.tile,.rules{box-shadow:none;border:1px solid #ddd;break-inside:avoid}.tile input{display:none}details{display:block}details>*{display:block}.anchor{display:none}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
</style>
</head>
<body>
<main>
<p class="brand"><svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3z" fill="var(--ok)"/><path d="m8.5 12 2.4 2.4 4.6-4.8" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>vaultlint${input.version ? ` ${esc(input.version)}` : ''} · audit report</p>
${verdict}
<ul class="meta"><li><b>${plural(files.length, 'file')}</b> ${files.map((f) => esc(f)).join(', ')}</li><li><b>Compiler</b> ${esc(compiler)}</li><li><b>Generated</b> ${esc(date)} UTC</li></ul>
${bar}
${findings.length ? `<div class="tiles" role="group" aria-label="Filter by severity">${tiles}</div>` : ''}
<h2>Findings</h2>
${cards || '<div class="empty">Every rule passed. Keep the property tests (<code>vaultlint invariants</code>) running too: static checks see one contract at a time.</div>'}
<h2>Rules</h2>
<ul class="rules">${ruleRows}</ul>
<footer>vaultlint is a defensive static analyser. Findings are prompts for review, not proofs: guards elsewhere can make a finding a false positive, and flaws spread across contracts can be missed.</footer>
</main>
<script>
for (const box of document.querySelectorAll('.tile input')) box.addEventListener('change', () => {
  for (const card of document.querySelectorAll('.finding[data-sev="' + box.dataset.sev + '"]')) card.hidden = !box.checked;
});
</script>
</body>
</html>
`;
}
