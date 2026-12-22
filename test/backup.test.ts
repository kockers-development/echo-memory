import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { backup, backupState, setRemote } from '../src/core/backup.ts';
import { box, folder, mem, memoryOf, record, sandbox } from './helpers.ts';

sandbox();

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();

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
  git(mem, 'config', 'user.name', 't');
  git(mem, 'config', 'user.email', 't@example.com');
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
  git(mem, 'config', 'user.name', 't');
  git(mem, 'config', 'user.email', 't@example.com');
  expect(() => backup()).toThrow('git push');
  expect(backupState().error).toContain('git push');
  expect(existsSync(join(memoryOf(app), 'one.md'))).toBe(true);
});
