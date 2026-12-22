export type Value = string | number | null | Value[] | { [key: string]: Value };
export type Fields = Record<string, Value>;

export interface Parsed {
  fields: Fields;
  body: string;
  error: string | null;
}

const isMap = (v: Value | undefined): v is Record<string, Value> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function scalar(raw: string): Value {
  const trimmed = raw.trim();
  const quoted = /^(['"])(.*)\1(?:\s+#.*)?$/.exec(trimmed);
  if (quoted) return quoted[2] ?? '';
  const value = trimmed.replace(/\s+#.*$/, '').trim();
  if (/^\[.*\]$/.test(value)) {
    return value
      .slice(1, -1)
      .split(',')
      .map((v) => scalar(v))
      .filter((v) => v !== '');
  }
  if (/^-?\d+$/.test(value)) return Number(value);
  if (value === 'null' || value === '~') return null;
  return value;
}

function unfold(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const block = /^(\s*)([\w-]+):\s*[>|][+-]?\s*$/.exec(line);
    if (!block) {
      out.push(line);
      continue;
    }
    const depth = block[1]?.length ?? 0;
    const text: string[] = [];
    while (i + 1 < lines.length) {
      const next = lines[i + 1] ?? '';
      if (next.trim() && next.length - next.trimStart().length <= depth) break;
      if (next.trim()) text.push(next.trim());
      i += 1;
    }
    out.push(`${block[1]}${block[2]}: "${text.join(' ')}"`);
  }
  return out;
}

export function parse(text: string): Parsed {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return { fields: {}, body: normalized, error: null };
  const end = normalized.indexOf('\n---', 3);
  if (end < 0) return { fields: {}, body: normalized, error: 'frontmatter is not closed' };
  const fields: Fields = {};
  let key: string | null = null;
  let sub: string | null = null;
  const lines = unfold(normalized.slice(4, end).split('\n'));
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    const item = /^\s+-\s*(.*)$/.exec(line);
    const pair = /^\s*([\w-]+):\s*(.*)$/.exec(line);
    if (item && key) {
      const map = fields[key];
      const nested = sub !== null && indent > 2 && isMap(map);
      const target = nested ? map : fields;
      const name = nested && sub ? sub : key;
      const list = target[name];
      const next = Array.isArray(list) ? list : [];
      next.push(scalar(item[1] ?? ''));
      target[name] = next;
    } else if (pair && indent > 0 && key) {
      const map = isMap(fields[key]) ? (fields[key] as Record<string, Value>) : {};
      fields[key] = map;
      sub = pair[1] ?? '';
      map[sub] = pair[2]?.trim() ? scalar(pair[2]) : null;
    } else if (pair && indent === 0) {
      key = pair[1] ?? '';
      sub = null;
      fields[key] = pair[2]?.trim() ? scalar(pair[2]) : null;
    }
  }
  const body = normalized.slice(end + 4).replace(/^[^\n]*\n/, '');
  return { fields, body, error: null };
}

export function field(fields: Fields, key: string): Value | undefined {
  const meta = fields.metadata;
  if (isMap(meta) && meta[key] !== undefined) return meta[key];
  return fields[key];
}

function plain(value: Value): string {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  const text = String(value).replace(/\s+/g, ' ').trim();
  const risky = /^[\s\-?:,[\]{}#&*!|>'"%@`]|: | #|:$/.test(text) || /^(-?\d+|null|~|)$/.test(text);
  return risky ? `"${text.replace(/"/g, "'")}"` : text;
}

function pairs(fields: Fields, indent: string): string[] {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) {
      const items = value.map(plain);
      if (items.some((i) => /[,[\]]/.test(i))) {
        lines.push(`${indent}${key}:`, ...items.map((i) => `${indent}  - ${i}`));
      } else lines.push(`${indent}${key}: [${items.join(', ')}]`);
    } else if (isMap(value)) {
      lines.push(`${indent}${key}:`, ...pairs(value, `${indent}  `));
    } else lines.push(`${indent}${key}: ${plain(value)}`.trimEnd());
  }
  return lines;
}

export function stringify(fields: Fields, body: string): string {
  return `---\n${pairs(fields, '').join('\n')}\n---\n\n${body.trim()}\n`;
}
