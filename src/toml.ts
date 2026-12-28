// The part of TOML that foundry.toml uses: tables, strings, numbers, booleans, arrays and inline tables.

export type Toml = { [key: string]: TomlValue };
export type TomlValue = string | number | boolean | TomlValue[] | Toml;

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' };

export function parseToml(text: string): Toml {
  const root: Toml = {};
  let table = root;
  let i = 0;
  const fail = (what: string): never => {
    throw new Error(`line ${text.slice(0, i).split('\n').length}: ${what}`);
  };
  /** Skips blanks and comments, and line ends too when `lines` is set. */
  const blank = (lines: boolean) => {
    for (;;) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\r' || (lines && c === '\n')) i++;
      else if (c === '#') while (i < text.length && text[i] !== '\n') i++;
      else return;
    }
  };
  const quoted = (): string => {
    const q = text[i];
    const triple = text.startsWith(q.repeat(3), i);
    const end = triple ? q.repeat(3) : q;
    i += end.length;
    let out = '';
    while (!text.startsWith(end, i)) {
      if (i >= text.length || (!triple && text[i] === '\n')) fail('this string has no end');
      if (q === '"' && text[i] === '\\') {
        out += ESCAPES[text[i + 1]] ?? text[i + 1];
        i += 2;
      } else out += text[i++];
    }
    i += end.length;
    return out;
  };
  const key = (): string[] => {
    const path: string[] = [];
    for (;;) {
      blank(false);
      if (text[i] === '"' || text[i] === "'") path.push(quoted());
      else {
        const m = /^[\w-]+/.exec(text.slice(i, i + 200)) ?? fail('expected a name');
        path.push(m[0]);
        i += m[0].length;
      }
      blank(false);
      if (text[i] !== '.') return path;
      i++;
    }
  };
  const descend = (from: Toml, path: string[]): Toml => {
    let at = from;
    for (const k of path) {
      const next = at[k];
      if (Array.isArray(next)) at = next[next.length - 1] as Toml;
      else if (next && typeof next === 'object') at = next;
      else {
        const fresh: Toml = {};
        at[k] = fresh;
        at = fresh;
      }
    }
    return at;
  };
  const assign = (into: Toml) => {
    const path = key();
    if (text[i] !== '=') fail('expected "="');
    i++;
    descend(into, path.slice(0, -1))[path[path.length - 1]] = value();
  };
  const value = (): TomlValue => {
    blank(false);
    const c = text[i];
    if (c === '"' || c === "'") return quoted();
    if (c === '[') {
      const list: TomlValue[] = [];
      for (i++; ; ) {
        blank(true);
        if (text[i] === ']') break;
        list.push(value());
        blank(true);
        if (text[i] === ',') i++;
        else if (text[i] !== ']') fail('expected "," or "]"');
      }
      i++;
      return list;
    }
    if (c === '{') {
      const inline: Toml = {};
      for (i++; ; ) {
        blank(true);
        if (text[i] === '}') break;
        assign(inline);
        blank(true);
        if (text[i] === ',') i++;
        else if (text[i] !== '}') fail('expected "," or "}"');
      }
      i++;
      return inline;
    }
    const m = /^[^\s,\]}#]+/.exec(text.slice(i, i + 200)) ?? fail('expected a value');
    i += m[0].length;
    if (m[0] === 'true' || m[0] === 'false') return m[0] === 'true';
    const n = Number(m[0].replaceAll('_', ''));
    return Number.isNaN(n) ? m[0] : n;
  };

  for (;;) {
    blank(true);
    if (i >= text.length) return root;
    if (text[i] === '[') {
      const many = text[i + 1] === '[';
      i += many ? 2 : 1;
      const path = key();
      if (!text.startsWith(many ? ']]' : ']', i)) fail('expected "]"');
      i += many ? 2 : 1;
      if (many) {
        const parent = descend(root, path.slice(0, -1));
        const name = path[path.length - 1];
        table = {};
        if (Array.isArray(parent[name])) parent[name].push(table);
        else parent[name] = [table];
      } else table = descend(root, path);
    } else assign(table);
  }
}
