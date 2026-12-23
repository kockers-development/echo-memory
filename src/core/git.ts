import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { logError } from './files.ts';

const firsts = new Map<string, string | null>();

function peek(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function commonDir(gitFile: string, dir: string): string | null {
  const match = /^gitdir:\s*(.+)$/m.exec(peek(gitFile) ?? '');
  if (!match?.[1]) return null;
  const gitdir = resolve(dir, match[1].trim());
  const common = peek(join(gitdir, 'commondir'))?.trim();
  if (!common) return gitdir;
  return isAbsolute(common) ? common : resolve(gitdir, common);
}

function hasCommit(gitDir: string): boolean {
  const head = peek(join(gitDir, 'HEAD'))?.trim() ?? '';
  const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
  if (!ref) return /^[0-9a-f]{40}/.test(head);
  if (existsSync(join(gitDir, ref))) return true;
  return peek(join(gitDir, 'packed-refs'))?.includes(` ${ref}`) ?? false;
}

export function gitRoot(cwd: string): string | null {
  const user = homedir().toLowerCase();
  let dir = resolve(cwd);
  for (;;) {
    if (`${user}\\`.startsWith(`${dir.toLowerCase().replace(/\\$/, '')}\\`)) return null;
    const git = join(dir, '.git');
    const stat = statSync(git, { throwIfNoEntry: false });
    if (stat?.isFile()) {
      const common = commonDir(git, dir);
      return common && /[\\/]\.git$/.test(common) ? dirname(common) : dir;
    }
    if (stat && hasCommit(git)) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function normalizeRemote(url: string): string {
  return url
    .trim()
    .replace(/^[a-z+]+:\/\//i, '')
    .replace(/^[^@/]+@/, '')
    .replace(':', '/')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
}

export function remoteOf(root: string): string | null {
  const git = join(root, '.git');
  const stat = statSync(git, { throwIfNoEntry: false });
  if (!stat) return null;
  const dir = stat.isFile() ? commonDir(git, root) : git;
  const config = dir ? peek(join(dir, 'config')) : null;
  const section = /\[remote "origin"\]([^[]*)/.exec(config ?? '')?.[1];
  const url = /^\s*url\s*=\s*(.+)$/m.exec(section ?? '')?.[1];
  return url ? normalizeRemote(url) : null;
}

function git(cwd: string, ...args: string[]): string {
  const res = spawnSync('git', ['--no-optional-locks', '-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: 3000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const code = (res.error as NodeJS.ErrnoException | undefined)?.code;
  if (code && code !== 'ENOENT') logError(`git ${args[0]}`, res.error);
  return res.status === 0 ? res.stdout : '';
}

export function changedSince(cwd: string, since: number): string[] {
  const root = git(cwd, 'rev-parse', '--show-toplevel').trim();
  if (!root) return [];
  const status = git(cwd, 'status', '--porcelain', '--no-renames', '-uall', '-z').split('\0');
  const open = status
    .map((line) => line.slice(3))
    .filter((name) => {
      const stat = name && statSync(join(root, name), { throwIfNoEntry: false });
      return stat && stat.mtimeMs >= since;
    });
  const after = `--since=${new Date(since).toISOString()}`;
  const committed = git(cwd, 'log', after, '--format=', '--name-only', '-z').split('\0');
  return [...new Set([...open, ...committed])].filter(Boolean).map((name) => resolve(root, name));
}

export function firstCommit(root: string): string | null {
  const known = firsts.get(root);
  if (known !== undefined) return known;
  const first = git(root, 'rev-list', '--max-parents=0', 'HEAD').trim().split('\n').at(-1) || null;
  firsts.set(root, first);
  return first;
}
