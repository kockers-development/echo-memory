import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliCommand, home, readJson, readText, stateDir, withLock, writeAtomic } from './files.ts';
import { scrubFile } from './scrub.ts';

const EVERY_MS = 20 * 3600 * 1000;
const LOCK_MS = 10 * 60 * 1000;
const SERVICE = ['.app', '.state', '.legacy'];
const REDIRECTS =
  /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE)$/i;
const file = () => join(stateDir(), 'backup.json');
const repo = () => join(home(), '.git');

export interface BackupState {
  tried?: number;
  pushed?: number;
  error?: string | null;
}

export const backupState = (): BackupState => readJson<BackupState>(file()) ?? {};

function run(name: string, args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !REDIRECTS.test(k)));
  const res = spawnSync('git', args, {
    cwd: home(),
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
    env: { ...env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (res.status !== 0) {
    const reason = (res.stderr || res.error?.message || '').trim();
    throw new Error(`git ${name}: ${reason.replace(/\/\/[^@/\s]+@/g, '//')}`);
  }
  return res.stdout.trimEnd();
}

const git = (...args: string[]) =>
  run(args[0] ?? '', [`--git-dir=${repo()}`, `--work-tree=${home()}`, ...args]);

export function startBackup() {
  if (!existsSync(repo())) return;
  if (Date.now() - (backupState().tried ?? 0) < EVERY_MS) return;
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  if (!existsSync(cli)) return;
  const node = /node(\.exe)?$/i.test(process.execPath) ? process.execPath : 'node';
  spawn(node, [cli, 'backup', '--quiet'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
}

function hideService() {
  const path = join(home(), '.gitignore');
  const text = readText(path) ?? '';
  const lines = text.split(/\r?\n/);
  const missing = [...SERVICE.map((d) => `${d}/`), '*.tmp'].filter((l) => !lines.includes(l));
  if (missing.length) {
    writeAtomic(path, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
  }
  git('rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...SERVICE);
}

function cleanHistory(): string | null {
  const old = join(stateDir(), `history-${Date.now()}`);
  const had = existsSync(repo());
  if (had) {
    mkdirSync(stateDir(), { recursive: true });
    renameSync(repo(), old);
  }
  run('init', ['init', '-q', '-b', 'main', home()]);
  if (had && existsSync(join(old, 'config'))) {
    copyFileSync(join(old, 'config'), join(repo(), 'config'));
  }
  return had ? old : null;
}

const scrubAll = (names: string[]) => {
  for (const name of names) if (name.endsWith('.md')) scrubFile(join(home(), name));
};

export function setRemote(url: string): string | null {
  return withLock(
    'backup',
    () => {
      const known = existsSync(repo()) && git('remote').split('\n').includes('origin');
      const old = backupState().pushed && existsSync(repo()) ? null : cleanHistory();
      hideService();
      scrubAll(git('ls-files', '-z', '-c', '-o', '--exclude-standard').split('\0'));
      git('remote', known ? 'set-url' : 'add', 'origin', url);
      return old;
    },
    LOCK_MS,
  );
}

function commit(now: number): boolean {
  if (!existsSync(repo())) {
    throw new Error(
      `копия не настроена, включить: ${cliCommand()} backup --remote <адрес приватного репозитория>`,
    );
  }
  hideService();
  const changed = git('status', '--porcelain', '-uall', '-z').split('\0');
  scrubAll(changed.map((l) => l.slice(3)));
  git('add', '-A');
  if (git('status', '--porcelain') === '') return false;
  git('commit', '-q', '-m', `memory: ${new Date(now).toISOString().slice(0, 10)}`);
  return true;
}

export const snapshot = (now = Date.now()) => withLock('backup', () => commit(now), LOCK_MS);

export function backup(now = Date.now()): string {
  return withLock(
    'backup',
    () => {
      const before = backupState();
      const write = (next: BackupState) => writeAtomic(file(), JSON.stringify(next));
      write({ ...before, tried: now });
      try {
        const dirty = commit(now);
        const remote = git('remote') !== '';
        if (remote) git('push', '-q', '-u', 'origin', 'HEAD');
        write({ tried: now, pushed: remote ? now : before.pushed, error: null });
        const done = dirty ? 'Изменения записаны' : 'Изменений нет';
        return remote ? `${done}, внешняя копия свежая` : `${done}, внешняя копия не настроена`;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        write({ ...before, tried: now, error: message });
        throw error;
      }
    },
    LOCK_MS,
  );
}
