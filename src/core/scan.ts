import { basename } from 'node:path';
import {
  alive,
  changeProjects,
  describe,
  folders,
  loadProjects,
  type Project,
  pathForSlug,
  slug,
} from './registry.ts';

function nameFromSlug(id: string): string {
  const parts = id.split('-');
  for (let n = parts.length - 1; n > 0; n -= 1) {
    const parent = pathForSlug(parts.slice(0, n).join('-'));
    if (parent) return id.slice(slug(parent).length).replace(/^-+/, '').replace(/-/g, ' ');
  }
  return id;
}

export function scan(): { added: Project[]; lost: Project[] } {
  const known = new Set(loadProjects().map((p) => p.id.toLowerCase()));
  const added: Project[] = folders()
    .filter((id) => !known.has(id.toLowerCase()))
    .map((id) => {
      const path = pathForSlug(id);
      return path ? describe({ id, path }) : { id, path: null, name: nameFromSlug(id) };
    });
  if (added.length) {
    changeProjects((all) => {
      const now = new Set(all.map((p) => p.id.toLowerCase()));
      all.push(...added.filter((p) => !now.has(p.id.toLowerCase())));
    });
  }
  const lost = loadProjects().filter((p) => !alive(p) && p.status !== 'archived');
  return { added, lost };
}

export const shown = (p: Project) => p.name ?? (p.path ? basename(p.path) : p.id);
