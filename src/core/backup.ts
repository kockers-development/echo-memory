import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { home, readJson, readText, stateDir, withLock, writeAtomic } from './files.ts';
import { scrub } from './scrub.ts';

const EVERY_MS = 20 * 3600 * 1000;
const file = () => join(stateDir(), 'backup.json');

export interface BackupState {
  tried?: number;
  pushed?: number;
  error?: string | null;
}

export const backupState = (): BackupState => readJson<BackupState>(file()) ?? {};

function git(...args: string[]) {
  const res = spawnSync('git', ['-C', home(), ...args], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (res.status !== 0) {
    const reason = (res.stderr || res.error?.message || '').trim();
    throw new Error(`git ${args[0]}: ${reason.replace(/\/\/[^@/\s]+@/g, '//')}`);
  }
  return res.stdout.trimEnd();
}

export function startBackup() {
  if (!existsSync(join(home(), '.git'))) return;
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

const IGNORE = ['.app/', '.state/', '.legacy/', '*.tmp', ''].join('\n');

export function setRemote(url: string) {
  if (!existsSync(join(home(), '.git'))) git('init', '-q', '-b', 'main');
  const ignore = join(home(), '.gitignore');
  if (!existsSync(ignore)) writeAtomic(ignore, IGNORE);
  scrubFiles(git('ls-files', '-z').split('\0'));
  const known = git('remote').split('\n').includes('origin');
  git('remote', known ? 'set-url' : 'add', 'origin', url);
}

function scrubFiles(names: string[]) {
  for (const name of names.filter((f) => f.endsWith('.md'))) {
    const path = join(home(), name);
    const text = readText(path);
    if (text === null) continue;
    const clean = scrub(text);
    if (clean !== text) writeAtomic(path, clean);
  }
}

export function backup(now = Date.now()): string {
  return withLock('backup', () => {
    const before = backupState();
    const write = (next: BackupState) => writeAtomic(file(), JSON.stringify(next));
    write({ ...before, tried: now });
    try {
      const changed = git('status', '--porcelain', '-uall', '-z').split('\0');
      scrubFiles(changed.map((l) => l.slice(3)));
      git('add', '-A');
      const dirty = git('status', '--porcelain') !== '';
      if (dirty) git('commit', '-q', '-m', `memory: ${new Date(now).toISOString().slice(0, 10)}`);
      const remote = git('remote') !== '';
      if (remote) git('push', '-q', '-u', 'origin', 'HEAD');
      write({ tried: now, pushed: remote ? now : before.pushed, error: null });
      const done = dirty ? 'Изменения записаны' : 'Изменений нет';
      return remote ? `${done}, копия на GitHub свежая` : `${done}, внешняя копия не настроена`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      write({ ...before, tried: now, error: message });
      throw error;
    }
  });
}
