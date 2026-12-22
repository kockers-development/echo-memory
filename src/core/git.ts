import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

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

export function firstCommit(root: string): string | null {
  const known = firsts.get(root);
  if (known !== undefined) return known;
  const res = spawnSync('git', ['-C', root, 'rev-list', '--max-parents=0', 'HEAD'], {
    encoding: 'utf8',
    timeout: 3000,
    windowsHide: true,
  });
  const first = (res.status === 0 && res.stdout.trim().split('\n').at(-1)) || null;
  firsts.set(root, first);
  return first;
}
