import { join } from 'node:path';
import { readText } from './files.ts';
import { findProject, inside, loadProjects, memoryDir } from './registry.ts';

const TOTAL_LIMIT = 40000;
const EACH_LIMIT = 16000;

export function readIds(ids: string[], own: string | null): string {
  const projects = loadProjects();
  let room = TOTAL_LIMIT;
  const out: string[] = [];
  for (const raw of ids) {
    const at = raw.lastIndexOf(':');
    const project = at > 0 ? findProject(raw.slice(0, at), projects)?.id : own;
    const ref = raw
      .slice(at + 1)
      .replace(/\\/g, '/')
      .replace(/\.md$/, '');
    const dir = project ? memoryDir(project) : null;
    const path = dir ? join(dir, `${ref}.md`) : null;
    const text = path && dir && inside(dir, path) ? readText(path) : null;
    if (text === null) {
      out.push(`# ${raw}\nНет такой записи. Возьми id из memory_search.`);
      continue;
    }
    const limit = Math.min(EACH_LIMIT, room);
    if (limit <= 0) {
      out.push(`# ${raw}\nНе поместилась — запроси отдельным вызовом.`);
      continue;
    }
    const cut = text.length > limit;
    out.push(`# ${raw}\n${text.slice(0, limit).trim()}${cut ? `\n… дальше в файле ${path}` : ''}`);
    room -= Math.min(text.length, limit);
  }
  return out.join('\n\n');
}
