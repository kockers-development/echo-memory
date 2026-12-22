import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { snapshot } from './backup.ts';
import { home, readText } from './files.ts';
import { refreshIndex } from './notes.ts';
import { dropSessions, FACTS, readRecords, withRecord } from './records.ts';
import { changeProjects, loadProjects, memoryDir, type Project, rebind, same } from './registry.ts';

function filesOf(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)))
    .filter((name) => name !== 'MEMORY.md');
}

function ownLines(dir: string): string {
  const index = (readText(join(dir, 'MEMORY.md')) ?? '').replace(/\r\n/g, '\n');
  return dropSessions(index)
    .replace(/^\s*# .*\n/, '')
    .split('\n')
    .filter((l) => l.trim() !== FACTS)
    .join('\n')
    .trim();
}

function merge(from: string, to: string) {
  const files = filesOf(from);
  const twins = files.filter((name) => existsSync(join(to, name)));
  if (twins.length) {
    throw new Error(
      `у обеих папок есть файлы ${twins.join(', ')}. Переименуй их в ${from} и повтори move`,
    );
  }
  if (existsSync(join(home(), '.git'))) snapshot();
  const records = readRecords(from);
  const lines = ownLines(from);
  for (const name of files) {
    mkdirSync(dirname(join(to, name)), { recursive: true });
    renameSync(join(from, name), join(to, name));
  }
  refreshIndex(to, (index) =>
    records.reduce(
      (text, r) => withRecord(text, { name: r.name, title: r.title, fact: r.fact }),
      lines ? `${dropSessions(index).trimEnd()}\n\n${lines}\n` : index,
    ),
  );
  rmSync(join(from, 'MEMORY.md'), { force: true });
  for (const dir of [join(from, 'sessions'), from, dirname(from)]) {
    if (existsSync(dir) && !readdirSync(dir).length) rmdirSync(dir);
  }
  return files.length;
}

export function moveMemory(project: Project, path: string): number {
  const other = loadProjects().find((p) => p.id !== project.id && p.path && same(p.path, path));
  const merged = other ? merge(memoryDir(other.id), memoryDir(project.id)) : 0;
  if (other) {
    changeProjects((all) =>
      all.splice(
        all.findIndex((p) => p.id === other.id),
        1,
      ),
    );
  }
  rebind(project.id, path);
  return merged;
}
