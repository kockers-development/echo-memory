import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { slug } from '../src/core/registry.ts';

export let box = '';
export let mem = '';

export function sandbox() {
  beforeEach(() => {
    box = realpathSync.native(mkdtempSync(join(tmpdir(), 'echo-memory-')));
    mem = join(box, 'memory');
    process.env.ECHO_MEMORY_HOME = mem;
    mkdirSync(mem);
  });
  afterEach(() => {
    delete process.env.ECHO_MEMORY_HOME;
    rmSync(box, { recursive: true, force: true, maxRetries: 5 });
  });
}

export function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function folder(...parts: string[]): string {
  const path = join(box, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
}

export const memoryOf = (path: string) => join(mem, slug(path), 'memory');

export function record(path: string, name: string, meta: Record<string, string> = {}, body = '') {
  const { description = `Запись ${name}`, ...rest } = meta;
  const lines = Object.entries(rest).map(([k, v]) => `  ${k}: ${v}`);
  put(
    join(memoryOf(path), `${name}.md`),
    [
      '---',
      `name: ${name}`,
      `description: ${description}`,
      'metadata:',
      '  type: project',
      ...lines,
      '---',
      '',
      body || `Текст ${name}`,
      '',
    ].join('\n'),
  );
}

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    stdio: 'pipe',
  });

export function repo(path: string, remote?: string) {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'main');
  put(join(path, 'readme.txt'), path);
  git(path, 'add', '.');
  git(path, 'commit', '-qm', `init ${path}`);
  if (remote) git(path, 'remote', 'add', 'origin', remote);
  return path;
}
