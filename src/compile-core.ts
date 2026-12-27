/** The part of solc-js this tool uses; the same in Node and in a browser worker. */
export interface Solc {
  compile(input: string, callbacks: { import: (path: string) => { contents: string } | { error: string } }): string;
  version(): string;
}

export interface CompiledSource {
  path: string;
  content: string;
  // biome-ignore lint/suspicious/noExplicitAny: solc's AST is untyped JSON.
  ast: any;
  lineStarts: number[];
}

export interface CompileResult {
  sources: Record<string, CompiledSource>;
  errors: string[];
  warnings: string[];
  compiler: string;
  /** Files that ask for another 0.x compiler and were read with this one (see `relaxPragma`). */
  relaxed: string[];
}

/**
 * fhEVM's library files. Their syntax trees are several megabytes of JSON, most of a compile's
 * time, and the rules only need to know that a call goes to the FHE library, which the call itself says.
 */
const HEAVY = /(^|\/)@?fhevm[^/]*\/(solidity\/)?lib\/(FHE|Impl)\.sol$/;

/**
 * Deployed contracts pin the compiler they were built with (`pragma solidity 0.8.24;`). Only the
 * syntax tree is needed here, not bytecode, so a newer 0.8 compiler reads them just as well: the
 * version is widened in memory, at the same length, so every position stays true to the file.
 */
export const relaxPragma = (source: string) =>
  source.replace(/(\bpragma\s+solidity\s+)([^;]{4,})(;)/g, (_, head: string, version: string, end: string) => head + '>0.4'.padEnd(version.length) + end);

/**
 * solc counts positions in UTF-8 bytes, JavaScript in UTF-16 units. They part ways at the first
 * accent, dash or emoji in a comment, so positions in such files are translated once, here.
 */
function toCharPositions(ast: unknown, content: string): void {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: this is the test for plain ASCII.
  if (/^[\x00-\x7f]*$/.test(content)) return;
  const at = new Map<number, number>([[0, 0]]);
  let bytes = 0;
  let chars = 0;
  for (const c of content) {
    const code = c.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    chars += c.length;
    at.set(bytes, chars);
  }
  const visit = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (const x of n) visit(x);
      return;
    }
    const node = n as Record<string, unknown>;
    for (const [k, v] of Object.entries(node)) {
      if ((k === 'src' || k === 'nameLocation') && typeof v === 'string') {
        const [start, length, file] = v.split(':').map(Number);
        const from = at.get(start);
        const to = at.get(start + length);
        if (from !== undefined && to !== undefined) node[k] = `${from}:${to - from}:${file}`;
      } else if (v && typeof v === 'object') visit(v);
    }
  };
  visit(ast);
}

/**
 * Compiles Solidity up to semantic analysis (no code generation) and returns the typed AST
 * of every source, including imported libraries. Knows nothing about files: `readImport`
 * finds the libraries. `everything` also asks for the trees of fhEVM's own library files (slow).
 */
export function compileSources(
  solc: Solc,
  files: Record<string, string>,
  readImport: (path: string) => { contents: string } | { error: string },
  { everything = false, remappings = [] }: { everything?: boolean; remappings?: string[] } = {},
): CompileResult {
  const imported = new Set<string>();
  const relaxed = new Set<string>();
  let relax = false;
  const read = (path: string, content: string) => {
    if (!relax) return content;
    const wide = relaxPragma(content);
    if (wide !== content) relaxed.add(path);
    return wide;
  };
  const run = (trees: string[]) =>
    JSON.parse(
      solc.compile(
        JSON.stringify({
          language: 'Solidity',
          sources: Object.fromEntries(Object.entries(files).map(([path, content]) => [path, { content: read(path, content) }])),
          settings: { remappings, outputSelection: Object.fromEntries(trees.map((path) => [path, { '': ['ast'] }])) },
        }),
        {
          import: (path) => {
            imported.add(path);
            const found = readImport(path);
            return 'contents' in found ? { contents: read(path, found.contents) } : found;
          },
        },
      ),
    );
  // A first pass without the libraries' trees is quick and finds out what is imported.
  const targets = Object.keys(files);
  const start = () => (everything || !Object.values(files).some((text) => /fhevm/i.test(text)) ? run(['*']) : run(targets));
  let output = start();
  // 5333: "Source file requires different compiler version".
  if (output.errors?.some((e: { errorCode?: string }) => e.errorCode === '5333')) {
    relax = true;
    output = start();
  }
  if (imported.size && !output.errors?.some((e: { severity: string }) => e.severity === 'error') && !output.sources?.[[...imported][0]]?.ast)
    output = run([...targets, ...[...imported].filter((path) => !HEAVY.test(path))]);
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const e of output.errors ?? []) (e.severity === 'error' ? errors : warnings).push(e.formattedMessage ?? e.message);

  const compiled: Record<string, CompiledSource> = {};
  for (const [path, out] of Object.entries<{ ast?: CompiledSource['ast'] }>(output.sources ?? {})) {
    if (!out.ast) continue;
    const content = files[path] ?? (readImport(path) as { contents?: string }).contents ?? '';
    toCharPositions(out.ast, content);
    const lineStarts = [0];
    for (let i = 0; i < content.length; i++) if (content.charCodeAt(i) === 10) lineStarts.push(i + 1);
    compiled[path] = { path, content, ast: out.ast, lineStarts };
  }
  return { sources: compiled, errors, warnings, compiler: solc.version(), relaxed: [...relaxed].filter((path) => files[path] !== undefined) };
}

/** 1-based line of a solc "offset:length:fileIndex" source location. */
export function lineOf(src: CompiledSource, location: string): number {
  const offset = Number(location.split(':')[0]);
  let lo = 0;
  let hi = src.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (src.lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}
