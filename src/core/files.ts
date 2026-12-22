import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOG_LIMIT = 256 * 1024;
const LOCK_WAIT_MS = 3000;
const LOCK_STALE_MS = 15000;
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);

const installedIn = /^(.+)[\\/]\.app[\\/]dist[\\/]/.exec(fileURLToPath(import.meta.url))?.[1];

export const home = () =>
  process.env.ECHO_MEMORY_HOME || installedIn || join(homedir(), '.echo-memory');
export const stateDir = () => join(home(), '.state');
export const cliCommand = () => `node "${join(home(), '.app', 'dist', 'cli.mjs')}"`;

export function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

export function readJson<T>(path: string): T | null {
  const text = readText(path);
  if (text === null) return null;
  return JSON.parse(text.replace(/^\uFEFF/, '')) as T;
}

export function writeAtomic(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, text);
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(tmp, path);
        return;
      } catch (error) {
        if (attempt >= 5 || !BUSY.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
        sleep(20 * (attempt + 1));
      }
    }
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function withLock<T>(name: string, run: () => T): T {
  const lock = join(stateDir(), 'locks', name.replace(/[^\w-]/g, '_'));
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code !== 'EEXIST' && !BUSY.has(code)) throw error;
      const stat = statSync(lock, { throwIfNoEntry: false });
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        rmSync(lock, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error(`память занята другим процессом: ${name}`);
      sleep(25);
    }
  }
  try {
    return run();
  } finally {
    try {
      rmdirSync(lock);
    } catch (error) {
      logError('lock', error);
    }
  }
}

export function logError(where: string, error: unknown) {
  try {
    const file = join(stateDir(), 'errors.log');
    mkdirSync(stateDir(), { recursive: true });
    if (existsSync(file) && statSync(file).size > LOG_LIMIT) renameSync(file, `${file}.old`);
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    appendFileSync(file, `${new Date().toISOString()} ${where} ${text}\n`);
  } catch {}
}
