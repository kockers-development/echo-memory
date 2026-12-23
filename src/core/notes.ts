import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readText, withLock, writeAtomic } from './files.ts';
import { field, parse, stringify } from './frontmatter.ts';
import { COMPACT, compactAt, noteNames, readNotes, withSessions } from './records.ts';
import { scrub } from './scrub.ts';
import { type State, shortId } from './state.ts';
import { clip, localDate } from './words.ts';

const COMPACT_LIMIT = 20000;

export interface NoteBody {
  title: string;
  capture: 'agent' | 'extractive' | 'compact';
  sections: [string, string][];
}

export function notePath(state: State, dir: string, now = new Date()): string {
  const end = `_${shortId(state.session)}.md`;
  const known = noteNames(dir).find((name) => name.endsWith(end));
  return join(dir, 'sessions', known ?? `${localDate(now)}${end}`);
}

const PARTS = {
  request: '## Запрос',
  learned: '## Узнали',
  done: '## Сделано',
  next: '## Дальше',
};

export type Summary = { title?: string } & { [key in keyof typeof PARTS]?: string };

function savedSummary(path: string): Summary {
  const { fields, body } = parse(readText(path) ?? '');
  if (field(fields, 'capture') !== 'agent') return {};
  const out: Summary = { title: String(field(fields, 'description') ?? '') };
  const heads = Object.entries(PARTS) as [keyof typeof PARTS, string][];
  const lines = body.split('\n');
  const starts = lines.flatMap((line, at) =>
    line === COMPACT || heads.some(([, head]) => head === line) ? [at] : [],
  );
  for (const [key, head] of heads) {
    const at = starts.find((n) => lines[n] === head);
    if (at === undefined) continue;
    const end = starts.find((n) => n > at) ?? lines.length;
    out[key] = lines
      .slice(at + 1, end)
      .join('\n')
      .trim();
  }
  return out;
}

export function writeSummary(state: State, dir: string, input: Summary, now: Date): string {
  const old = savedSummary(notePath(state, dir, now));
  const get = (key: keyof Summary) =>
    (input[key]?.trim() || old[key] || '').replace(/^## /gm, '### ');
  if (!get('title')) throw new Error('итога этой сессии ещё нет: нужны title, done и next');
  const heads = Object.entries(PARTS) as [keyof typeof PARTS, string][];
  return writeNote(
    state,
    dir,
    {
      title: get('title'),
      capture: 'agent',
      sections: heads.map(([key, head]) => [head, get(key)]),
    },
    now,
  );
}

export const compactOf = (body: string) => {
  const at = compactAt(body);
  return at >= 0 ? body.slice(at).trim() : '';
};

export function writeNote(state: State, dir: string, note: NoteBody, now = new Date()): string {
  const path = notePath(state, dir, now);
  const old = readText(path);
  const kept = old && !note.sections.some(([h]) => h === COMPACT) ? compactOf(parse(old).body) : '';
  const body = [
    ...note.sections.map(([head, text]) => `${head}\n\n${text.trim() || '—'}`),
    ...(kept ? [kept] : []),
  ].join('\n\n');
  const text = stringify(
    {
      name: `session-${shortId(state.session)}`,
      description: clip(note.title, 100),
      metadata: {
        type: 'project',
        session_id: state.session,
        agent: state.agent || 'unknown',
        capture: note.capture,
        updated: now.toISOString(),
      },
    },
    body,
  );
  writeAtomic(path, scrub(text));
  state.note = path;
  return path;
}

export function refreshIndex(dir: string, change: (index: string) => string = (i) => i) {
  withLock(`index-${dir}`, () => {
    const path = join(dir, 'MEMORY.md');
    const before = readText(path);
    const base = (before ?? '# Память\n').replace(/\r\n/g, '\n');
    const after = withSessions(
      change(base),
      readNotes(dir, 10)
        .filter((n) => !n.draft)
        .slice(0, 3),
    );
    if (after !== before) writeAtomic(path, after);
  });
}

export function writeDraft(state: State, dir: string, now = new Date()): string | null {
  if (state.note && existsSync(state.note)) return null;
  if (existsSync(notePath(state, dir, now))) return null;
  const files = state.touched.filter((f) => !/[\\/]\.echo-memory[\\/]/.test(f));
  const recent = state.recent.map(
    (t) => `- **${t.role === 'user' ? 'Пользователь' : 'Агент'}:** ${t.text.replace(/\s+/g, ' ')}`,
  );
  return writeNote(
    state,
    dir,
    {
      title: `Черновик: ${clip((state.first ?? 'сессия без итога').split('\n')[0] ?? '', 80)}`,
      capture: 'extractive',
      sections: [
        ['## Первый запрос', state.first ?? ''],
        ['## Последние реплики', recent.join('\n')],
        ['## Тронутые файлы', files.map((f) => `- \`${f}\``).join('\n')],
      ],
    },
    now,
  );
}

export function writeCompact(state: State, dir: string, summary: string, now = new Date()): string {
  const path = notePath(state, dir, now);
  const text = scrub(summary)
    .replace(/<\/?(?:analysis|summary)>/g, '')
    .replace(/^## /gm, '### ')
    .trim()
    .slice(0, COMPACT_LIMIT);
  const block = `${COMPACT}\n\n${text}`;
  if (existsSync(path)) {
    const old = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
    const at = compactAt(old);
    writeAtomic(path, `${(at >= 0 ? old.slice(0, at) : old).trimEnd()}\n\n${block}\n`);
    state.note = path;
    return path;
  }
  return writeNote(
    state,
    dir,
    {
      title: (state.first ?? 'Сводка при сжатии').split('\n')[0] ?? '',
      capture: 'compact',
      sections: [[COMPACT, block.slice(COMPACT.length)]],
    },
    now,
  );
}
