import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { appDir, installed, script } from './agents/plan.ts';
import { AGENTS, plan, root, versionOf } from './app.ts';
import { backupState } from './core/backup.ts';
import { cliCommand, home, readText, stateDir } from './core/files.ts';
import { locate } from './core/registry.ts';
import { START_LIMIT } from './core/start.ts';

const DAY = 86400000;
const START_MS = 300;
const INSTALL = 'npx github:kockers-development/echo-memory#semver:1 install';

export interface Check {
  ok: boolean | null;
  text: string;
}

const good = (text: string): Check => ({ ok: true, text });
const bad = (text: string): Check => ({ ok: false, text });
const note = (text: string): Check => ({ ok: null, text });

function serverTools(): Promise<Check> {
  return new Promise((resolve) => {
    const from = performance.now();
    const child = spawn(process.execPath, [script('server.mjs')], { windowsHide: true });
    let out = '';
    const done = (check: Check) => {
      clearTimeout(timer);
      child.kill();
      resolve(check);
    };
    const timer = setTimeout(() => done(bad('MCP-сервер не ответил за 10 секунд')), 10000);
    child.on('error', (error) => done(bad(`MCP-сервер не запустился: ${error.message}`)));
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const reply = out.split('\n').find((l) => l.includes('"id":2'));
      if (!reply) return;
      const n = JSON.parse(reply).result?.tools?.length;
      const ms = Math.round(performance.now() - from);
      done(
        n === 4
          ? good(`MCP-сервер отвечает за ${ms} мс`)
          : bad('MCP-сервер отдал не все инструменты'),
      );
    });
    const send = (message: object) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'doctor', version: '1' },
      },
    });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
  });
}

function startHook(): Check {
  const input = JSON.stringify({ session_id: 'doctor-check', cwd: process.cwd() });
  const run = () => {
    const from = performance.now();
    const res = spawnSync(process.execPath, [script('hook.mjs'), 'claude', 'SessionStart'], {
      input,
      encoding: 'utf8',
      windowsHide: true,
    });
    return { res, ms: Math.round(performance.now() - from) };
  };
  const first = run();
  const { res, ms } = first.ms <= START_MS ? first : run();
  try {
    const n = JSON.parse(res.stdout).hookSpecificOutput.additionalContext.length;
    const text = `Старт в этой папке: ${n} символов за ${ms} мс`;
    if (n > START_LIMIT) return bad(`${text}, лимит — ${START_LIMIT}`);
    return ms <= START_MS ? good(text) : note(`${text}, дольше ${START_MS} мс`);
  } catch {
    return bad(`Хук старта не ответил: ${(res.stderr || res.error?.message || '').slice(0, 300)}`);
  }
}

function errors(): Check {
  const since = Date.now() - 3 * DAY;
  const fresh = (readText(join(stateDir(), 'errors.log')) ?? '')
    .split('\n')
    .filter((l) => /^\d{4}-\d\d-\d\dT/.test(l) && Date.parse(l.split(' ')[0] ?? '') > since);
  if (!fresh.length) return good('Ошибок за три дня нет');
  return bad(`Ошибок за три дня: ${fresh.length}. Последняя: ${fresh.at(-1)?.slice(0, 200)}`);
}

function copies(): Check {
  if (!existsSync(join(home(), '.git'))) {
    return note(
      `Внешней копии нет. Включить: ${cliCommand()} backup --remote <адрес приватного репозитория>`,
    );
  }
  const { pushed, error } = backupState();
  if (error) return bad(`Копия не отправилась: ${error}`);
  if (!pushed) return note('Изменения хранятся в локальном git, внешняя копия не настроена');
  const days = Math.floor((Date.now() - pushed) / DAY);
  return days > 3 ? bad(`Последняя копия ${days} дн. назад`) : good('Внешняя копия свежая');
}

export async function doctor(): Promise<Check[]> {
  const out: Check[] = [];
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  const fits = major > 22 || (major === 22 && minor >= 4);
  out.push(fits ? good(`Node ${process.versions.node}`) : bad('Нужен Node 22.4 или новее'));
  const version = versionOf(appDir());
  if (!version) return [...out, bad(`Программа не установлена. Запусти: ${INSTALL}`)];
  const mine = versionOf(root);
  out.push(
    version === mine ? good(`Версия ${version}`) : note(`Установлена ${version}, доступна ${mine}`),
  );
  const known = installed().agents;
  for (const agent of AGENTS) {
    if (!agent.found()) continue;
    if (!known.includes(agent.id)) {
      out.push(note(`${agent.name} есть, но не подключён`));
      continue;
    }
    const [step] = plan([agent.id], 'install');
    if (step?.error) out.push(bad(`${agent.name}: ${step.error}`));
    else if (step?.changes.length) {
      out.push(bad(`${agent.name}: настройки изменились, запусти ${cliCommand()} install`));
    } else out.push(good(`${agent.name} подключён`));
  }
  out.push(await serverTools(), startHook(), errors(), copies());
  const place = locate(process.cwd());
  out.push(
    note(place.project ? `Память этой папки: ${place.dir}` : 'У этой папки памяти пока нет'),
  );
  return out;
}
