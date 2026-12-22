import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { firstCommit } from '../src/core/git.ts';
import { moveMemory } from '../src/core/move.ts';
import {
  changeProjects,
  findProject,
  loadProjects,
  locate,
  neighbours,
  pathForSlug,
  register,
  slug,
} from '../src/core/registry.ts';
import { scan } from '../src/core/scan.ts';
import { box, folder, memoryOf, put, record, repo, sandbox } from './helpers.ts';

sandbox();

describe('папка проекта', () => {
  it('подпапка git-проекта пользуется его памятью', () => {
    const app = repo(folder('app'));
    expect(locate(folder('app', 'src', 'deep')).path).toBe(app);
  });

  it('подпапка проекта без git не заводит свою память', () => {
    const app = folder('app');
    register(locate(app));
    expect(locate(folder('app', 'videos', 'one')).path).toBe(app);
  });

  it('новая папка внутри группы — отдельный проект, а не память группы', () => {
    const group = folder('group');
    register(locate(group));
    put(join(folder('group', 'first'), 'AGENTS.md'), '');
    expect(locate(folder('group', 'second', 'src')).path).toBe(join(group, 'second'));
    expect(locate(group).path).toBe(group);
  });

  it('проект в незнакомой группе не попадает в память группы', () => {
    register(locate(folder('all')));
    put(join(folder('all', 'apps', 'one'), 'package.json'), '{}');
    register(locate(repo(folder('all', 'apps', 'one'))));
    put(join(folder('all', 'tweaks', 'old'), 'package.json'), '{}');
    expect(locate(folder('all', 'tweaks', 'new', 'src')).path).toBe(
      join(box, 'all', 'tweaks', 'new'),
    );
    expect(locate(join(box, 'all', 'tweaks')).path).toBe(join(box, 'all', 'tweaks'));
  });

  it('домашняя папка — не группа: у папки внутри своя память', () => {
    const before = process.env.USERPROFILE;
    process.env.USERPROFILE = folder('home');
    try {
      register(locate(join(box, 'home')));
      const deep = folder('home', 'Downloads', 'thing');
      expect(locate(deep).path).toBe(deep);
    } finally {
      process.env.USERPROFILE = before;
    }
  });

  it('папка с файлами проекта не становится группой из-за вложенной памяти', () => {
    const app = folder('app');
    put(join(app, 'package.json'), '{}');
    register(locate(app));
    register(locate(repo(folder('app', 'vendor', 'lib'))));
    expect(locate(folder('app', 'src')).path).toBe(app);
  });

  it('регистр букв в пути не важен', () => {
    const app = folder('App');
    const { id } = register(locate(app));
    expect(locate(app.toUpperCase()).id).toBe(id);
  });
});

describe('переименование', () => {
  it('память переезжает за переименованной папкой с git', () => {
    const old = repo(folder('Old'), 'https://user:secret@example.com/team/app.git');
    record(old, 'one');
    const { id } = register(locate(old));
    expect(JSON.stringify(loadProjects())).not.toContain('secret');
    const next = join(box, 'New');
    renameSync(old, next);
    const place = locate(next);
    expect(place.id).toBe(id);
    expect(loadProjects()).toMatchObject([{ id, path: next, aliases: [old] }]);
  });

  it('копия рядом с живым проектом память не забирает', () => {
    const app = repo(folder('App'), 'git@example.com:team/app.git');
    const { id } = register(locate(app));
    const copy = repo(folder('App-main'), 'https://example.com/team/app');
    const place = locate(copy);
    expect(place.id).not.toBe(id);
    expect(place.copyOf?.id).toBe(id);
    expect(loadProjects()).toHaveLength(1);
  });

  it('два пропавших кандидата — не угадывает', () => {
    for (const name of ['A', 'B']) {
      const path = repo(folder(name), 'https://example.com/x/y');
      register(locate(path));
    }
    renameSync(join(box, 'A'), join(box, 'gone-a'));
    renameSync(join(box, 'B'), join(box, 'gone-b'));
    const place = locate(join(box, 'gone-a'));
    expect(place.project).toBeNull();
    expect(place.maybe).toBeTruthy();
  });
});

it('соседи: группа видит проекты внутри, проект — папки выше', () => {
  const group = folder('group');
  const inner = folder('group', 'inner');
  put(join(inner, 'package.json'), '{}');
  register(locate(group));
  register(locate(inner));
  expect(neighbours(locate(inner)).up.map((p) => p.path)).toEqual([group]);
  expect(neighbours(locate(group)).down.map((p) => p.path)).toEqual([inner]);
});

it('разные папки с одинаковым ключом не делят память', () => {
  const a = folder('a b');
  const b = folder('a-b');
  expect(slug(a)).toBe(slug(b));
  expect(register(locate(a)).id).not.toBe(register(locate(b)).id);
});

it('находит проект по имени, прежнему имени и пути', () => {
  const app = folder('Some App');
  const { id } = register(locate(app));
  for (const query of ['some app', 'Some App', app, 'some']) {
    expect(findProject(query)?.id).toBe(id);
  }
  expect(findProject('нет такого')).toBeNull();
});

it('опись: живую папку находит по ключу, пропавшую помечает', () => {
  const live = folder('Live One');
  record(live, 'one');
  record(join(box, 'Gone Two'), 'two');
  expect(pathForSlug(slug(live))).toBe(live);
  const { added, lost } = scan();
  expect(added).toHaveLength(2);
  expect(lost.map((p) => p.name)).toEqual(['Gone Two']);
  expect(basename(loadProjects().find((p) => p.path)?.path ?? '')).toBe('Live One');
  expect(scan().added).toHaveLength(0);
});

it('папка вернулась из архива — память снова с ней', () => {
  const path = join(box, 'Back');
  record(path, 'one');
  scan();
  changeProjects((all) => {
    for (const p of all) p.status = 'archived';
  });
  folder('Back');
  const place = locate(path);
  expect(place.dir).toBe(memoryOf(path));
  expect(loadProjects()).toMatchObject([{ path }]);
  expect(loadProjects()[0]?.status).toBeUndefined();
});

describe('перенос памяти', () => {
  const both = () => {
    const old = join(box, 'Old');
    record(old, 'one');
    put(join(memoryOf(old), 'MEMORY.md'), '- [Своя строка](one.md) — пояснение\n');
    const next = folder('Next');
    record(next, 'two', { status: 'fact' });
    put(join(memoryOf(next), 'sessions', '2026-01-02_aaaaaaaa.md'), '---\nname: n\n---\n\nx\n');
    register(locate(next));
    scan();
    const project = findProject('Old');
    if (!project) throw new Error('нет Old');
    return { old, next, project };
  };

  it('память новой папки вливается в прежнюю', () => {
    const { old, next, project } = both();
    expect(moveMemory(project, next)).toBe(2);
    expect(readdirSync(memoryOf(old)).sort()).toEqual([
      'MEMORY.md',
      'one.md',
      'sessions',
      'two.md',
    ]);
    const index = readFileSync(join(memoryOf(old), 'MEMORY.md'), 'utf8');
    expect(index).toContain('- [Своя строка](one.md) — пояснение');
    expect(index).toContain('(two.md)');
    expect(existsSync(memoryOf(next))).toBe(false);
    expect(locate(next).id).toBe(project.id);
    expect(loadProjects()).toHaveLength(1);
  });

  it('одинаковые имена — отказ, ничего не тронуто', () => {
    const { old, next, project } = both();
    record(next, 'one');
    expect(() => moveMemory(project, next)).toThrow('one.md');
    expect(existsSync(join(memoryOf(next), 'two.md'))).toBe(true);
    expect(existsSync(join(memoryOf(old), 'two.md'))).toBe(false);
    expect(loadProjects()).toHaveLength(2);
  });
});

describe('чья память', () => {
  it('новая папка с тем же ключом не получает память удалённой', () => {
    const gone = folder('Кеш');
    record(gone, 'one');
    const { id } = register(locate(gone));
    rmSync(gone, { recursive: true });
    const place = locate(folder('Дом'));
    expect(place.project).toBeNull();
    expect(place.id).not.toBe(id);
    expect(loadProjects()).toMatchObject([{ path: gone }]);
  });

  it('настоящее имя важнее прежнего', () => {
    const alpha = repo(folder('Alpha'));
    const old = register(locate(alpha));
    renameSync(alpha, join(box, 'Beta'));
    expect(locate(join(box, 'Beta')).id).toBe(old.id);
    expect(findProject('Alpha')?.id).toBe(old.id);
    const fresh = register(locate(folder('Alpha')));
    expect(fresh.id).not.toBe(old.id);
    expect(findProject('Alpha')?.id).toBe(fresh.id);
    expect(findProject('Beta')?.id).toBe(old.id);
  });

  it('тёзок не угадывает, а перечисляет', () => {
    const one = register(locate(folder('one', 'app')));
    register(locate(folder('two', 'app')));
    expect(() => findProject('app')).toThrow('one/app, two/app');
    expect(findProject('one/app')?.id).toBe(one.id);
    expect(findProject((one.path ?? '').replaceAll('\\', '/'))?.id).toBe(one.id);
  });

  it('git спрашивает о папке один раз', () => {
    const app = repo(folder('app'));
    const first = firstCommit(app);
    expect(first).toMatch(/^[0-9a-f]{40}$/);
    rmSync(join(app, '.git'), { recursive: true });
    expect(firstCommit(app)).toBe(first);
  });
});

it('при слиянии строки индекса обеих папок остаются', () => {
  const old = join(box, 'Old');
  const next = folder('Next');
  record(old, 'one');
  record(next, 'two');
  put(
    join(memoryOf(next), 'MEMORY.md'),
    '# Память\n\nСвоё правило.\n\n- [Две](two.md) — пояснение\n\n<!-- memory:sessions -->\n- [2026-01-02 — Итог](sessions/a.md)\n<!-- /memory:sessions -->\n',
  );
  scan();
  const project = findProject('Old');
  if (!project) throw new Error('нет Old');
  moveMemory(project, next);
  const index = readFileSync(join(memoryOf(old), 'MEMORY.md'), 'utf8');
  expect(index).toContain('Своё правило.');
  expect(index).toContain('](two.md) — пояснение');
  expect(index.match(/two\.md/g)).toHaveLength(1);
  expect(index.match(/<!-- memory:sessions -->/g)).toHaveLength(1);
  expect(index).not.toContain('sessions/a.md');
});
