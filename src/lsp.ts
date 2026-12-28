// A small language server: findings while you type, the suggested fixes as quick fixes, and what a
// rule means on hover. It speaks the Language Server Protocol over two streams, without any library.
import { dirname, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { memoryStore } from './check';
import { type Finding, RULES } from './detectors';
import { EXPLAIN, explainMarkdown } from './explain';
import { matches, relativeTo } from './files';
import { findRoot, projectSources } from './project';
import { auditFiles } from './run';
import { openProject } from './targets';

export interface ServeOptions {
  input: Readable;
  output: Writable;
  version?: string;
  signal?: AbortSignal;
  log?: (text: string) => void;
  /** How long to wait after a keystroke, in milliseconds. */
  delay?: number;
}

interface Message {
  id?: number | string;
  method?: string;
  // biome-ignore lint/suspicious/noExplicitAny: parameters differ per method and come from outside.
  params?: any;
}

const LEVEL = { critical: 1, high: 1, medium: 2, low: 3 };
const lines = (text: string) => text.split(/\r?\n/);

/** Runs until the client says exit, or its stream ends. */
export function serve({ input, output, version, signal, log = () => {}, delay = 300 }: ServeOptions): Promise<number> {
  const open = new Map<string, { uri: string; text: string; edits: number }>();
  const found = new Map<string, Finding[]>();
  const store = memoryStore();
  let buffer = Buffer.alloc(0);
  let ready = false;
  let closing = false;
  let timer: NodeJS.Timeout | undefined;
  const waiting = new Set<string>();
  let busy = Promise.resolve();

  const send = (message: object) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    output.write(`Content-Length: ${body.length}\r\n\r\n`);
    output.write(body);
  };
  const tell = (text: string, type = 3) => send({ method: 'window/logMessage', params: { type, message: text } });
  const pathOf = (uri: string): string | undefined => {
    try {
      return uri.startsWith('file:') ? resolve(fileURLToPath(uri)) : undefined;
    } catch {
      return undefined;
    }
  };
  const uriOf = (path: string) => open.get(path)?.uri ?? pathToFileURL(path).href;

  const diagnostic = (f: Finding, text: string | undefined) => {
    const line = lines(text ?? '')[f.line - 1] ?? '';
    const at = f.line - 1;
    const rule = RULES.find((r) => r.id === f.rule);
    const href = EXPLAIN[f.rule]?.hack?.url ?? EXPLAIN[f.rule]?.read;
    return {
      range: { start: { line: at, character: line.length - line.trimStart().length }, end: { line: at, character: line.trimEnd().length } },
      severity: LEVEL[f.severity],
      source: 'vaultlint',
      code: f.rule,
      ...(href ? { codeDescription: { href } } : {}),
      message: f.message === f.title ? `${f.title}. ${rule?.help ?? ''}` : `${f.message} ${rule?.help ?? ''}`,
    };
  };

  /** Checks the project around one open file, and only what that file can affect. */
  const checkFile = async (path: string) => {
    const doc = open.get(path);
    if (!doc) return;
    const { edits } = doc;
    const root = findRoot(dirname(path)) ?? dirname(path);
    const { project, config } = openProject(root);
    const name = relativeTo(root, path);
    const own = projectSources(project);
    const excluded = !!config && matches(config.exclude, relativeTo(config.dir, path));
    // Tests, mocks and libraries are left alone here as well.
    if (excluded || own.skipped.includes(name) || project.libs.some((l) => name.startsWith(`${l}/`))) return;
    const files = own.files.includes(name) ? own.files : [name];
    const overlay = new Map([...open].map(([p, d]) => [p, d.text]));
    const o = await auditFiles([{ project, config, files, skipped: [] }], { cwd: root, store, build: 'lsp', overlay, touched: [path] });
    // The file changed while it was being checked: the next run is already on its way.
    if (open.get(path)?.edits !== edits) return;
    for (const p of o.problems) tell(`${p.files.join(', ')}: ${p.message}`, p.kind === 'code' ? 4 : 2);
    for (const file of o.files) {
      const full = resolve(root, file);
      const here = o.findings.filter((f) => f.file === file);
      if (!here.length && !found.has(full) && !open.has(full)) continue;
      found.set(full, here);
      send({ method: 'textDocument/publishDiagnostics', params: { uri: uriOf(full), diagnostics: here.map((f) => diagnostic(f, o.sources[file])) } });
    }
    // Half-typed code is no news. A missing library is, because nothing gets checked without it.
    const missing = o.problems.find((p) => p.kind !== 'code' && p.files.includes(name));
    if (missing)
      send({
        method: 'textDocument/publishDiagnostics',
        params: {
          uri: doc.uri,
          diagnostics: [
            {
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
              severity: 3,
              source: 'vaultlint',
              message: `Not checked. ${missing.message}`,
            },
          ],
        },
      });
  };

  const schedule = (path: string | undefined, wait: number) => {
    if (!path || !open.has(path)) return;
    waiting.add(path);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const now = [...waiting];
      waiting.clear();
      busy = busy.then(async () => {
        for (const p of now) await checkFile(p).catch((e: Error) => tell(`vaultlint: ${e.message}`, 1));
      });
    }, wait);
  };

  const actions = (uri: string, from: number, to: number) => {
    const path = pathOf(uri);
    const doc = path && open.get(path);
    if (!doc) return [];
    const eol = doc.text.includes('\r\n') ? '\r\n' : '\n';
    const text = lines(doc.text);
    return (found.get(path) ?? [])
      .filter((f) => f.line - 1 >= from && f.line - 1 <= to)
      .flatMap((f) => {
        const about = [diagnostic(f, doc.text)];
        const edit = (at: number, remove: number, insert: string[]) => ({
          range: { start: { line: at - 1, character: 0 }, end: { line: at - 1 + remove, character: 0 } },
          newText: insert.map((l) => l + eol).join(''),
        });
        const indent = /^\s*/.exec(text[f.line - 1] ?? '')![0];
        return [
          ...(f.fix
            ? [
                {
                  title: f.fix.description,
                  kind: 'quickfix',
                  isPreferred: true,
                  diagnostics: about,
                  edit: { changes: { [uri]: f.fix.edits.map((e) => edit(e.line, e.remove, e.insert)) } },
                },
              ]
            : []),
          {
            // It takes effect once a reason is written after the colon.
            title: `Accept ${f.rule} here, with a reason`,
            kind: 'quickfix',
            diagnostics: about,
            edit: { changes: { [uri]: [edit(f.line, 0, [`${indent}// vaultlint-ignore ${f.rule}: `])] } },
          },
        ];
      });
  };

  const hover = (uri: string, line: number) => {
    const here = (found.get(pathOf(uri) ?? '') ?? []).filter((f) => f.line - 1 === line);
    return here.length
      ? { contents: { kind: 'markdown', value: here.map((f) => `**${f.rule}** ${f.title}\n\n${explainMarkdown(f.rule)}`).join('\n\n---\n\n') } }
      : null;
  };

  return new Promise((done) => {
    const finish = (code: number) => {
      clearTimeout(timer);
      input.off('data', receive);
      input.destroy();
      void busy.then(() => done(code));
    };
    const handle = ({ id, method, params }: Message) => {
      const reply = (result: unknown) => send({ id, result });
      if (method === 'exit') return finish(closing ? 0 : 1);
      if (method === 'initialize') {
        ready = true;
        return reply({
          capabilities: {
            textDocumentSync: { openClose: true, change: 1, save: true },
            codeActionProvider: { codeActionKinds: ['quickfix'] },
            hoverProvider: true,
          },
          serverInfo: { name: 'vaultlint', version },
        });
      }
      if (id !== undefined && method && (!ready || closing))
        return send({ id, error: ready ? { code: -32600, message: 'shutting down' } : { code: -32002, message: 'not initialized' } });
      const doc = params?.textDocument;
      const path = doc?.uri ? pathOf(doc.uri) : undefined;
      switch (method) {
        case 'shutdown':
          closing = true;
          return reply(null);
        case 'textDocument/didOpen':
          if (path) open.set(path, { uri: doc.uri, text: doc.text, edits: 0 });
          return schedule(path, 0);
        case 'textDocument/didChange': {
          const known = path && open.get(path);
          const last = params.contentChanges.at(-1);
          if (known && last) {
            known.text = last.text;
            known.edits++;
          }
          return schedule(path, delay);
        }
        case 'textDocument/didSave':
          return schedule(path, 0);
        case 'textDocument/didClose':
          if (path && open.delete(path)) {
            found.delete(path);
            send({ method: 'textDocument/publishDiagnostics', params: { uri: doc.uri, diagnostics: [] } });
          }
          return;
        case 'workspace/didChangeWatchedFiles':
          for (const p of open.keys()) schedule(p, 0);
          return;
        case 'textDocument/codeAction':
          return reply(actions(doc.uri, params.range.start.line, params.range.end.line));
        case 'textDocument/hover':
          return reply(hover(doc.uri, params.position.line));
        default:
          if (id !== undefined && method) send({ id, error: { code: -32601, message: `${method} is not supported` } });
      }
    };
    const receive = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        const length = Number(/content-length:\s*(\d+)/i.exec(buffer.toString('latin1', 0, end))?.[1]);
        if (!Number.isInteger(length)) {
          log('vaultlint lsp: this does not look like the Language Server Protocol. Editors start this command, people do not.\n');
          return finish(2);
        }
        if (buffer.length < end + 4 + length) return;
        const body = buffer.toString('utf8', end + 4, end + 4 + length);
        buffer = buffer.subarray(end + 4 + length);
        try {
          handle(JSON.parse(body));
        } catch (e) {
          tell(`vaultlint: ${(e as Error).message}`, 1);
        }
      }
    };
    input.on('data', receive);
    input.once('end', () => finish(closing ? 0 : 1));
    signal?.addEventListener('abort', () => finish(0), { once: true });
  });
}
