import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { home, readJson, readText, stateDir, writeAtomic } from '../core/files.ts';

export type Json = Record<string, unknown>;

export interface Change {
  path: string;
  text?: string;
}

export interface Agent {
  id: string;
  name: string;
  found(): boolean;
  install(root: string): Change[];
  remove(): Change[];
  after?: string;
}

interface Installed {
  agents: string[];
  created: string[];
}

export const appDir = () => join(home(), '.app');
export const slashed = (path: string) => path.replace(/\\/g, '/');
export const script = (name: string) => slashed(join(appDir(), 'dist', name));
export const isOurs = (command: unknown) =>
  typeof command === 'string' && slashed(command).includes('/.app/dist/hook.mjs');

const manifest = () => join(stateDir(), 'installed.json');
export const installed = (): Installed =>
  readJson<Installed>(manifest()) ?? { agents: [], created: [] };
export const saveInstalled = (value: Installed) =>
  writeAtomic(manifest(), JSON.stringify(value, null, 2));

export const obj = (parent: Json, key: string): Json => {
  const value = parent[key];
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Json;
  const fresh: Json = {};
  parent[key] = fresh;
  return fresh;
};

export function editJson(path: string, edit: (data: Json) => void): Change[] {
  const before = readText(path);
  const source = before?.replace(/^\uFEFF/, '') ?? '';
  let data: Json;
  try {
    data = source.trim() ? JSON.parse(source) : {};
  } catch {
    throw new Error(
      `${path}: похоже, в файле комментарии или ошибка JSON. Он не изменён — исправь его и повтори install`,
    );
  }
  const old = JSON.stringify(data);
  edit(data);
  if (JSON.stringify(data) === old) return [];
  if (old !== '{}' && JSON.stringify(data) === '{}' && installed().created.includes(path)) {
    return [{ path }];
  }
  const indent = /^\{\r?\n([ \t]+)/.exec(source)?.[1] ?? (source.trim().length > 2 ? 0 : 2);
  let text = JSON.stringify(data, null, indent);
  if (!source || /\n$/.test(source)) text += '\n';
  if (source.includes('\r\n')) text = text.replace(/\n/g, '\r\n');
  return [{ path, text }];
}

export function putText(path: string, text: string): Change[] {
  return readText(path) === text ? [] : [{ path, text }];
}

export function skills(root: string): { name: string; text: string }[] {
  const dir = join(root, 'skills');
  return readdirSync(dir).map((name) => ({
    name,
    text: readText(join(dir, name, 'SKILL.md')) ?? '',
  }));
}

export const dropIfPresent = (paths: string[]): Change[] =>
  paths.filter((path) => lstatSync(path, { throwIfNoEntry: false })).map((path) => ({ path }));

function missing(path: string): string[] {
  const out: string[] = [];
  for (let p = path; !lstatSync(p, { throwIfNoEntry: false }); p = dirname(p)) out.push(p);
  return out;
}

const target = (path: string) => (existsSync(path) ? realpathSync(path) : path);

export const willCreate = (changes: Change[]) =>
  changes.flatMap(({ path }) => missing(target(path)));

export function apply(changes: Change[], backup: string) {
  for (const { path, text } of changes) {
    const real = target(path);
    if (existsSync(real)) {
      mkdirSync(backup, { recursive: true });
      cpSync(real, join(backup, real.replace(/[:\\/]+/g, '-')));
    }
    if (text === undefined) rmSync(real, { force: true });
    else writeAtomic(real, text);
  }
}

export function dropEmpty(created: string[]) {
  for (const path of [...created].sort((a, b) => b.length - a.length)) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) continue;
    if (readdirSync(path).length === 0) rmdirSync(path);
  }
}

export const describeChange = ({ path, text }: Change) => {
  if (text === undefined) return `${path} — удалить`;
  return `${path} — ${existsSync(path) ? 'изменить' : 'создать'}`;
};
