import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { backup, backupState, setRemote, snapshot } from '../src/core/backup.ts';
import { moveMemory } from '../src/core/move.ts';
import { findProject } from '../src/core/registry.ts';
import { scan } from '../src/core/scan.ts';
import { box, folder, mem, memoryOf, put, record, sandbox } from './helpers.ts';

sandbox();

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();

function identity() {
  git(mem, 'config', 'user.name', 't');
  git(mem, 'config', 'user.email', 't@example.com');
}

function bare() {
  const path = join(box, 'copy.git');
  git(box, 'init', '-q', '--bare', '-b', 'main', path);
  return path;
}

it('копия уходит в репозиторий без паролей и служебных папок', () => {
  const app = folder('app');
  record(app, 'db', {}, 'db://root:hunter2x@db.example.com');
  const remote = bare();
  setRemote(remote);
  identity();
  writeFileSync(join(folder('memory', '.state'), 'x.json'), '{}');
  expect(backup()).toContain('копия на GitHub свежая');
  const files = git(remote, 'ls-tree', '-r', '--name-only', 'main');
  expect(files).toContain('db.md');
  expect(files).not.toContain('.state');
  expect(readFileSync(join(memoryOf(app), 'db.md'), 'utf8')).toContain('root:[REDACTED]@');
  expect(git(remote, 'log', '-p', 'main')).not.toContain('hunter2x');
});

it('подключение копии чистит и давно записанное', () => {
  const app = folder('app');
  record(app, 'old', {}, 'db://root:hunter2x@db.example.com');
  git(mem, 'init', '-q', '-b', 'main');
  git(mem, 'add', '-A');
  setRemote(bare());
  expect(readFileSync(join(memoryOf(app), 'old.md'), 'utf8')).not.toContain('hunter2x');
});

it('сбой отправки запоминается, записи остаются', () => {
  const app = folder('app');
  record(app, 'one');
  setRemote(join(box, 'nowhere.git'));
  identity();
  expect(() => backup()).toThrow('git push');
  expect(backupState().error).toContain('git push');
  expect(existsSync(join(memoryOf(app), 'one.md'))).toBe(true);
});

it('прежняя история с паролем и служебные папки наружу не уходят', () => {
  const app = folder('app');
  record(app, 'db', {}, 'db://root:hunter2x@db.example.com');
  git(mem, 'init', '-q', '-b', 'main');
  identity();
  put(join(mem, '.gitignore'), '*.log');
  put(join(mem, '.state', 'x.json'), '{}');
  git(mem, 'add', '-A');
  git(mem, 'commit', '-qm', 'до чистки');
  const remote = bare();
  setRemote(remote);
  backup();
  expect(git(remote, 'log', '-p', 'main')).not.toContain('hunter2x');
  expect(git(remote, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('.state');
  expect(readFileSync(join(mem, '.gitignore'), 'utf8')).toMatch(/^\*\.log\n\.app\/\n/);
  const history = readdirSync(join(mem, '.state')).filter((n) => n.startsWith('history-'));
  expect(history).toHaveLength(1);
  setRemote(remote);
  expect(backup()).toContain('Изменений нет');
});

it('без своего git чужой репозиторий выше не трогает', () => {
  git(box, 'init', '-q', '-b', 'main');
  record(folder('app'), 'one');
  expect(() => backup()).toThrow('копия не настроена');
  expect(git(box, 'status', '--porcelain')).toContain('??');
});

it('перенос памяти не ждёт сеть', () => {
  const next = folder('Next');
  record(join(box, 'Old'), 'one');
  record(next, 'two');
  scan();
  setRemote(join(box, 'nowhere.git'));
  identity();
  const old = findProject('Old');
  if (!old) throw new Error('нет Old');
  expect(moveMemory(old, next)).toBe(1);
  expect(git(mem, 'log', '--oneline').split('\n')).toHaveLength(1);
});

it('смена адреса после отправки продолжает ту же историю', () => {
  record(folder('app'), 'one');
  const remote = bare();
  setRemote(remote);
  identity();
  backup();
  record(folder('app'), 'two');
  expect(setRemote(remote.replaceAll('\\', '/'))).toBeNull();
  expect(backup()).toContain('копия на GitHub свежая');
  expect(git(remote, 'log', '--oneline', 'main').split('\n')).toHaveLength(2);
});

it('чужой GIT_DIR не уводит копию, настройки доступа остаются', () => {
  record(folder('app'), 'one');
  const alien = bare();
  setRemote(join(box, 'nowhere.git'));
  identity();
  process.env.GIT_DIR = alien;
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'user.name';
  process.env.GIT_CONFIG_VALUE_0 = 'из окружения';
  try {
    snapshot();
  } finally {
    for (const key of Object.keys(process.env)) if (/^GIT_/.test(key)) delete process.env[key];
  }
  expect(git(mem, 'log', '-1', '--format=%an')).toBe('из окружения');
});
