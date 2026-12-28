// A scripted editor: it speaks the Language Server Protocol to the server over two streams.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { serve } from '../src/lsp';
import { cleanUp, project, token, vault, vaultlint, write } from './temp';

afterAll(cleanUp);

type Any = any;

function editor() {
  const input = new PassThrough();
  const output = new PassThrough();
  const seen: Any[] = [];
  let buffer = Buffer.alloc(0);
  output.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const length = Number(/Content-Length: (\d+)/.exec(buffer.toString('latin1', 0, end))![1]);
      if (buffer.length < end + 4 + length) return;
      seen.push(JSON.parse(buffer.toString('utf8', end + 4, end + 4 + length)));
      buffer = buffer.subarray(end + 4 + length);
    }
  });
  const log: string[] = [];
  const stop = new AbortController();
  const done = serve({ input, output, version: '1.2.3', delay: 20, signal: stop.signal, log: (t) => log.push(t) });
  const raw = (text: string) => input.write(text);
  const send = (message: object) => {
    const body = JSON.stringify({ jsonrpc: '2.0', ...message });
    raw(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  /** The next message that fits, taken out of what was received. */
  const next = async (fits: (m: Any) => boolean): Promise<Any> => {
    for (let i = 0; i < 1200; i++) {
      const at = seen.findIndex(fits);
      if (at >= 0) return seen.splice(at, 1)[0];
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`no such message; got ${JSON.stringify(seen)}`);
  };
  let id = 0;
  const ask = (method: string, params: object = {}) => {
    const mine = ++id;
    send({ id: mine, method, params });
    return next((m) => m.id === mine);
  };
  const notify = (method: string, params: object = {}) => send({ method, params });
  const diagnostics = (uri: string) => next((m) => m.method === 'textDocument/publishDiagnostics' && m.params.uri === uri).then((m) => m.params.diagnostics);
  const open = (uri: string, text: string) => notify('textDocument/didOpen', { textDocument: { uri, languageId: 'solidity', version: 1, text } });
  const change = (uri: string, text: string) => notify('textDocument/didChange', { textDocument: { uri, version: 2 }, contentChanges: [{ text }] });
  return { ask, notify, next, diagnostics, open, change, raw, done, log, stop, input, seen };
}

/** What an editor does with a WorkspaceEdit. */
function apply(text: string, edits: Array<{ range: Any; newText: string }>): string {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const offset = (p: { line: number; character: number }) => (starts[p.line] ?? text.length) + p.character;
  return [...edits]
    .sort((a, b) => offset(b.range.start) - offset(a.range.start))
    .reduce((t, e) => t.slice(0, offset(e.range.start)) + e.newText + t.slice(offset(e.range.end)), text);
}

describe('the language server', () => {
  it('shows findings, follows edits that are not saved, and explains on hover', async () => {
    const root = project({
      'foundry.toml': '',
      'src/Vault.sol': vault(),
      'src/IToken.sol': token,
      'src/Child.sol': 'pragma solidity ^0.8.20;\nimport "./Vault.sol";\ncontract Child is Vault {}\n',
    });
    const e = editor();
    expect(await e.ask('textDocument/hover', {})).toMatchObject({ error: { code: -32002 } });
    const hello = await e.ask('initialize', { capabilities: {} });
    expect(hello.result).toMatchObject({
      serverInfo: { name: 'vaultlint', version: '1.2.3' },
      capabilities: { hoverProvider: true, textDocumentSync: { change: 1 } },
    });
    e.notify('initialized');

    const uri = pathToFileURL(join(root, 'src/Vault.sol')).href;
    e.open(uri, vault());
    const [d] = await e.diagnostics(uri);
    expect(d).toMatchObject({
      severity: 2,
      code: 'ERC20-UNCHECKED',
      source: 'vaultlint',
      range: { start: { line: 14, character: 8 }, end: { line: 14, character: 30 } },
    });
    expect(d.message).toContain('SafeERC20');
    expect(d.codeDescription.href).toMatch(/^https:/);

    const hover = await e.ask('textDocument/hover', { textDocument: { uri }, position: { line: 14, character: 10 } });
    expect(hover.result.contents.value).toContain('```solidity');
    expect((await e.ask('textDocument/hover', { textDocument: { uri }, position: { line: 1, character: 1 } })).result).toBeNull();

    // Two edits right after each other: one check, of the last text.
    e.change(uri, 'broken');
    e.change(uri, vault().replace('token.transfer(to, 1);', 'require(token.transfer(to, 1));'));
    expect(await e.diagnostics(uri)).toEqual([]);

    // Half-typed code changes nothing on screen.
    e.change(uri, vault().replace('token.transfer(to, 1);', 'token.transfer(to,'));
    expect((await e.next((m) => m.method === 'window/logMessage')).params.message).toContain('ParserError');
    e.change(uri, vault());
    expect(await e.diagnostics(uri)).toHaveLength(1);

    e.notify('textDocument/didSave', { textDocument: { uri } });
    expect(await e.diagnostics(uri)).toHaveLength(1);
    e.notify('workspace/didChangeWatchedFiles', { changes: [] });
    expect(await e.diagnostics(uri)).toHaveLength(1);
    e.notify('textDocument/didClose', { textDocument: { uri } });
    expect(await e.diagnostics(uri)).toEqual([]);

    expect((await e.ask('textDocument/definition')).error.code).toBe(-32601);
    e.notify('$/setTrace', { value: 'off' });
    expect((await e.ask('shutdown')).result).toBeNull();
    expect((await e.ask('textDocument/hover', {})).error.code).toBe(-32600);
    e.notify('exit');
    expect(await e.done).toBe(0);
  });

  it('offers the suggested fixes, and a comment that needs a reason', async () => {
    const text = readFileSync('fixtures/PlainVaults.sol', 'utf8').replace(/\r?\n/g, '\r\n');
    const root = project({
      'foundry.toml': `[profile.default]\nremappings = ["@openzeppelin/=${join(process.cwd(), 'node_modules/@openzeppelin').replaceAll('\\', '/')}/"]\n`,
      'src/Plain.sol': text,
    });
    const e = editor();
    await e.ask('initialize');
    // The way VS Code writes a Windows path: small drive letter, %3A for the colon.
    const uri = pathToFileURL(join(root, 'src/Plain.sol')).href.replace(/^file:\/\/\/([A-Z]):/, (_, drive: string) => `file:///${drive.toLowerCase()}%3A`);
    e.open(uri, text);
    const found = await e.diagnostics(uri);
    const rounding = found.find((d: Any) => d.code === '4626-ROUNDING');
    const { result } = await e.ask('textDocument/codeAction', { textDocument: { uri }, range: rounding.range, context: { diagnostics: [rounding] } });
    expect(result.map((a: Any) => a.title)).toEqual(['Round up, against the user: use Math.Rounding.Ceil.', 'Accept 4626-ROUNDING here, with a reason']);

    const fixed = apply(text, result[0].edit.changes[uri]);
    expect(fixed).toContain('Math.Rounding.Ceil');
    expect(fixed.replace(/\r\n/g, '')).not.toContain('\n');
    e.change(uri, fixed);
    expect((await e.diagnostics(uri)).map((d: Any) => d.code)).not.toContain('4626-ROUNDING');

    // The comment alone does not silence anything.
    const noted = apply(text, result[1].edit.changes[uri]);
    e.change(uri, noted);
    expect((await e.diagnostics(uri)).map((d: Any) => d.code)).toContain('4626-ROUNDING');
    e.change(uri, noted.replace('vaultlint-ignore 4626-ROUNDING: ', 'vaultlint-ignore 4626-ROUNDING: fees cover it'));
    expect((await e.diagnostics(uri)).map((d: Any) => d.code)).not.toContain('4626-ROUNDING');
    const elsewhere = await e.ask('textDocument/codeAction', { textDocument: { uri: 'untitled:1' }, range: rounding.range });
    expect(elsewhere.result).toEqual([]);
    e.stop.abort();
    expect(await e.done).toBe(0);
  });

  it('follows the settings and the baseline, and leaves tests alone', async () => {
    const root = project({
      'foundry.toml': '',
      'vaultlint.json': '{ "exclude": ["src/old/**"], "rules": { "ERC20-UNCHECKED": "critical" } }',
      'src/Vault.sol': vault(),
      'src/IToken.sol': token,
      'src/old/Old.sol': vault(),
      'src/Vault.t.sol': vault(),
      'lib/a/A.sol': vault(),
    });
    const e = editor();
    await e.ask('initialize');
    const uri = (f: string) => pathToFileURL(join(root, f)).href;
    for (const f of ['src/old/Old.sol', 'src/Vault.t.sol', 'lib/a/A.sol', 'src/Vault.sol']) e.open(uri(f), vault());
    expect(await e.diagnostics(uri('src/Vault.sol'))).toMatchObject([{ severity: 1 }]);
    expect(e.seen.filter((m) => m.method === 'textDocument/publishDiagnostics')).toEqual([]);
    await vaultlint(root, ['audit', '--write-baseline']);
    e.notify('textDocument/didSave', { textDocument: { uri: uri('src/Vault.sol') } });
    expect(await e.diagnostics(uri('src/Vault.sol'))).toEqual([]);

    write(root, { 'vaultlint.json': '{' });
    e.notify('textDocument/didSave', { textDocument: { uri: uri('src/Vault.sol') } });
    expect((await e.next((m) => m.method === 'window/logMessage')).params).toMatchObject({ type: 1, message: expect.stringContaining('not valid JSON') });
    e.input.end();
    expect(await e.done).toBe(1);
  });

  it('says in the file when a library is missing', async () => {
    const root = project({ 'foundry.toml': '', 'src/Vault.sol': vault('Vault', { imports: 'import "solmate/T.sol";' }) });
    const e = editor();
    await e.ask('initialize');
    const uri = pathToFileURL(join(root, 'src/Vault.sol')).href;
    e.open(uri, vault('Vault', { imports: 'import "solmate/T.sol";' }));
    expect(await e.diagnostics(uri)).toMatchObject([{ severity: 3, message: expect.stringContaining('Run: forge install') }]);
    e.notify('exit');
    expect(await e.done).toBe(1);
  });

  it('survives nonsense, and tells a person that this is not for people', async () => {
    const e = editor();
    e.raw('Content-Length: 1\r\n\r\n{');
    expect((await e.next((m) => m.method === 'window/logMessage')).params.type).toBe(1);
    e.raw('hello\r\n\r\n');
    expect(await e.done).toBe(2);
    expect(e.log.join('')).toContain('Editors start this command');
    const input = new PassThrough();
    const served = vaultlint(process.cwd(), ['lsp'], { input, output: new PassThrough() });
    input.end();
    expect((await served).code).toBe(1);
  });
});
