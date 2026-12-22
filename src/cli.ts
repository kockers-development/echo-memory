#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { appDir, describeChange } from './agents/plan.ts';
import {
  AGENTS,
  connect,
  copyProgram,
  disconnect,
  plan,
  root,
  type Step,
  versionOf,
} from './app.ts';
import { backup, setRemote } from './core/backup.ts';
import { cliCommand, home } from './core/files.ts';
import { moveMemory } from './core/move.ts';
import { noteNames, readNotes } from './core/records.ts';
import {
  alive,
  changeProjects,
  findProject,
  label,
  loadProjects,
  memoryDir,
  type Project,
  recordCount,
} from './core/registry.ts';
import { scan } from './core/scan.ts';
import { search } from './core/search.ts';
import { buildStart } from './core/start.ts';
import { recordsWord } from './core/words.ts';
import { doctor } from './doctor.ts';

const HELP = `Echo Memory — общая память проектов для Claude Code, Antigravity, OpenCode и Codex

  install [агенты] [--yes]    подключить найденных агентов или только названных
  uninstall [агенты] [--yes]  отключить агентов, память не трогать
  doctor                      проверить установку
  search <слова>              найти в памяти; --project <проект> — только в нём
  projects [--lost]           проекты и число записей; --lost — у которых пропала папка
  move <проект> <папка>       привязать память к новой папке
  archive <проект>            убрать проект со старта, поиск его находит
  stats                       сколько чего накоплено
  backup [--remote <адрес>]   отправить копию сейчас; --remote включает ежедневную отправку

Агенты: ${AGENTS.map((a) => a.id).join(', ')}`;

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        yes: { type: 'boolean', short: 'y' },
        quiet: { type: 'boolean' },
        lost: { type: 'boolean' },
        project: { type: 'string' },
        remote: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch {
    console.error(`неизвестный ключ или ключ без значения. Справка: ${cliCommand()} help`);
    process.exit(1);
  }
}

const { values, positionals } = parse();
const [command = 'help', ...args] = positionals;
const say = (text = '') => {
  if (!values.quiet) console.log(text);
};

async function agreed(question: string): Promise<boolean> {
  if (values.yes) return true;
  if (!process.stdin.isTTY) throw new Error('нет терминала для вопроса: добавь --yes');
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await ask.question(`${question} [д/н] `);
  ask.close();
  return /^(д|да|y|yes)$/i.test(answer.trim());
}

function pick(): string[] {
  const wrong = args.filter((a) => !AGENTS.some((x) => x.id === a));
  if (wrong.length) throw new Error(`нет такого агента: ${wrong.join(', ')}`);
  return args;
}

function preview(steps: Step[]) {
  for (const { agent, changes, error } of steps) {
    say(`\n${agent.name}`);
    if (error) say(`  ⚠ ${error}`);
    else if (!changes.length) say('  менять нечего');
    for (const change of changes) say(`  ${describeChange(change)}`);
  }
}

function report(steps: Step[]) {
  for (const { agent, error } of steps) {
    if (!error) continue;
    say(`⚠ ${agent.name}: ${error}`);
    process.exitCode = 1;
  }
}

async function install() {
  const steps = plan(pick(), 'install');
  if (!steps.length) throw new Error('не нашлось ни одного из поддерживаемых агентов');
  say(`Echo Memory ${versionOf(root)} → ${appDir()}`);
  preview(steps);
  if (!(await agreed('\nУстановить? Прежние настройки сохранятся рядом с памятью.'))) return;
  copyProgram();
  const saved = connect(steps);
  const { added } = scan();
  say(`\nГотово. Память: ${home()}`);
  if (added.length) say(`Найдено папок памяти: ${added.length}`);
  if (existsSync(saved)) say(`Прежние настройки: ${saved}`);
  for (const { agent, error } of steps) if (agent.after && !error) say(`• ${agent.after}`);
  say(`Проверить: ${cliCommand()} doctor`);
  report(steps);
}

async function uninstall() {
  const steps = plan(pick(), 'remove');
  if (!steps.length) return say('Подключённых агентов нет');
  preview(steps);
  if (!(await agreed('\nОтключить?'))) return;
  disconnect(steps);
  say(`\nГотово. Память осталась в ${home()}`);
  report(steps);
}

function need(query: string | undefined): Project {
  const project = query ? findProject(query) : null;
  if (!project) throw new Error(query ? `проекта «${query}» в памяти нет` : 'назови проект');
  return project;
}

function find() {
  const query = args.join(' ');
  if (!query) throw new Error('что искать?');
  const all = loadProjects();
  const hits = search({ text: query, projects: values.project ? [need(values.project)] : all });
  if (!hits.length) return say('Ничего не найдено');
  for (const h of hits) say(`${h.id} — ${h.title}${h.snippet ? `\n  ${h.snippet}` : ''}`);
}

function projects() {
  const { lost } = scan();
  const all = loadProjects();
  for (const p of values.lost ? lost : all) {
    const mark = p.status === 'archived' ? ' · архив' : alive(p) ? '' : ' · папки нет';
    say(
      `${label(p, all)} — ${recordsWord(recordCount(p.id))}${mark}${p.path ? `\n  ${p.path}` : ''}`,
    );
  }
}

function move() {
  const project = need(args[0]);
  const path = resolve(args[1] ?? '');
  if (!args[1] || !existsSync(path))
    throw new Error('укажи папку, которая уже есть на диске: move <проект> <папка>');
  const merged = moveMemory(project, path);
  say(`Память «${label(project, loadProjects())}» теперь у папки ${path}`);
  if (merged)
    say(`У папки уже была своя память — она объединена с перенесённой, файлов: ${merged}`);
}

function archive() {
  const { id } = need(args[0]);
  changeProjects((all) => {
    const entry = all.find((p) => p.id === id);
    if (entry) entry.status = 'archived';
  });
  say('Проект в архиве: на старте не виден, поиском находится');
}

function stats() {
  scan();
  const all = loadProjects();
  const month = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const sum = (count: (p: Project) => number) => all.reduce((n, p) => n + count(p), 0);
  const fresh = all.flatMap((p) => readNotes(memoryDir(p.id), 1000)).filter((n) => n.date >= month);
  const sizes = all
    .filter(alive)
    .map((p) => ({ name: label(p, all), n: startSize(p) }))
    .sort((a, b) => b.n - a.n);
  say(`Проектов: ${all.length}, в архиве: ${all.filter((p) => p.status === 'archived').length}`);
  say(`Записей: ${sum((p) => recordCount(p.id))}`);
  say(
    `Итогов сессий: ${sum((p) => noteNames(memoryDir(p.id)).length)}, за 30 дней: ${fresh.length}`,
  );
  say(`Из них черновиков: ${fresh.filter((n) => n.draft).length}`);
  if (sizes[0]) say(`Самый длинный старт: ${sizes[0].name}, ${sizes[0].n} символов`);
}

const startSize = (p: Project) =>
  buildStart({ id: p.id, path: p.path ?? '', dir: memoryDir(p.id), project: p }, null).text.length;

const commands: Record<string, () => unknown> = {
  install,
  uninstall,
  search: find,
  projects,
  move,
  archive,
  stats,
  help: () => say(HELP),
  async doctor() {
    const checks = await doctor();
    for (const { ok, text } of checks) say(`${ok === null ? '·' : ok ? '✓' : '✗'} ${text}`);
    if (checks.some((c) => c.ok === false)) process.exitCode = 1;
  },
  backup() {
    const old = values.remote ? setRemote(values.remote) : null;
    if (old) {
      say(`В прежней истории git могли остаться пароли, поэтому копия начата с чистой истории`);
      say(`Старая история лежит в ${old}. Не нужна — удали эту папку`);
    }
    say(backup());
  },
};

try {
  const run = commands[values.help ? 'help' : command];
  if (!run) throw new Error(`нет команды «${command}». Список: ${cliCommand()} help`);
  await run();
} catch (error) {
  if (!values.quiet) console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
