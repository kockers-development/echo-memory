import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { home, readJson, withLock, writeAtomic } from './files.ts';
import { firstCommit, gitRoot, remoteOf } from './git.ts';

export interface Project {
  id: string;
  path: string | null;
  name?: string;
  remote?: string | null;
  root?: string | null;
  aliases?: string[];
  status?: 'archived';
}

export interface Place {
  id: string;
  path: string;
  dir: string;
  project: Project | null;
  copyOf?: Project;
  maybe?: Project;
}

const file = () => join(home(), 'projects.json');
const key = (path: string) => resolve(path).toLowerCase();
export const same = (a: string, b: string) => key(a) === key(b);
export const inside = (parent: string, child: string) =>
  key(child).startsWith(key(parent).replace(/[\\/]$/, '') + sep);

export const slug = (path: string) => path.replace(/[^A-Za-z0-9]/g, '-');
export const memoryDir = (id: string) => join(home(), id, 'memory');

export function loadProjects(): Project[] {
  return readJson<{ projects: Project[] }>(file())?.projects ?? [];
}

export function changeProjects<T>(change: (projects: Project[]) => T): T {
  return withLock('registry', () => {
    const projects = loadProjects();
    const result = change(projects);
    projects.sort((a, b) => a.id.localeCompare(b.id));
    writeAtomic(file(), `${JSON.stringify({ version: 1, projects }, null, 2)}\n`);
    return result;
  });
}

export const alive = (p: Project) => p.path !== null && existsSync(p.path);

export function folders(): string[] {
  try {
    return readdirSync(home(), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

export function recordCount(id: string): number {
  try {
    return readdirSync(memoryDir(id)).filter((n) => n.endsWith('.md') && n !== 'MEMORY.md').length;
  } catch {
    return 0;
  }
}

const baseName = (p: Project) => p.name ?? (p.path ? basename(p.path) || p.path : p.id);

export function label(project: Project, projects: Project[]): string {
  const name = baseName(project);
  const twins = projects.filter((p) => baseName(p).toLowerCase() === name.toLowerCase());
  if (twins.length < 2) return name;
  return project.path ? `${basename(dirname(project.path))}/${name}` : project.id;
}

const CODE = [
  '.git',
  'package.json',
  'Cargo.toml',
  'pyproject.toml',
  'go.mod',
  'build.gradle',
  'build.gradle.kts',
  'manifest.json',
];
const OWN = [...CODE, 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.agents', '.claude'];
const has = (dir: string, names: string[]) => names.some((n) => existsSync(join(dir, n)));

function isGroup(dir: string, projects: Project[]): boolean {
  if (has(dir, CODE)) return false;
  if (projects.some((p) => p.path && inside(dir, p.path))) return true;
  try {
    return readdirSync(dir, { withFileTypes: true }).some(
      (d) => d.isDirectory() && d.name !== 'node_modules' && has(join(dir, d.name), OWN),
    );
  } catch {
    return false;
  }
}

function projectPath(cwd: string, projects: Project[]): string {
  const git = gitRoot(cwd);
  if (git) return git;
  const near = projects
    .filter((p) => p.path && (same(p.path, cwd) || inside(p.path, cwd)))
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0];
  if (!near?.path) return resolve(cwd);
  if (same(near.path, homedir())) return resolve(cwd);
  if (same(near.path, cwd) || !isGroup(near.path, projects)) return near.path;
  let path = near.path;
  for (const part of relative(near.path, resolve(cwd)).split(sep)) {
    path = join(path, part);
    if (!isGroup(path, projects)) break;
  }
  return path;
}

function freeId(path: string, projects: Project[]): string {
  const base = slug(path);
  const taken = new Set(projects.map((p) => p.id.toLowerCase()));
  let id = base;
  for (let n = 2; taken.has(id.toLowerCase()); n += 1) id = `${base}-${n}`;
  return id;
}

function relatives(path: string, projects: Project[]) {
  const remote = remoteOf(path);
  const root = existsSync(join(path, '.git')) ? firstCommit(path) : null;
  const kin = projects.filter(
    (p) => (remote && p.remote === remote) || (root && p.root === root && !(remote && p.remote)),
  );
  const cousins = projects.filter((p) => root && p.root === root && !kin.includes(p));
  return { remote, root, kin, cousins };
}

export function locate(cwd: string): Place {
  const projects = loadProjects();
  const path = projectPath(cwd, projects);
  const place = (p: Project, extra: Partial<Place> = {}): Place => ({
    id: p.id,
    path,
    dir: memoryDir(p.id),
    project: p,
    ...extra,
  });

  const known = projects.find((p) => p.path && same(p.path, path));
  if (known) return place(known);

  const plain = slug(path).toLowerCase();
  const back = projects.find((p) => p.id.toLowerCase() === plain && !alive(p));
  if (back) return place(rebind(back.id, path));

  const folder = folders().find((f) => f.toLowerCase() === plain);
  if (folder && !projects.some((p) => p.id.toLowerCase() === plain)) {
    const entry = describe({ id: folder, path });
    changeProjects((all) => all.push(entry));
    return place(entry);
  }

  const { kin, cousins } = relatives(path, projects);
  const gone = kin.filter((p) => !alive(p));
  const moved = gone.length === 1 ? gone[0] : undefined;
  if (moved && !kin.some(alive)) {
    return place(rebind(moved.id, path));
  }
  const id = freeId(path, projects);
  const copyOf = kin.find(alive);
  const maybe = [...gone, ...cousins.filter((p) => !alive(p))][0];
  return {
    id,
    path,
    dir: memoryDir(id),
    project: null,
    ...(copyOf ? { copyOf } : maybe ? { maybe } : {}),
  };
}

export function describe(project: Project): Project {
  if (!project.path || !existsSync(join(project.path, '.git'))) return project;
  return { ...project, remote: remoteOf(project.path), root: firstCommit(project.path) };
}

export function rebind(id: string, path: string): Project {
  return changeProjects((all) => {
    const entry = all.find((p) => p.id === id);
    if (!entry) throw new Error(`в реестре нет проекта ${id}`);
    const old = entry.path;
    if (old && !same(old, path)) entry.aliases = [...new Set([...(entry.aliases ?? []), old])];
    entry.path = path;
    delete entry.status;
    delete entry.name;
    Object.assign(entry, describe(entry));
    return entry;
  });
}

export function register(place: Place): Project {
  if (place.project) return place.project;
  return changeProjects((all) => {
    const existing = all.find((p) => p.path && same(p.path, place.path));
    if (existing) return existing;
    const entry = describe({ id: place.id, path: place.path });
    all.push(entry);
    return entry;
  });
}

export function neighbours(place: Place, projects = loadProjects()) {
  const others = projects.filter((p) => p.path && p.id !== place.id && p.status !== 'archived');
  const up = others
    .filter((p) => p.path && inside(p.path, place.path))
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0));
  const down = others.filter((p) => p.path && inside(place.path, p.path));
  return { up, down };
}

export function findProject(query: string, projects = loadProjects()): Project | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const names = (p: Project) => [
    p.id,
    label(p, projects),
    baseName(p),
    p.path ?? '',
    ...(p.aliases ?? []),
    ...(p.aliases ?? []).map((a) => basename(a)),
  ];
  const exact = projects.filter((p) => names(p).some((n) => n.toLowerCase() === q));
  const live = exact.filter((p) => p.status !== 'archived');
  if (live[0] ?? exact[0]) return live[0] ?? exact[0] ?? null;
  const part = projects.filter((p) => baseName(p).toLowerCase().includes(q));
  return part.length === 1 ? (part[0] ?? null) : null;
}

export function placeOf(project: Project): Place {
  return {
    id: project.id,
    path: project.path ?? '',
    dir: memoryDir(project.id),
    project,
  };
}

export function pathForSlug(id: string): string | null {
  const want = id.toLowerCase();
  const drive = /^([a-z])--/.exec(want)?.[1];
  if (!drive) return null;
  const walk = (dir: string): string | null => {
    const own = slug(dir).toLowerCase();
    if (own === want) return dir;
    if (!want.startsWith(own.endsWith('-') ? own : `${own}-`)) return null;
    let names: string[];
    try {
      names = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      return null;
    }
    for (const name of names) {
      const hit = walk(join(dir, name));
      if (hit) return hit;
    }
    return null;
  };
  return walk(`${drive.toUpperCase()}:\\`);
}
