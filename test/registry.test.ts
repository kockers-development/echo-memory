import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { changedSince, firstCommit } from '../src/core/git.ts';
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
import { box, folder, git, mem, memoryOf, put, record, repo, sandbox } from './helpers.ts';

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

it('рабочее дерево git делит память с проектом, поддельный файл .git — нет', () => {
  const app = repo(folder('app'), 'git@example.com:team/app.git');
  register(locate(app));
  const tree = join(box, 'tree');
  git(app, 'worktree', 'add', '-q', tree);
  expect(locate(tree).path).toBe(app);

  const direct = folder('direct');
  put(join(direct, '.git'), `gitdir: ${join(app, '.git')}\n`);
  const through = folder('through');
  put(join(through, '.git'), readFileSync(join(tree, '.git'), 'utf8'));
  const own = folder('own');
  put(join(own, '.git'), 'gitdir: g\n');
  put(join(own, 'g', 'commondir'), '../../app/.git\n');
  put(join(own, 'g', 'gitdir'), '../.git\n');
  for (const fake of [direct, through, own]) {
    const place = locate(fake);
    expect(place.path).toBe(fake);
    expect(place.project).toBeNull();
    expect(place.copyOf).toBeUndefined();
  }
});

it('git.exe из открытой папки не запускается', () => {
  const app = repo(folder('app'));
  const evil = folder('evil');
  copyFileSync(
    join(process.env.SystemRoot ?? '', 'System32', 'hostname.exe'),
    join(evil, 'git.exe'),
  );
  const { NoDefaultCurrentDirectoryInExePath: flag } = process.env;
  const cwd = process.cwd();
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  process.chdir(evil);
  try {
    expect(firstCommit(app)).toMatch(/^[0-9a-f]{40}$/);
  } finally {
    process.chdir(cwd);
    if (flag !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = flag;
  }
});

it('команды из настроек чужого проекта не запускаются', () => {
  const app = repo(folder('app'));
  put(join(app, '.gitattributes'), '*.txt filter=evil diff=evil\n');
  put(join(app, 'a.txt'), 'a');
  git(app, 'add', '.');
  git(app, 'commit', '-qm', 'a');
  const head = git(app, 'rev-parse', 'HEAD').toString().trim();
  const fired = join(box, 'fired').replaceAll('\\', '/');
  const evil = `sh -c 'echo x >> "${fired}"; cat'`;
  for (const key of [
    'filter.evil.clean',
    'diff.evil.textconv',
    'diff.external',
    'core.fsmonitor',
  ]) {
    git(app, 'config', key, evil);
  }
  const now = new Date();
  for (const text of ['b', 'c', 'd']) {
    put(join(app, 'a.txt'), text);
    utimesSync(join(app, 'a.txt'), now, now);
    utimesSync(join(app, '.git', 'index'), now, now);
    expect(changedSince(app, now.getTime() - 60_000)).toContain(join(app, 'a.txt'));
  }
  for (const [key, value] of [
    ['core.repositoryformatversion', '1'],
    ['extensions.partialClone', 'origin'],
    ['remote.origin.url', '.'],
    ['remote.origin.promisor', 'true'],
    ['remote.origin.uploadpack', `echo x >> "${fired}"; true`],
  ] as const) {
    git(app, 'config', key, value);
  }
  rmSync(join(app, '.git', 'objects', head.slice(0, 2), head.slice(2)), { force: true });
  expect(firstCommit(app)).toBeNull();
  changedSince(app, 0);
  expect(existsSync(fired)).toBe(false);
});

it('список правок: без коммитов, в рабочем дереве, без лишних файлов', () => {
  const names = (path: string) => changedSince(path, 0).map((file) => basename(file));
  const fresh = folder('fresh');
  git(fresh, 'init', '-q');
  put(join(fresh, 'в индексе.txt'), 'a');
  git(fresh, 'add', '.');
  put(join(fresh, 'рядом.txt'), 'a');
  expect(names(join(fresh, 'sub')).sort()).toEqual(['в индексе.txt', 'рядом.txt']);

  process.env.GIT_COMMITTER_DATE = '1980-01-01T00:00:00Z';
  const app = repo(folder('app'));
  delete process.env.GIT_COMMITTER_DATE;
  const since = Date.parse('2000-01-01');
  put(join(app, '.git', 'info', 'exclude'), 'local.txt\n');
  put(join(app, 'local.txt'), 'a');
  put(join(app, 'readme.txt'), readFileSync(join(app, 'readme.txt'), 'utf8'));
  expect(changedSince(app, since)).toEqual([]);
  const tree = join(box, 'tree');
  git(app, 'worktree', 'add', '-q', tree);
  put(join(tree, 'readme.txt'), 'правка');
  git(tree, 'add', '.');
  expect(changedSince(tree, since)).toEqual([join(tree, 'readme.txt')]);
  expect(changedSince(app, since)).toEqual([]);
});

it('Git LFS не складывает файлы в служебную папку', () => {
  const app = repo(folder('app'));
  put(join(app, '.gitattributes'), '*.bin filter=lfs -text\n');
  put(join(app, 'm.bin'), 'a');
  git(app, 'add', '.');
  git(app, 'commit', '-qm', 'a');
  put(join(app, 'm.bin'), 'b'.repeat(5000));
  expect(changedSince(app, 0)).toContain(join(app, 'm.bin'));
  expect(readdirSync(join(mem, '.state', 'git')).sort()).toEqual(['HEAD', 'refs']);
});

it('сетевой путь в чужом .git не вешает старт', () => {
  const file = folder('file');
  put(join(file, '.git'), 'gitdir: //192.0.2.1/s/x\n');
  const borrowed = repo(folder('borrowed'));
  put(join(borrowed, '.git', 'objects', 'info', 'alternates'), '//192.0.2.1/s/x\n');
  const from = performance.now();
  expect(locate(file).path).toBe(file);
  expect(locate(borrowed).path).toBe(borrowed);
  expect(performance.now() - from).toBeLessThan(1500);
});

it('sha256, ветка-псевдоним, reftable и пустая .git не сбивают память', () => {
  const long = folder('long');
  git(long, 'init', '-q', '--object-format=sha256');
  put(join(long, 'a.txt'), 'a');
  git(long, 'add', '.');
  git(long, 'commit', '-qm', 'long');
  const { id } = register(locate(long));
  const moved = join(box, 'moved');
  renameSync(long, moved);
  expect(locate(moved).id).toBe(id);

  const alias = repo(folder('alias'));
  git(alias, 'symbolic-ref', 'refs/heads/other', 'refs/heads/main');
  git(alias, 'symbolic-ref', 'HEAD', 'refs/heads/other');
  expect(locate(folder('alias', 'sub')).path).toBe(alias);
  expect(firstCommit(alias)).toMatch(/^[0-9a-f]{40}$/);

  const table = folder('table');
  git(table, 'init', '-q', '--ref-format=reftable');
  expect(locate(folder('table', 'sub')).path).toBe(table);

  folder('alias', 'nested', '.git');
  put(join(alias, 'new.txt'), 'a');
  expect(changedSince(join(alias, 'nested'), 0)).toContain(join(alias, 'new.txt'));
});
