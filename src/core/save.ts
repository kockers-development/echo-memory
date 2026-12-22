import { join, resolve } from 'node:path';
import { readText, stateDir, withLock, writeAtomic } from './files.ts';
import { type Fields, field, parse, stringify } from './frontmatter.ts';
import { refreshIndex, writeNote } from './notes.ts';
import { readRecords, withRecord } from './records.ts';
import {
  findProject,
  inside,
  label,
  loadProjects,
  locate,
  memoryDir,
  type Place,
  placeOf,
  register,
} from './registry.ts';
import { scrub } from './scrub.ts';
import { type State, saveState } from './state.ts';
import { tokens } from './stem.ts';
import { clip, localDate } from './words.ts';

export const KINDS = ['decision', 'gotcha', 'bugfix', 'feature', 'discovery'] as const;
const RESERVED = /^(memory|con|prn|aux|nul|com\d|lpt\d)$/;

export interface SaveInput {
  session?: {
    id?: string;
    title?: string;
    request?: string;
    learned?: string;
    done?: string;
    next?: string;
  };
  records?: RecordInput[];
  project?: string;
}

export interface RecordInput {
  name: string;
  title: string;
  body: string;
  kind?: string;
  type?: string;
  files?: string[];
  pinned?: boolean;
}

export function recordName(raw: string): string {
  const name = raw
    .trim()
    .replace(/\.md$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (!name) throw new Error(`у записи нет имени: «${raw}»`);
  return RESERVED.test(name) ? `${name}-record` : name;
}

function targetFor(files: string[], place: Place): Place {
  if (!files.length) return place;
  const paths = files.map((f) => resolve(place.path, f));
  const owner = loadProjects()
    .filter((p) => p.path && inside(place.path, p.path))
    .filter((p) => paths.every((f) => p.path && inside(p.path, f)))
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0];
  return owner ? placeOf(owner) : place;
}

function similar(dir: string, name: string, title: string): string | null {
  const mine = new Set(tokens(`${title} ${name}`));
  let best: string | null = null;
  let top = 0.6;
  for (const r of readRecords(dir)) {
    if (r.name === name || r.into) continue;
    const theirs = new Set(tokens(`${r.title} ${r.name}`));
    const common = [...mine].filter((t) => theirs.has(t)).length;
    const share = common / Math.min(mine.size, theirs.size);
    if (common >= 3 && share >= top) {
      top = share;
      best = r.name;
    }
  }
  return best;
}

interface Saved {
  name: string;
  project: string;
  fresh: boolean;
  lines: string[];
}

function saveRecord(input: RecordInput, home: Place, now: Date): Saved {
  const name = recordName(input.name);
  if (!input.title?.trim() || !input.body?.trim()) {
    throw new Error(`записи «${name}» нужны title и body`);
  }
  const place = targetFor(input.files ?? [], home);
  const project = register(place);
  const dir = memoryDir(project.id);
  const path = join(dir, `${name}.md`);
  const title = clip(scrub(input.title), 200);
  const body = scrub(input.body);
  return withLock(`record-${project.id}-${name}`, () => {
    const old = readText(path);
    const before = old === null ? null : parse(old);
    const get = (key: string) => (before ? field(before.fields, key) : undefined);
    const seen = before ? (Number(get('seen')) || 1) + 1 : 1;
    const fact = seen >= 2;
    const files = input.files ?? get('files');
    const kind = KINDS.includes(input.kind as (typeof KINDS)[number]) ? input.kind : get('kind');
    const metadata: Fields = {
      ...((before?.fields.metadata as Fields | undefined) ?? {}),
      type: input.type ?? get('type') ?? 'project',
      kind: kind ?? 'discovery',
      status: fact ? 'fact' : 'observation',
      seen,
      importance: input.pinned ? 3 : (get('importance') ?? 2),
      ...(Array.isArray(files) && files.length ? { files } : {}),
      updated: localDate(now),
    };
    const lines: string[] = [];
    if (old !== null && before) {
      const stamp = now.toISOString().replace(/[:.]/g, '-');
      const copy = join(stateDir(), 'replaced', project.id, `${name}.${stamp}.md`);
      writeAtomic(copy, old);
      if (body.trim().length < before.body.trim().length * 0.6) {
        lines.push(
          `Новый текст «${name}» заметно короче прежнего. Если что-то потерялось — прежняя версия: ${copy}`,
        );
      }
    } else {
      const twin = similar(dir, name, title);
      if (twin) {
        lines.push(
          `«${name}» похожа на «${twin}». Если они об одном, сообщи пользователю: объединит /tidy.`,
        );
      }
    }
    writeAtomic(path, stringify({ name, description: title, metadata }, body));
    refreshIndex(dir, (index) => withRecord(index, { name, title, fact }));
    return { name, project: label(project, loadProjects()), fresh: old === null, lines };
  });
}

export function save(input: SaveInput, state: State, now = new Date()): string {
  const named = input.project ? findProject(input.project) : null;
  if (input.project && !named)
    throw new Error(
      `проекта «${input.project}» в памяти нет. Не передавай project — сохранится в текущий`,
    );
  const place = named ? placeOf(named) : locate(state.cwd);
  const records = input.records ?? [];
  const session = input.session;
  if (!session?.title?.trim() && !records.length) {
    throw new Error('нечего сохранять: нужны session.title или records');
  }
  const out: string[] = [];
  const saved: Saved[] = [];
  const failed: string[] = [];
  for (const record of records) {
    try {
      saved.push(saveRecord(record, place, now));
    } catch (error) {
      failed.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (session?.title?.trim()) {
    const project = register(place);
    const dir = memoryDir(project.id);
    const path = writeNote(
      state,
      dir,
      {
        title: session.title,
        capture: 'agent',
        sections: [
          ['## Запрос', session.request ?? ''],
          ['## Узнали', session.learned ?? ''],
          ['## Сделано', session.done ?? ''],
          ['## Дальше', session.next ?? ''],
        ],
      },
      now,
    );
    refreshIndex(dir);
    state.noted = state.prompts;
    state.ignored = 0;
    out.push(`Итог сессии сохранён: ${path}`);
  }
  state.saved = [...(state.saved ?? []), ...saved.filter((s) => s.fresh).map((s) => s.name)];
  saveState(state);
  for (const s of saved) {
    out.push(`${s.fresh ? 'Новая запись' : 'Обновлена'}: ${s.project}:${s.name}`, ...s.lines);
  }
  if (failed.length) out.push(...failed.map((f) => `Не сохранено: ${f}`));
  return out.join('\n');
}
