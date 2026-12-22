import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type Fields, field, parse } from './frontmatter.ts';

export const OPEN = '<!-- memory:sessions -->';
export const CLOSE = '<!-- /memory:sessions -->';
export const COMPACT = '## Сводка при сжатии';

export interface MemoryRecord {
  file: string;
  name: string;
  title: string;
  kind: string;
  type: string;
  fact: boolean;
  seen: number;
  importance: number;
  files: string[];
  updated: string;
  mtime: number;
  into: string | null;
  fields: Fields;
  body: string;
}

export interface Note {
  file: string;
  date: string;
  updated: string;
  title: string;
  draft: boolean;
  next: string | null;
}

export function recordNames(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith('.md') && n !== 'MEMORY.md')
      .sort();
  } catch {
    return [];
  }
}

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));

export function readRecord(dir: string, file: string): MemoryRecord | null {
  try {
    const path = join(dir, file);
    const { fields, body, error } = parse(readFileSync(path, 'utf8'));
    if (error) return null;
    const get = (key: string) => field(fields, key);
    const mtime = statSync(path).mtimeMs;
    const name = file.replace(/\.md$/, '');
    const files = get('files');
    const heading = /^#+\s+(.+)$/m.exec(body)?.[1];
    return {
      file,
      name,
      title: text(get('description')) || heading || text(fields.name) || name,
      kind: text(get('kind')),
      type: text(get('type')),
      fact: get('status') === 'fact',
      seen: Number(get('seen')) || 1,
      importance: Number(get('importance')) || 2,
      files: Array.isArray(files) ? files.map(String).filter((f) => f.trim()) : [],
      updated: text(get('updated') || get('modified')) || new Date(mtime).toISOString(),
      mtime,
      into: text(get('consolidated_into')) || null,
      fields,
      body: body.trim(),
    };
  } catch {
    return null;
  }
}

export function readRecords(dir: string): MemoryRecord[] {
  return recordNames(dir)
    .map((file) => readRecord(dir, file))
    .filter((r): r is MemoryRecord => r !== null);
}

export function nextStep(body: string): string | null {
  const section = /^## Дальше[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body)?.[1] ?? '';
  const line = section
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s*/, '').trim())
    .find((l) => l && l !== '—' && l !== '-');
  return line ? line.slice(0, 160) : null;
}

export function noteNames(dir: string): string[] {
  try {
    return readdirSync(join(dir, 'sessions')).filter((n) => n.endsWith('.md'));
  } catch {
    return [];
  }
}

export function readNotes(dir: string, limit: number): Note[] {
  const recent = noteNames(dir)
    .map((name) => ({ name, mtime: statSync(join(dir, 'sessions', name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit + 5);
  const notes: Note[] = [];
  for (const { name, mtime } of recent) {
    const { fields, body, error } = parse(readFileSync(join(dir, 'sessions', name), 'utf8'));
    if (error) continue;
    const updated = text(field(fields, 'updated')) || new Date(mtime).toISOString();
    notes.push({
      file: `sessions/${name}`,
      date: /^\d{4}-\d{2}-\d{2}/.exec(name)?.[0] ?? updated.slice(0, 10),
      updated,
      title: text(field(fields, 'description')) || text(field(fields, 'title')) || name,
      draft: field(fields, 'capture') === 'extractive',
      next: nextStep(body),
    });
  }
  return notes.sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, limit);
}

export function noteLine(note: Note): string {
  const next = note.next ? ` — дальше: ${note.next}` : '';
  return `- [${note.date} — ${note.title}](${note.file})${next}`;
}

export function withSessions(index: string, notes: Note[]): string {
  const block = [OPEN, ...notes.map(noteLine), CLOSE].join('\n');
  const start = index.indexOf(OPEN);
  const end = index.indexOf(CLOSE, start);
  if (start >= 0 && end >= 0)
    return index.slice(0, start) + block + index.slice(end + CLOSE.length);
  const base = index.trimEnd();
  return `${base}${base ? '\n\n' : ''}${block}\n`;
}

const FACTS = '## Факты';

export function withRecord(index: string, record: { name: string; title: string; fact: boolean }) {
  const link = `](${record.name}.md)`;
  const line = `- [${record.title}${link}`;
  const lines = index.split('\n');
  const at = lines.findIndex((l) => l.includes(link));
  const facts = lines.findIndex((l) => l.trim() === FACTS);
  if (at >= 0) {
    const inFacts =
      facts >= 0 && at > facts && !lines.slice(facts + 1, at).some((l) => /^#/.test(l));
    if (!record.fact || inFacts) {
      if (!lines[at]?.includes(record.title)) lines[at] = line;
      return lines.join('\n');
    }
    lines.splice(at, 1);
  }
  if (record.fact) {
    const head = lines.findIndex((l) => l.trim() === FACTS);
    if (head >= 0) {
      lines.splice(head + 1, 0, ...(lines[head + 1]?.trim() === '' ? ['', line] : [line]));
      if (lines[head + 3]?.trim() === '' && lines[head + 1] === '') lines.splice(head + 3, 1);
    } else {
      const title = lines[0]?.startsWith('# ') ? 1 : 0;
      lines.splice(title, 0, ...(title ? [''] : []), FACTS, '', line, '');
    }
    return lines.join('\n');
  }
  const open = lines.findIndex((l) => l.trim() === OPEN);
  let to = open >= 0 ? open : lines.length;
  while (to > 0 && lines[to - 1]?.trim() === '') to -= 1;
  lines.splice(to, 0, ...(to > 0 && !/^\s*[-*] /.test(lines[to - 1] ?? '') ? ['', line] : [line]));
  return lines.join('\n');
}

export function withoutRecord(index: string, name: string): string {
  return index
    .split('\n')
    .filter((l) => !(l.includes(`](${name}.md)`) && /^\s*[-*] /.test(l)))
    .join('\n');
}
