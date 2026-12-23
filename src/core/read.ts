import { join } from 'node:path';
import { readText } from './files.ts';
import { parse } from './frontmatter.ts';
import { compactOf } from './notes.ts';
import { compactAt } from './records.ts';
import { findProject, inside, label, loadProjects, memoryDir } from './registry.ts';

const TOTAL_LIMIT = 40000;
const EACH_LIMIT = 16000;

interface Found {
  id: string;
  path: string;
  text: string;
}

const COMPACT_ID = '#compact';

function withoutCompact(id: string, text: string): string {
  const { body } = parse(text);
  const compact = compactOf(body);
  if (!compact || compact === body.trim()) return text;
  const size = Math.ceil(compact.length / 1000);
  return `${text.slice(0, compactAt(text)).trim()}\n\nЕщё есть сводка при сжатии, около ${size} тыс. знаков: memory_read(ids: ["${id}${COMPACT_ID}"])`;
}

function open(project: string, given: string, id: string): Found | null {
  const dir = memoryDir(project);
  const only = given.endsWith(COMPACT_ID);
  const ref = only ? given.slice(0, -COMPACT_ID.length) : given;
  const path = join(dir, `${ref}.md`);
  const source = inside(dir, path) ? readText(path)?.replace(/\r\n/g, '\n') : null;
  if (typeof source !== 'string') return null;
  if (only) {
    const text = compactOf(parse(source).body);
    return text ? { id, path, text } : null;
  }
  return { id, path, text: ref.startsWith('sessions/') ? withoutCompact(id, source) : source };
}

export function readIds(ids: string[], own: string | null): string {
  const projects = loadProjects();
  let room = TOTAL_LIMIT;
  const out: string[] = [];
  for (const raw of ids) {
    const at = raw.lastIndexOf(':');
    const ref = raw
      .slice(at + 1)
      .replace(/\\/g, '/')
      .replace(/\.md$/, '');
    let project = own;
    if (at > 0) {
      try {
        project = findProject(raw.slice(0, at), projects)?.id ?? null;
      } catch (error) {
        out.push(`# ${raw}\n${error instanceof Error ? error.message : error}`);
        continue;
      }
    }
    let found = project ? open(project, ref, raw) : null;
    if (!found && at < 0) {
      const all = projects.flatMap((p) => open(p.id, ref, `${label(p, projects)}:${ref}`) ?? []);
      if (all.length > 1) {
        out.push(`# ${raw}\nЕсть в нескольких проектах: ${all.map((f) => f.id).join(', ')}.`);
        continue;
      }
      found = all[0] ?? null;
    }
    if (!found) {
      out.push(`# ${raw}\nНет такой записи. Возьми id из memory_search.`);
      continue;
    }
    const { id, path, text } = found;
    const limit = Math.min(EACH_LIMIT, room);
    if (limit <= 0) {
      out.push(`# ${id}\nНе поместилась — запроси отдельным вызовом.`);
      continue;
    }
    const cut = text.length > limit;
    out.push(`# ${id}\n${text.slice(0, limit).trim()}${cut ? `\n… дальше в файле ${path}` : ''}`);
    room -= Math.min(text.length, limit);
  }
  return out.join('\n\n');
}
