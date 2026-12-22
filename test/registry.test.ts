import { renameSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  findProject,
  loadProjects,
  locate,
  neighbours,
  pathForSlug,
  register,
  slug,
} from '../src/core/registry.ts';
import { scan } from '../src/core/scan.ts';
import { box, folder, put, record, repo, sandbox } from './helpers.ts';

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
