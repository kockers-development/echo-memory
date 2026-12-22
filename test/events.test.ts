import { appendFileSync, readdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { handle } from '../src/core/events.ts';
import { locate, register } from '../src/core/registry.ts';
import { save } from '../src/core/save.ts';
import { FIRST_ASK, loadState, REPEAT_ASK, shortId } from '../src/core/state.ts';
import { readSince } from '../src/core/transcript.ts';
import { box, folder, memoryOf, put, record, sandbox } from './helpers.ts';

sandbox();

const id = '33333333-cccc';
const input = (cwd: string, extra = {}) => ({ agent: 'claude', session: id, cwd, ...extra });
const notes = (path: string) => readdirSync(join(memoryOf(path), 'sessions'));

it('просит итог на восьмом сообщении и потом не чаще раза в пятнадцать', () => {
  const app = folder('app');
  const asked: number[] = [];
  for (let n = 1; n <= FIRST_ASK + REPEAT_ASK; n += 1) {
    if (handle('prompt', input(app, { prompt: `сообщение ${n}` })).context) {
      asked.push(n);
      save(
        { session: { id: shortId(id), title: 'Итог', done: 'x', next: '—' } },
        loadState(id, 'claude', app),
      );
    }
    handle('stop', input(app));
  }
  expect(asked).toEqual([FIRST_ASK, FIRST_ASK + REPEAT_ASK]);
});

it('после первой правки просит сразу, субагента не просит', () => {
  const app = folder('app');
  const file = join(app, 'a.ts');
  handle('prompt', input(app, { prompt: 'поправь' }));
  expect(handle('edit', input(app, { file, subagent: true })).context).toBeUndefined();
  expect(handle('edit', input(app, { file })).context).toContain(`session.id "${shortId(id)}"`);
  expect(handle('edit', input(app, { file })).context).toBeUndefined();
});

it('дважды проигнорировали — не пристаёт каждое сообщение', () => {
  const app = folder('app');
  handle('edit', input(app, { file: join(app, 'a.ts') }));
  const asked = [1, 2, 3, 4, 5].map((n) =>
    Boolean(handle('prompt', input(app, { prompt: `${n}` })).context),
  );
  expect(asked).toEqual([true, false, false, false, false]);
});

it('строка статуса появляется после сохранения', () => {
  const app = folder('app');
  handle('prompt', input(app, { prompt: 'x' }));
  save(
    { records: [{ name: 'a', title: 'А', body: 'б', kind: 'gotcha' }] },
    loadState(id, 'claude', app),
  );
  expect(handle('stop', input(app)).status).toBe('Память: сохранено, +1 запись');
  expect(handle('stop', input(app)).status).toBeUndefined();
});

it('закрыли без итога и без файла переписки — остаётся черновик', () => {
  const app = folder('app');
  handle('prompt', input(app, { prompt: 'Почини кеш' }));
  handle('edit', input(app, { file: join(app, 'a.ts') }));
  handle('end', input(app, { transcript: join(box, 'нет-такого.jsonl') }));
  const [name] = notes(app);
  const text = readFileSync(join(memoryOf(app), 'sessions', name ?? ''), 'utf8');
  expect(text).toContain('Черновик: Почини кеш');
  expect(text).toContain('capture: extractive');
  expect(text).toContain('a.ts');
});

it('вопрос без правок черновика не оставляет', () => {
  const app = folder('app');
  handle('prompt', input(app, { prompt: 'что это?' }));
  handle('end', input(app));
  expect(() => notes(app)).toThrow();
});

it('сводка при сжатии сохраняется и переживает итог сессии', () => {
  const app = folder('app');
  handle('prompt', input(app, { prompt: 'Большая задача' }));
  handle('compact', input(app, { summary: '<summary>\n## Цель\nСделать\n</summary>' }));
  save(
    { session: { id: shortId(id), title: 'Итог', done: 'Готово', next: 'Релиз' } },
    loadState(id, 'claude', app),
  );
  const names = notes(app);
  expect(names).toHaveLength(1);
  const text = readFileSync(join(memoryOf(app), 'sessions', names[0] ?? ''), 'utf8');
  expect(text).toContain('## Сделано\n\nГотово');
  expect(text).toContain('## Сводка при сжатии\n\n### Цель\nСделать');
});

it('Antigravity: сообщения считаются по переписке', () => {
  const app = folder('app');
  const transcript = join(box, 'agy.jsonl');
  put(transcript, '');
  const agy = input(app, { agent: 'antigravity', transcript });
  const user = `${JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\nпривет\n</USER_REQUEST>\nслужебное' })}\n`;
  const asked: boolean[] = [];
  for (let n = 1; n <= FIRST_ASK; n += 1) {
    appendFileSync(transcript, user);
    asked.push(Boolean(handle('invocation', agy).context));
    expect(handle('invocation', agy).context).toBeUndefined();
  }
  expect(asked.lastIndexOf(true)).toBe(FIRST_ASK - 1);
  expect(asked.filter(Boolean)).toHaveLength(1);
  expect(loadState(id).first).toBe('привет');
});

it('Antigravity: правка файла видна по вызовам в переписке', () => {
  const app = folder('app');
  const transcript = join(box, 'agy.jsonl');
  const calls = JSON.stringify([{ name: 'write_file', args: { Path: '"C:\\\\x\\\\a.ts"' } }]);
  put(
    transcript,
    `${JSON.stringify({ type: 'USER_INPUT', content: 'x' })}\n${JSON.stringify({ type: 'PLANNER_RESPONSE', tool_calls: calls })}\n`,
  );
  const out = handle('invocation', input(app, { agent: 'antigravity', transcript }));
  expect(out.context).toContain('memory_save');
  expect(loadState(id).touched).toEqual(['C:\\x\\a.ts']);
});

it('чтение файла: подсказка о записи один раз и только если файл не менялся', () => {
  const app = folder('app');
  const file = join(app, 'src', 'a.ts');
  put(file, 'x'.repeat(2000));
  utimesSync(file, new Date(2020, 1, 1), new Date(2020, 1, 1));
  record(app, 'about-a', { files: '[src/a.ts]', description: 'Про файл' });
  register(locate(app));
  expect(handle('read', input(app, { file })).context).toContain('about-a: Про файл');
  expect(handle('read', input(app, { file })).context).toBeUndefined();
});

it('из группы полезли во вложенный проект — подсказка о его памяти', () => {
  const group = folder('Group');
  const inner = folder('Group', 'Inner');
  put(join(inner, 'package.json'), '{}');
  record(inner, 'a');
  register(locate(group));
  register(locate(inner));
  const file = join(inner, 'package.json');
  expect(handle('read', input(group, { file })).context).toContain(
    'memory_start(project: "Inner")',
  );
  expect(handle('read', input(group, { file })).context).toBeUndefined();
});

it('секрет, записанный прямо в файл памяти, вычищается', () => {
  const app = folder('app');
  record(app, 'leak', {}, `token: ${'z'.repeat(20)}`);
  const file = join(memoryOf(app), 'leak.md');
  handle('edit', input(app, { file }));
  expect(readFileSync(file, 'utf8')).toContain('token: [REDACTED]');
  expect(loadState(id).edited).toBe(false);
  expect(statSync(file).size).toBeGreaterThan(0);
});

it('секрет длиннее обрезки не попадает в черновик', () => {
  const app = folder('app');
  handle('prompt', input(app, { prompt: `<private>${'личное '.repeat(400)}</private> сделай` }));
  handle('edit', input(app, { file: join(app, 'a.ts') }));
  handle('end', input(app));
  const text = readFileSync(join(memoryOf(app), 'sessions', notes(app)[0] ?? ''), 'utf8');
  expect(text).not.toContain('личное');
  expect(text).toContain('сделай');
  expect(loadState(id).first).toBe('[REDACTED] сделай');
});

it('от огромной переписки читается только хвост', () => {
  const path = join(box, 'big.jsonl');
  put(path, `{"n":1}\n{"n":2,"pad":"${'x'.repeat(17 * 1024 * 1024)}"}\n{"n":3}\n`);
  const { entries, offset } = readSince(path, 0);
  expect(entries).toEqual([{ n: 3 }]);
  expect(offset).toBe(statSync(path).size);
});

it('черновик не попадает к соседу с тем же ключом', () => {
  const [a, b] = [folder('a b'), folder('a-b')];
  register(locate(a));
  handle('edit', input(b, { file: join(b, 'x.ts') }));
  handle('end', input(b));
  expect(() => notes(a)).toThrow();
  expect(readdirSync(join(locate(b).dir, 'sessions'))).toHaveLength(1);
});
