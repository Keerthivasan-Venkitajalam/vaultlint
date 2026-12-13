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
}

/**
 * fhEVM's library files. Their syntax trees are several megabytes of JSON, most of a compile's
 * time, and the rules only need to know that a call goes to the FHE library, which the call itself says.
 */
const HEAVY = /(^|\/)@?fhevm[^/]*\/(solidity\/)?lib\/(FHE|Impl)\.sol$/;

/**
 * Compiles Solidity up to semantic analysis (no code generation) and returns the typed AST
 * of every source, including imported libraries. Knows nothing about files: `readImport`
 * finds the libraries. `everything` also asks for the trees of fhEVM's own library files (slow).
 */
export function compileSources(
  solc: Solc,
  files: Record<string, string>,
  readImport: (path: string) => { contents: string } | { error: string },
  everything = false,
): CompileResult {
  const imported = new Set<string>();
  const run = (trees: string[]) =>
    JSON.parse(
      solc.compile(
        JSON.stringify({
          language: 'Solidity',
          sources: Object.fromEntries(Object.entries(files).map(([path, content]) => [path, { content }])),
          settings: { outputSelection: Object.fromEntries(trees.map((path) => [path, { '': ['ast'] }])) },
        }),
        {
          import: (path) => {
            imported.add(path);
            return readImport(path);
          },
        },
      ),
    );
  // A first pass without the libraries' trees is quick and finds out what is imported.
  const targets = Object.keys(files);
  let output = everything || !Object.values(files).some((text) => /fhevm/i.test(text)) ? run(['*']) : run(targets);
  if (imported.size && !output.errors?.some((e: { severity: string }) => e.severity === 'error') && !output.sources?.[[...imported][0]]?.ast)
    output = run([...targets, ...[...imported].filter((path) => !HEAVY.test(path))]);
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const e of output.errors ?? []) (e.severity === 'error' ? errors : warnings).push(e.formattedMessage ?? e.message);

  const compiled: Record<string, CompiledSource> = {};
  for (const [path, out] of Object.entries<{ ast?: CompiledSource['ast'] }>(output.sources ?? {})) {
    if (!out.ast) continue;
    const content = files[path] ?? (readImport(path) as { contents?: string }).contents ?? '';
    const lineStarts = [0];
    for (let i = 0; i < content.length; i++) if (content.charCodeAt(i) === 10) lineStarts.push(i + 1);
    compiled[path] = { path, content, ast: out.ast, lineStarts };
  }
  return { sources: compiled, errors, warnings, compiler: solc.version() };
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
