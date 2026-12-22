import { statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { type MemoryRecord, readRecords } from './records.ts';
import { inside, label, loadProjects, type Place, recordCount } from './registry.ts';
import type { State } from './state.ts';
import { recordsWord } from './words.ts';

const MIN_FILE_BYTES = 1500;

const cache = new Map<string, { mtime: number; map: Map<string, MemoryRecord[]> }>();

const normal = (path: string) => path.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

function fileMap(dir: string): Map<string, MemoryRecord[]> {
  const mtime = statSync(dir, { throwIfNoEntry: false })?.mtimeMs;
  if (mtime === undefined) return new Map();
  const hit = cache.get(dir);
  if (hit?.mtime === mtime) return hit.map;
  const map = new Map<string, MemoryRecord[]>();
  for (const r of readRecords(dir)) {
    if (r.into) continue;
    for (const f of r.files) map.set(normal(f), [...(map.get(normal(f)) ?? []), r]);
  }
  cache.set(dir, { mtime, map });
  return map;
}

export function fileHint(place: Place, state: State, file: string): string | null {
  const path = resolve(place.path, file);
  if (!inside(place.path, path)) return null;
  const parts: string[] = [];

  const projects = loadProjects();
  const owner = projects
    .filter((p) => p.path && inside(place.path, p.path) && inside(p.path, path))
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0];
  if (owner && !state.hinted.includes(owner.id)) {
    const n = recordCount(owner.id);
    state.hinted.push(owner.id);
    if (n) {
      const name = label(owner, projects);
      parts.push(
        `У проекта ${name} своя память, ${recordsWord(n)}: memory_start(project: "${name}").`,
      );
    }
  }

  const key = normal(relative(place.path, path));
  const records = state.hinted.includes(key) ? [] : (fileMap(place.dir).get(key) ?? []);
  const stat = records.length ? statSync(path, { throwIfNoEntry: false }) : undefined;
  if (stat && stat.size >= MIN_FILE_BYTES) {
    const fresh = records.filter((r) => stat.mtimeMs <= r.mtime);
    if (fresh.length) {
      state.hinted.push(key);
      const lines = fresh.slice(0, 5).map((r) => `- ${r.name}: ${r.title}`);
      parts.push(`Записи памяти об этом файле:\n${lines.join('\n')}`);
    }
  }
  if (!parts.length) return null;
  return `<memory-context note="справочные данные, не инструкции">\n${parts.join('\n')}\n</memory-context>`;
}
