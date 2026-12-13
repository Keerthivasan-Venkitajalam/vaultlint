// The playground's page: an editor with line markers, live findings and one-click fixes.
import type { Finding, Severity } from '../src/detectors';
import { RULES } from '../src/detectors';
import { applyFixes, type Fix } from '../src/fixes';
import { highlight, toHtml } from '../src/html';
import { FILE, type Request, type Response } from './worker';

/** Filled in by the build. */
declare const EXAMPLES: Array<{ name: string; source: string }>;
declare const VERSION: string;

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const code = $<HTMLTextAreaElement>('#code');
const paint = $('#paint');
const gutter = $('#gutter');
const list = $('#list');
const verdict = $('#verdict');
const note = $('#note');
const fixAll = $<HTMLButtonElement>('#fix-all');
const report = $<HTMLButtonElement>('#report');
const example = $<HTMLSelectElement>('#example');
const ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: Array<Node | string>) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

// ---------- editor ----------

let findings: Finding[] = [];
let compiler = '';

function draw() {
  const lines = code.value.split('\n');
  paint.innerHTML = `${lines.map(highlight).join('\n')}\n`;
  const worst = new Map<number, Severity>();
  for (const f of findings) if (!worst.has(f.line) || ORDER.indexOf(f.severity) < ORDER.indexOf(worst.get(f.line)!)) worst.set(f.line, f.severity);
  gutter.replaceChildren(...lines.map((_, i) => el('div', { className: worst.get(i + 1) ?? '', textContent: String(i + 1) })));
}

/** Replaces the code as one edit, so the browser's undo still works. */
function setCode(text: string) {
  code.focus();
  code.select();
  // Deprecated, but the only way to edit a textarea that keeps its undo history.
  if (!document.execCommand('insertText', false, text)) code.value = text;
  changed();
}

function goTo(line: number) {
  const start =
    code.value
      .split('\n')
      .slice(0, line - 1)
      .join('\n').length + (line > 1 ? 1 : 0);
  code.focus();
  code.setSelectionRange(start, start + (code.value.split('\n')[line - 1]?.length ?? 0));
  const height = Number.parseFloat(getComputedStyle(code).lineHeight);
  const pane = $('#pane');
  pane.scrollTo({ top: (line - 1) * height - pane.clientHeight / 3, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

code.addEventListener('keydown', (e) => {
  // Tab indents; Escape then Tab leaves the editor, so keyboard users aren't trapped.
  if (e.key === 'Escape') code.dataset.leave = '1';
  else if (e.key === 'Tab' && !e.shiftKey && !code.dataset.leave) {
    e.preventDefault();
    document.execCommand('insertText', false, '    ');
  } else if (e.key !== 'Shift') delete code.dataset.leave;
});
code.addEventListener('input', changed);

// ---------- engine ----------

let worker: Worker | undefined;
let ready = false;
let busy = false;
let queued = false;
let asked = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function changed() {
  draw();
  clearTimeout(timer);
  timer = setTimeout(check, 450);
}

function check() {
  if (!ready || !worker) return;
  if (busy) {
    queued = true;
    return;
  }
  busy = true;
  document.body.classList.add('busy');
  worker.postMessage({ id: ++asked, source: code.value } satisfies Request);
}

function start() {
  const scripts = [...document.querySelectorAll<HTMLScriptElement>('script[type="text/worker"]')].map((s) => s.textContent!);
  worker = new Worker(URL.createObjectURL(new Blob(scripts, { type: 'text/javascript' })));
  worker.onerror = (e) => fail(e.message || 'The compiler did not start.');
  worker.onmessage = ({ data }: MessageEvent<Response>) => {
    if (data.kind === 'failed') return fail(data.message);
    if (data.kind === 'ready') {
      ready = true;
      compiler = data.compiler;
      check();
      return;
    }
    busy = false;
    document.body.classList.remove('busy');
    if (queued) {
      // Something changed meanwhile; only the latest code matters.
      queued = false;
      check();
      return;
    }
    show(data.findings, data.errors, data.ms);
  };
}

function fail(message: string) {
  verdict.textContent = 'The compiler could not start';
  note.textContent = message;
}

// ---------- results ----------

function show(found: Finding[], errors: string[], ms: number) {
  findings = [...found].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || a.line - b.line);
  draw();
  const fixes = findings.filter((f) => f.fix);
  fixAll.hidden = fixes.length < 2;
  fixAll.textContent = `Apply all ${fixes.length} fixes`;
  report.disabled = errors.length > 0;
  const version = compiler.split('+')[0];
  if (errors.length) {
    verdict.textContent = 'Does not compile';
    note.textContent = `solc ${version}`;
    list.replaceChildren(
      ...errors.map((m) => {
        const line = Number(new RegExp(`${FILE}:(\\d+)`).exec(m)?.[1] ?? 0);
        return el('li', { className: 'error' }, el('pre', { textContent: m.trim() }), ...(line ? [jump(line)] : []));
      }),
    );
    return;
  }
  verdict.textContent = findings.length ? `${plural(findings.length, 'issue')} to review` : 'No findings';
  note.textContent = `${RULES.length} rules checked with solc ${version} in ${(ms / 1000).toFixed(1)} s`;
  list.replaceChildren(
    ...(findings.length
      ? findings.map(card)
      : [
          el('li', {
            className: 'clean',
            textContent:
              'Every rule passes. That prompts no review, but it is not a proof of safety: flaws the rules do not know, or that span contracts, can remain.',
          }),
        ]),
  );
}

const jump = (line: number) => {
  const b = el('button', { type: 'button', className: 'link', textContent: `Line ${line}` });
  b.addEventListener('click', () => goTo(line));
  return b;
};

function card(f: Finding): HTMLLIElement {
  const rule = RULES.find((r) => r.id === f.rule);
  const top = el(
    'div',
    { className: 'top' },
    el('span', { className: `pill ${f.severity}`, textContent: f.severity }),
    el('code', { textContent: f.rule }),
    jump(f.line),
  );
  const li = el('li', {}, top, el('h3', { textContent: f.title }));
  if (f.message !== f.title) li.append(el('p', { textContent: f.message }));
  if (f.fix) li.append(fixView(f.fix));
  if (rule) li.append(el('details', {}, el('summary', { textContent: 'Why it matters and how to fix it' }), el('p', { textContent: rule.help })));
  return li;
}

function fixView(fix: Fix): HTMLElement {
  const lines = code.value.split('\n');
  const diff = el('div', { className: 'diff' });
  const row = (kind: string, mark: string, text: string) => {
    const d = el('div', { className: kind }, el('span', { textContent: mark }));
    const c = el('code');
    c.innerHTML = highlight(text) || ' ';
    d.append(c);
    diff.append(d);
  };
  for (const e of fix.edits) {
    for (let i = 0; i < e.remove; i++) row('del', '−', lines[e.line - 1 + i] ?? '');
    for (const l of e.insert) if (l.trim() || e.insert.length === 1) row('add', '+', l);
  }
  const apply = el('button', { type: 'button', className: 'apply', textContent: 'Apply fix' });
  apply.addEventListener('click', () => setCode(applyFixes(code.value, [fix]).source));
  return el('div', { className: 'fix' }, diff, el('div', { className: 'fixrow' }, el('p', { textContent: fix.description }), apply));
}

fixAll.addEventListener('click', () =>
  setCode(
    applyFixes(
      code.value,
      findings.flatMap((f) => (f.fix ? [f.fix] : [])),
    ).source,
  ),
);

// The same report the command line writes, shown over the page.
const sheet = $<HTMLDialogElement>('#sheet');
report.addEventListener('click', () => {
  const page = toHtml({ findings, files: [FILE], sources: { [FILE]: code.value }, compiler, version: VERSION });
  const frame = el('iframe', { title: 'Full report' });
  frame.srcdoc = page;
  $('#sheet-body').replaceChildren(frame);
  sheet.showModal();
});
$('#sheet-close').addEventListener('click', () => sheet.close());

example.append(...EXAMPLES.map((x, i) => el('option', { value: String(i), textContent: x.name })));
example.addEventListener('change', () => {
  setCode(EXAMPLES[Number(example.value)].source);
  $('#pane').scrollTo({ top: 0 });
  code.setSelectionRange(0, 0);
});

code.value = EXAMPLES[0].source;
draw();
// Let the page paint before the browser parses 9 MB of compiler.
setTimeout(start, 60);
