import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { logError, stateDir, writeAtomic } from './files.ts';

const REDIRECTS =
  /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE)$/i;
const SETTINGS = [
  'core.fsmonitor=false',
  'core.filemode=false',
  'core.ignorecase=true',
  'filter.lfs.clean=',
  'filter.lfs.process=',
  'filter.lfs.required=false',
].flatMap((setting) => ['-c', setting]);
const firsts = new Map<string, string | null>();

interface Repo {
  root: string;
  dir: string;
  common: string;
}

export const plainEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !REDIRECTS.test(key)));

function peek(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function sameFile(a: string, b: string): boolean {
  try {
    return realpathSync.native(a).toLowerCase() === realpathSync.native(b).toLowerCase();
  } catch {
    return false;
  }
}

const isShare = (path: string) => /^[\\/]{2}/.test(path);

function repoAt(root: string): Repo | null {
  const git = join(root, '.git');
  const stat = statSync(git, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) return { root, dir: git, common: git };
  const link = /^gitdir:\s*(.+)$/m.exec(peek(git) ?? '')?.[1];
  if (!link) return null;
  const dir = resolve(root, link.trim());
  if (isShare(dir) && !isShare(root)) return null;
  const up = peek(join(dir, 'commondir'))?.trim();
  if (!up) return /[\\/]\.git$/i.test(dir) ? null : { root, dir, common: dir };
  const common = resolve(dir, up);
  const back = resolve(dir, peek(join(dir, 'gitdir'))?.trim() ?? '');
  if ((isShare(common) || isShare(back)) && !isShare(root)) return null;
  const own = sameFile(back, git) && sameFile(join(dir, '..', '..'), common);
  return own ? { root, dir, common } : null;
}

function headOf({ dir, common }: Repo): string | null {
  const packed = (ref: string) =>
    peek(join(common, 'packed-refs'))
      ?.split(/\r?\n/)
      .find((line) => line.endsWith(` ${ref}`))
      ?.split(' ')[0];
  let value = peek(join(dir, 'HEAD'))?.trim() ?? '';
  for (let step = 0; step < 5; step += 1) {
    const ref = /^ref:\s*(.+)$/.exec(value)?.[1];
    if (!ref) break;
    value = peek(join(common, ref))?.trim() ?? packed(ref) ?? '';
  }
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value) ? value : null;
}

function walk<T>(cwd: string, look: (dir: string) => T | null): T | null {
  const user = homedir().toLowerCase();
  let dir = resolve(cwd);
  for (;;) {
    if (`${user}\\`.startsWith(`${dir.toLowerCase().replace(/\\$/, '')}\\`)) return null;
    const found = look(dir);
    if (found) return found;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export const gitRoot = (cwd: string) =>
  walk(cwd, (dir) => {
    const repo = repoAt(dir);
    if (!repo) return existsSync(join(dir, '.git')) ? dir : null;
    if (repo.dir !== repo.common && /[\\/]\.git$/.test(repo.common)) return dirname(repo.common);
    const used = headOf(repo) || existsSync(join(repo.common, 'reftable'));
    return repo.dir !== join(dir, '.git') || used ? dir : null;
  });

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
  const repo = repoAt(root);
  const config = repo && peek(join(repo.common, 'config'));
  const section = /\[remote "origin"\]([^[]*)/.exec(config ?? '')?.[1];
  const url = /^[ \t]*url[ \t]*=[ \t]*(.+)$/m.exec(section ?? '')?.[1];
  return url ? normalizeRemote(url) : null;
}

function emptyGitDir(long: boolean): string {
  const dir = join(stateDir(), long ? 'git-sha256' : 'git');
  mkdirSync(join(dir, 'refs'), { recursive: true });
  if (long && !existsSync(join(dir, 'config'))) {
    const config = '[core]\nrepositoryformatversion = 1\n[extensions]\nobjectFormat = sha256\n';
    writeAtomic(join(dir, 'config'), config);
  }
  if (!existsSync(join(dir, 'HEAD'))) writeAtomic(join(dir, 'HEAD'), 'ref: refs/heads/main\n');
  return dir;
}

function git(repo: Repo, head: string | null, ...args: string[]): string {
  const objects = join(repo.common, 'objects');
  const borrowed = peek(join(objects, 'info', 'alternates')) ?? '';
  if (borrowed.split('\n').some(isShare) && !isShare(repo.root)) return '';
  const shallow = join(repo.common, 'shallow');
  const flags = ['--no-optional-locks', ...SETTINGS, '-C', repo.root];
  const res = spawnSync('git', [...flags, ...args], {
    cwd: homedir(),
    encoding: 'utf8',
    timeout: 3000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...plainEnv(),
      GIT_DIR: emptyGitDir(head?.length === 64),
      GIT_WORK_TREE: repo.root,
      GIT_INDEX_FILE: join(repo.dir, 'index'),
      GIT_OBJECT_DIRECTORY: objects,
      GIT_NO_LAZY_FETCH: '1',
      ...(existsSync(shallow) ? { GIT_SHALLOW_FILE: shallow } : {}),
    },
  });
  const code = (res.error as NodeJS.ErrnoException | undefined)?.code;
  if (code && code !== 'ENOENT') logError(`git ${args[0]}`, res.error);
  return res.status === 0 ? res.stdout : '';
}

export function changedSince(cwd: string, since: number): string[] {
  const repo = walk(cwd, (dir) => {
    const found = repoAt(dir);
    return found && existsSync(join(found.dir, 'HEAD')) ? found : null;
  });
  if (!repo) return [];
  const head = headOf(repo);
  const exclude = join(repo.common, 'info', 'exclude');
  const names = (...args: string[]) => git(repo, head, ...args).split('\0');
  const open = [
    ...(head
      ? names('diff', '--name-only', '--ignore-submodules=all', '-z', head)
      : names('ls-files', '-z')),
    ...names(
      ...['ls-files', '-z', '--others', '--exclude-standard'],
      ...(existsSync(exclude) ? [`--exclude-from=${exclude}`] : []),
    ),
  ].filter((name) => {
    const stat = name && statSync(join(repo.root, name), { throwIfNoEntry: false });
    return stat && stat.mtimeMs >= since;
  });
  const after = `--since=${new Date(since).toISOString()}`;
  const committed = head ? names('log', '-z', '--format=', '--name-only', after, head) : [];
  return [...new Set([...open, ...committed])]
    .filter(Boolean)
    .map((name) => resolve(repo.root, name));
}

export function firstCommit(root: string): string | null {
  const known = firsts.get(root);
  if (known !== undefined) return known;
  const repo = repoAt(root);
  const head = repo && headOf(repo);
  const roots = head ? git(repo, head, 'rev-list', '--max-parents=0', head) : '';
  const first = roots.trim().split('\n').at(-1) || null;
  firsts.set(root, first);
  return first;
}
