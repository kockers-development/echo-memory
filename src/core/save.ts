import { existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { readText, stateDir, withLock, writeAtomic } from './files.ts';
import { type Fields, field, parse, stringify } from './frontmatter.ts';
import { refreshIndex, type Summary, writeSummary } from './notes.ts';
import { readRecords, recordNames, withRecord } from './records.ts';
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
import { type State, saveState, trackEdits } from './state.ts';
import { tokens } from './stem.ts';
import { clip, localDate, unmute } from './words.ts';

export const KINDS = ['decision', 'gotcha', 'bugfix', 'feature', 'discovery'] as const;
const RESERVED = /^(memory|con|prn|aux|nul|com\d|lpt\d)$/;

export interface SaveInput {
  session?: Summary & { id?: string };
  records?: RecordInput[];
  project?: string;
}

export interface RecordInput {
  name: string;
  title?: string;
  body?: string;
  replace?: { old?: string; new?: string };
  kind?: string;
  type?: string;
  files?: string[];
  pinned?: boolean;
}

const plainName = (raw: string) =>
  raw
    .trim()
    .replace(/\.md$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

export function recordName(raw: string): string {
  const name = plainName(raw);
  if (!name) throw new Error(`у записи нет имени: «${raw}»`);
  return RESERVED.test(name) ? `${name}-record` : name;
}

function fileName(dir: string, raw: string): string {
  const name = recordName(raw);
  const given = raw.trim().replace(/\.md$/i, '');
  const names = recordNames(dir).map((file) => file.slice(0, -3));
  return names.find((n) => n === given) ?? names.find((n) => plainName(n) === name) ?? name;
}

function targetFor(files: string[], place: Place): Place {
  if (!files.length || !place.path) return place;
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

function fromRoot(file: string, home: Place, place: Place): string {
  if (!home.path || !place.path) return file;
  const path = relative(place.path, resolve(home.path, file));
  return !path || path.startsWith('..') || isAbsolute(path) ? file : path.replace(/\\/g, '/');
}

function replaced(body: string, name: string, change: { old?: string; new?: string }): string {
  const old = unmute(change.old ?? '');
  const at = old ? body.indexOf(old) : -1;
  if (at < 0) {
    throw new Error(
      `в записи «${name}» нет текста «${clip(old, 80)}». Сверь его через memory_read`,
    );
  }
  if (body.indexOf(old, at + 1) >= 0) {
    throw new Error(`в записи «${name}» текст «${clip(old, 80)}» встречается не один раз`);
  }
  return body.slice(0, at) + unmute(change.new ?? '') + body.slice(at + old.length);
}

interface Saved {
  id: string;
  name: string;
  project: string;
  fresh: boolean;
  lines: string[];
}

function saveRecord(input: RecordInput, home: Place, now: Date): Saved {
  const given = Array.isArray(input.files) ? input.files.map((f) => scrub(String(f))) : undefined;
  const place = targetFor(given ?? [], home);
  const project = register(place);
  const dir = memoryDir(project.id);
  const name = fileName(dir, String(input.name ?? ''));
  const path = join(dir, `${name}.md`);
  return withLock(`record-${project.id}-${name}`, () => {
    const old = readText(path);
    const before = old === null ? null : parse(old);
    const get = (key: string) => (before ? field(before.fields, key) : undefined);
    if (!before && !(input.title?.trim() && input.body?.trim())) {
      const all = loadProjects();
      const other = all.filter((p) => existsSync(join(memoryDir(p.id), `${name}.md`)));
      const names = other.map((p) => label(p, all)).join(', ');
      throw new Error(
        `записи «${name}» в памяти «${label(project, all)}» нет${names ? `, есть в: ${names} — передай project` : ', а новой нужны title и body'}`,
      );
    }
    const title = clip(
      scrub(unmute(input.title?.trim() ?? '') || String(get('description') ?? name)),
      200,
    );
    const text = input.body?.trim() ? unmute(input.body) : (before?.body ?? '');
    const body = scrub(input.replace ? replaced(text, name, input.replace) : text);
    if (!body.trim()) throw new Error(`запись «${name}» осталась бы пустой`);
    const weight = Number(get('importance')) || 2;
    const seen = before ? (Number(get('seen')) || 1) + 1 : 1;
    const fact = seen >= 2;
    const files = given?.map((f) => fromRoot(f, home, place)) ?? get('files');
    const kind = KINDS.includes(input.kind as (typeof KINDS)[number]) ? input.kind : get('kind');
    const metadata: Fields = {
      ...((before?.fields.metadata as Fields | undefined) ?? {}),
      type: input.type ?? get('type') ?? 'project',
      kind: kind ?? 'discovery',
      status: fact ? 'fact' : 'observation',
      seen,
      importance: input.pinned ? 3 : input.pinned === false ? Math.min(weight, 2) : weight,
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
          `«${name}» похожа на «${twin}». Если они об одном, сообщи пользователю: объединит команда tidy.`,
        );
      }
    }
    writeAtomic(path, stringify({ name, description: title, metadata }, body));
    refreshIndex(dir, (index) => withRecord(index, { name, title, fact }));
    return {
      id: project.id,
      name,
      project: label(project, loadProjects()),
      fresh: old === null,
      lines,
    };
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
  if (!Array.isArray(records)) throw new Error('records — это массив записей');
  const { id: _, ...summary } = input.session ?? {};
  const summed = Object.values(summary).some((v) => typeof v === 'string' && v.trim());
  if (!summed && !records.length) {
    throw new Error('нечего сохранять: нужны session или records');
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
  const here = locate(state.cwd).id;
  const report = new Set(state.saved ?? []);
  for (const s of saved) {
    out.push(`${s.fresh ? 'Новая запись' : 'Обновлена'}: ${s.project}:${s.name}`, ...s.lines);
    const shown = s.id === here ? s.name : `${s.project}:${s.name}`;
    if (!report.has(`добавлена ${shown}`)) {
      report.add(`${s.fresh ? 'добавлена' : 'обновлена'} ${shown}`);
    }
  }
  if (summed) {
    try {
      const dir = memoryDir(register(place).id);
      out.push(`Итог сессии сохранён: ${writeSummary(state, dir, summary, now)}`);
      refreshIndex(dir);
      trackEdits(state);
      state.noted = state.prompts;
      state.ignored = 0;
      state.edited = false;
      report.add('сохранён итог сессии');
    } catch (error) {
      failed.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (report.size) state.saved = [...report];
  saveState(state);
  if (failed.length) out.push(...failed.map((f) => `Не сохранено: ${f}`));
  return out.join('\n');
}
