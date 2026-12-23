import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readIds } from '../src/core/read.ts';
import { loadProjects, locate, register } from '../src/core/registry.ts';
import { search } from '../src/core/search.ts';
import { tokens } from '../src/core/stem.ts';
import { folder, memoryOf, put, record, sandbox } from './helpers.ts';

sandbox();

const same = (...words: string[]) => new Set(words.flatMap(tokens)).size === 1;

it('формы русских слов сводятся к одной основе', () => {
  expect(same('ошибка', 'ошибок', 'ошибки', 'ошибками')).toBe(true);
  expect(same('запись', 'записи', 'записей')).toBe(true);
  expect(same('закладка', 'закладок')).toBe(true);
  expect(same('кеш', 'кеша', 'кешем')).toBe(true);
  expect(same('удалённый', 'удаленный')).toBe(true);
});

it('английские слова, camelCase и пути разбиваются на части', () => {
  expect(tokens('photoCacheTTL src/photo-cache.ts')).toEqual(
    expect.arrayContaining(['photo', 'cach', 'src']),
  );
  expect(same('build', 'builds', 'building')).toBe(true);
});

it('находит запись по другой форме слова и показывает подходящую строку', () => {
  const app = folder('app');
  record(
    app,
    'photo-cache',
    { description: 'Кеш фотографий' },
    'Вступление.\n\nСтарые снимки удаляются через неделю.',
  );
  record(app, 'release', { description: 'Как выпускать релиз' });
  register(locate(app));
  const [hit] = search({ text: 'удаление старых снимков', projects: loadProjects() });
  expect(hit?.id).toBe('app:photo-cache');
  expect(hit?.snippet).toContain('удаляются через неделю');
});

it('видит изменённый файл без перезапуска', () => {
  const app = folder('app');
  record(app, 'one', { description: 'Первая тема' });
  register(locate(app));
  const find = (text: string) => search({ text, projects: loadProjects() }).length;
  expect(find('черепаха')).toBe(0);
  writeFileSync(join(memoryOf(app), 'one.md'), '---\nname: one\ndescription: Черепаха\n---\nx\n');
  expect(find('черепаха')).toBe(1);
});

it('слитые записи не показывает, запись ставит выше заметки о том же', () => {
  const app = folder('app');
  record(app, 'gone', { description: 'Парус', consolidated_into: 'live.md' });
  record(app, 'live', { description: 'Парус' });
  put(join(memoryOf(app), 'sessions', '2026-01-01_a.md'), '---\ndescription: Парус\n---\nПарус\n');
  register(locate(app));
  const ids = search({ text: 'парус', projects: loadProjects() }).map((h) => h.id);
  expect(ids).toEqual(['app:live', 'app:sessions/2026-01-01_a']);
});

it('запись по имени без проекта находит в соседней памяти, при тёзках просит уточнить', () => {
  const app = folder('app');
  const other = folder('other');
  record(other, 'only', {}, 'Единственная');
  record(app, 'twin');
  record(other, 'twin');
  const { id } = register(locate(app));
  register(locate(other));
  expect(readIds(['only'], id)).toContain('# other:only');
  expect(readIds(['twin'], id)).toContain('Текст twin');
  expect(readIds(['twin'], null)).toContain('app:twin, other:twin');
  expect(readIds(['../../projects'], null)).toContain('Нет такой записи');
});

it('слабые совпадения не показывает рядом с точными', () => {
  const app = folder('app');
  record(app, 'site', { description: 'Витрина на стенде' }, 'Доступ к витрине по приглашению.');
  const noise = 'Подбор машины: двигатель, коробка, кузов, пробег. ';
  record(app, 'car', { description: 'Подбор машины' }, `${noise.repeat(8)} Доступ к объявлениям.`);
  for (let i = 0; i < 6; i += 1) record(app, `other-${i}`, {}, noise.repeat(4));
  register(locate(app));
  const ids = search({ text: 'доступ витрина стенд', projects: loadProjects() });
  expect(ids.map((h) => h.id)).toEqual(['app:site']);
});

it('итог сессии читается без сводки при сжатии, сводка — отдельно', () => {
  const app = folder('app');
  const note = (body: string) => `---\ndescription: Т\n---\n\n${body}\n`;
  const file = (name: string) => join(memoryOf(app), 'sessions', `${name}.md`);
  put(file('both'), note('## Сделано\n\nГотово\n\n## Сводка при сжатии\n\nДлинная сводка'));
  put(file('only'), note('## Сводка при сжатии\n\nДлинная сводка'));
  const { id } = register(locate(app));
  const both = readIds(['app:sessions/both'], id);
  expect(both).toContain('Готово');
  expect(both).not.toContain('Длинная сводка');
  expect(both).toContain('memory_read(ids: ["app:sessions/both#compact"])');
  expect(readIds(['app:sessions/both#compact'], id)).toContain('Длинная сводка');
  expect(readIds(['app:sessions/both#compact'], id)).not.toContain('Готово');
  expect(readIds(['app:sessions/only'], id)).toContain('Длинная сводка');
  record(app, 'c#-note', {}, 'О языке');
  expect(readIds(['app:c#-note'], id)).toContain('О языке');
});
