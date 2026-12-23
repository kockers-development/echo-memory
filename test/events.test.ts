import { appendFileSync, readdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { handle } from '../src/core/events.ts';
import { locate, register } from '../src/core/registry.ts';
import { save } from '../src/core/save.ts';
import { EDITED_ASK, FIRST_ASK, loadState, REPEAT_ASK, shortId } from '../src/core/state.ts';
import { readSince } from '../src/core/transcript.ts';
import { box, folder, git, memoryOf, put, record, repo, sandbox } from './helpers.ts';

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

it('просьбы пропускают и после правок — пауза длинная', () => {
  const app = folder('app');
  const asked: number[] = [];
  handle('edit', input(app, { file: join(app, 'a.ts'), subagent: true }));
  for (let n = 1; n <= 30; n += 1) {
    if (handle('prompt', input(app, { prompt: `${n}` })).context) asked.push(n);
    handle('stop', input(app));
  }
  expect(asked).toEqual([1, 2, 2 + REPEAT_ASK]);
});

it('строка статуса называет, что записано', () => {
  const app = folder('app');
  record(app, 'old');
  handle('prompt', input(app, { prompt: 'x' }));
  save(
    { records: [{ name: 'a', title: 'А', body: 'б', kind: 'gotcha' }] },
    loadState(id, 'claude', app),
  );
  save(
    {
      session: { id: shortId(id), title: 'Итог', next: 'Релиз' },
      records: [
        { name: 'old', title: 'Новый заголовок' },
        { name: 'a', pinned: false },
      ],
    },
    loadState(id, 'claude', app),
  );
  expect(handle('stop', input(app)).status).toBe(
    'Память: добавлена a, обновлена old, сохранён итог сессии',
  );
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

it('чтение файла: подсказка о записи один раз', () => {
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

it('уведомление о фоновой задаче — не сообщение пользователя', () => {
  const app = folder('app');
  handle('edit', input(app, { file: join(app, 'a.ts'), subagent: true }));
  const task = '<task-notification>\n<task-id>x</task-id>\n</task-notification>';
  const report = '<agent-message from="x">\nотчёт\n</agent-message>';
  for (const prompt of [task, report]) {
    expect(handle('prompt', input(app, { prompt })).context).toBeUndefined();
  }
  expect(loadState(id)).toMatchObject({ prompts: 0, first: null });
  expect(handle('prompt', input(app, { prompt: 'дальше' })).context).toContain('memory_save');
});

it('после новых правок просит итог раньше', () => {
  const app = folder('app');
  const asked: number[] = [];
  for (let n = 1; n <= FIRST_ASK + REPEAT_ASK; n += 1) {
    if (handle('prompt', input(app, { prompt: `сообщение ${n}` })).context) {
      asked.push(n);
      save({ session: { id: shortId(id), title: 'Итог' } }, loadState(id, 'claude', app));
    }
    if (n === FIRST_ASK + 1) handle('edit', input(app, { file: join(app, 'a.ts') }));
    handle('stop', input(app));
  }
  expect(asked).toEqual([FIRST_ASK, FIRST_ASK + EDITED_ASK]);
});

it('команда терминала: подсказка о записях к файлам из неё', () => {
  const app = folder('My App');
  put(join(app, '.github', 'ci.yml'), 'x');
  put(join(app, 'src', 'a.ts'), 'x');
  record(app, 'deploy', { files: '[.github/ci.yml, src/a.ts]', description: 'Выкладка' });
  register(locate(app));
  const run = (session: string, command: string) =>
    handle('read', { agent: 'claude', session, cwd: app, command }).context;
  const posix = app.replace(/\\/g, '/').replace(/^([A-Z]):/, (_, d) => `/${d.toLowerCase()}`);
  for (const [n, command] of [
    "sed -i 's/a/b/' .github/ci.yml",
    'cat ./src/a.ts | head',
    `Get-Content "${app}\\src\\a.ts"`,
    `python - <<'E'\nopen('${posix}/src/a.ts')\nE`,
  ].entries()) {
    expect(run(`run-${n}`, command), command).toContain('- deploy: Выкладка');
    expect(run(`run-${n}`, command)).toBeUndefined();
  }
  for (const command of ['cat other/src/a.ts', 'cat src/a.tsx', 'cat src/a.ts.map', 'ls']) {
    expect(run('run-none', command), command).toBeUndefined();
  }
});

it('файл менялся после записи — подсказка просит сверить', () => {
  const app = folder('app');
  record(app, 'about-a', { files: '[a.ts]', description: 'Про файл' });
  put(join(app, 'a.ts'), 'x');
  utimesSync(join(app, 'a.ts'), new Date(2090, 1, 1), new Date(2090, 1, 1));
  register(locate(app));
  expect(handle('read', input(app, { command: 'cat a.ts' })).context).toContain(
    '- about-a: Про файл (файл с тех пор менялся, сверь)',
  );
});

it('правки через терминал видны по git: и открытые, и закоммиченные', () => {
  process.env.GIT_COMMITTER_DATE = '2020-01-01T00:00:00Z';
  const app = repo(folder('app'));
  delete process.env.GIT_COMMITTER_DATE;
  put(join(app, 'old.ts'), 'x');
  utimesSync(join(app, 'old.ts'), new Date(2020, 1, 1), new Date(2020, 1, 1));
  handle('prompt', input(app, { prompt: 'поправь' }));
  handle('read', input(app, { command: 'git log' }));
  handle('stop', input(app));
  expect(loadState(id).edited).toBe(false);

  handle('read', input(app, { command: 'сборка' }));
  put(join(app, 'new', 'deep.ts'), 'x');
  save({ session: { id: shortId(id), title: 'Итог' } }, loadState(id, 'claude', app));
  handle('stop', input(app));
  expect(loadState(id).touched.map((f) => basename(f))).toEqual(['deep.ts']);
  expect(loadState(id).edited).toBe(false);
  handle('read', input(app, { command: 'коммит' }));
  git(app, 'add', 'new');
  git(app, 'commit', '-qm', 'x');
  handle('stop', input(app));
  expect(loadState(id)).toMatchObject({ edited: true, ran: false });
});

it('имя вложенного проекта обычным словом — не обращение к нему', () => {
  const group = folder('Group');
  const inner = folder('Group', 'docs');
  put(join(inner, 'package.json'), '{}');
  record(inner, 'a');
  register(locate(group));
  register(locate(inner));
  const run = (command: string) => handle('read', input(group, { command })).context;
  expect(run('git commit -m "fix docs menu"')).toBeUndefined();
  expect(run('cd docs && ls')).toContain('memory_start(project: "docs")');
});
