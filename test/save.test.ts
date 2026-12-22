import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { field, parse } from '../src/core/frontmatter.ts';
import { withRecord } from '../src/core/records.ts';
import { locate, register } from '../src/core/registry.ts';
import { recordName, save } from '../src/core/save.ts';
import { loadState } from '../src/core/state.ts';
import { folder, mem, memoryOf, put, record, sandbox } from './helpers.ts';

sandbox();

const session = (id: string) => ({ id, title: 'Итог', done: 'Сделали', next: 'Продолжить' });
const entry = (name: string, extra = {}) => ({
  name,
  title: `Заголовок ${name}`,
  body: `Тело ${name}`,
  kind: 'gotcha',
  ...extra,
});
const index = (path: string) => readFileSync(join(memoryOf(path), 'MEMORY.md'), 'utf8');

it('один вызов сохраняет заметку, запись и индекс', () => {
  const app = folder('app');
  const state = loadState('11111111-aaaa', 'codex', app);
  const out = save({ session: session('11111111'), records: [entry('cache-ttl')] }, state);
  expect(out).toContain('Новая запись: app:cache-ttl');
  const [name] = readdirSync(join(memoryOf(app), 'sessions'));
  expect(name).toMatch(/^\d{4}-\d{2}-\d{2}_11111111\.md$/);
  const { fields, body } = parse(readFileSync(join(memoryOf(app), 'sessions', name ?? ''), 'utf8'));
  expect(field(fields, 'agent')).toBe('codex');
  expect(body).toContain('## Дальше\n\nПродолжить');
  expect(index(app)).toContain('- [Заголовок cache-ttl](cache-ttl.md)');
  expect(index(app)).toContain('дальше: Продолжить');
});

it('две сессии в одной папке не перезаписывают друг друга', () => {
  const app = folder('app');
  save({ session: session('11111111') }, loadState('11111111-a', 'claude', app));
  save({ session: session('22222222') }, loadState('22222222-b', 'claude', app));
  expect(readdirSync(join(memoryOf(app), 'sessions'))).toHaveLength(2);
});

it('повторная запись растёт до факта, прежняя версия сохраняется', () => {
  const app = folder('app');
  const state = loadState('11111111-a', 'claude', app);
  record(
    app,
    'old',
    { seen: '1', originSessionId: 'keep-me' },
    'Длинный прежний текст '.repeat(10),
  );
  const out = save({ records: [entry('old')] }, state);
  expect(out).toContain('Обновлена: app:old');
  expect(out).toContain('заметно короче');
  const { fields } = parse(readFileSync(join(memoryOf(app), 'old.md'), 'utf8'));
  expect(field(fields, 'seen')).toBe(2);
  expect(field(fields, 'status')).toBe('fact');
  expect(field(fields, 'originSessionId')).toBe('keep-me');
  expect(index(app)).toMatch(/## Факты\n\n- \[Заголовок old\]\(old\.md\)/);
  const [project] = readdirSync(join(mem, '.state', 'replaced'));
  const [copy] = readdirSync(join(mem, '.state', 'replaced', project ?? ''));
  expect(
    readFileSync(join(mem, '.state', 'replaced', project ?? '', copy ?? ''), 'utf8'),
  ).toContain('Длинный прежний текст');
});

it('секреты не доходят до диска', () => {
  const app = folder('app');
  const key = `ghp_${'x'.repeat(36)}`;
  save(
    {
      session: { ...session('11111111'), done: `Ключ ${key}` },
      records: [entry('a', { title: `Ключ ${key}`, body: key })],
    },
    loadState('11111111-a', 'opencode', app),
  );
  const dir = memoryOf(app);
  const all = ['MEMORY.md', 'a.md', `sessions/${readdirSync(join(dir, 'sessions'))[0]}`];
  for (const f of all) expect(readFileSync(join(dir, f), 'utf8')).not.toContain(key);
});

it('запись о файлах вложенного проекта попадает в его память', () => {
  const group = folder('Group');
  const inner = folder('Group', 'Inner');
  put(join(inner, 'package.json'), '{}');
  register(locate(group));
  register(locate(inner));
  save(
    { records: [entry('deep', { files: ['Inner/src/a.ts'] }), entry('wide')] },
    loadState('11111111-a', 'claude', group),
  );
  expect(existsSync(join(memoryOf(inner), 'deep.md'))).toBe(true);
  expect(existsSync(join(memoryOf(group), 'wide.md'))).toBe(true);
});

it('о похожей записи предупреждает, но не сливает', () => {
  const app = folder('app');
  record(app, 'photo-cache-ttl', { description: 'Кеш фотографий живёт семь дней' });
  const out = save(
    { records: [entry('photo-cache-lifetime', { title: 'Кеш фотографий живёт неделю' })] },
    loadState('11111111-a', 'claude', app),
  );
  expect(out).toContain('похожа на «photo-cache-ttl»');
  expect(existsSync(join(memoryOf(app), 'photo-cache-ttl.md'))).toBe(true);
});

it('плохая запись не мешает сохранить остальное', () => {
  const app = folder('app');
  const out = save(
    { session: session('11111111'), records: [entry('good'), entry('bad', { body: '' })] },
    loadState('11111111-a', 'claude', app),
  );
  expect(out).toContain('Новая запись: app:good');
  expect(out).toContain('Не сохранено: записи «bad»');
});

it('имя записи не выходит из папки и не затирает индекс', () => {
  expect(recordName('../../evil')).toBe('evil');
  expect(recordName('MEMORY.md')).toBe('memory-record');
  expect(recordName('con')).toBe('con-record');
  expect(() => recordName('///')).toThrow();
});

it('строка индекса: чужие строки и порядок не меняются', () => {
  const md =
    '# Память\n\n- [А](a.md) — своё пояснение\n\n<!-- memory:sessions -->\n<!-- /memory:sessions -->\n';
  const next = withRecord(md, { name: 'b', title: 'Б', fact: false });
  expect(next).toBe(md.replace('пояснение\n', 'пояснение\n- [Б](b.md)\n'));
  expect(withRecord(next, { name: 'b', title: 'Б', fact: false })).toBe(next);
  const fact = withRecord(next, { name: 'a', title: 'А', fact: true });
  expect(fact.match(/\(a\.md\)/g)).toHaveLength(1);
  expect(fact).toMatch(/^# Память\n\n## Факты\n\n- \[А\]\(a\.md\)/);
});
