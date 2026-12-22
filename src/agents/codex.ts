import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readText } from '../core/files.ts';
import { setHooks } from './claude.ts';
import {
  type Agent,
  type Change,
  dropIfPresent,
  editJson,
  type Json,
  putText,
  script,
  skills,
} from './plan.ts';

const NAME = 'echo-memory';
const CONTEXT_TOKENS = 6000;
const dir = () => process.env.CODEX_HOME || join(homedir(), '.codex');
const config = () => join(dir(), 'config.toml');
const skill = (name: string) => join(dir(), 'skills', `${NAME}-${name}`, 'SKILL.md');

const run = (event: string, extra: Json = {}) => ({
  hooks: [
    {
      type: 'command',
      command: `node "${script('hook.mjs')}" codex ${event}`,
      timeout: 10,
      ...extra,
    },
  ],
});

const hooks = (): Record<string, Json> => ({
  SessionStart: run('SessionStart', { additionalContextLimit: CONTEXT_TOKENS }),
  UserPromptSubmit: run('UserPromptSubmit'),
  PostToolUse: { matcher: '^apply_patch$', ...run('PostToolUse') },
  Stop: run('Stop'),
  SessionEnd: run('SessionEnd', { timeout: 3 }),
});

const HEADER = /^\s*\[+\s*([^\]]+?)\s*\]+/;
const isTable = (line: string, nested: boolean) => {
  const name = HEADER.exec(line)?.[1]?.replace(/["'\s]/g, '');
  return name === `mcp_servers.${NAME}` || (nested && name?.startsWith(`mcp_servers.${NAME}.`));
};

export function editToml(source: string, table: string | null): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const out: string[] = [];
  let inside = false;
  let placed = false;
  for (const line of lines) {
    if (HEADER.test(line)) {
      inside = Boolean(isTable(line, table === null));
      if (inside && table !== null) {
        out.push(...table.split('\n'), '');
        placed = true;
      }
      if (inside && table === null && out.at(-1) === '') out.pop();
    }
    if (!inside) out.push(line);
  }
  let text = out.join(eol);
  if (table !== null && !placed) {
    const gap = !text ? '' : text.endsWith('\n') ? eol : eol + eol;
    text += gap + table.split('\n').join(eol) + eol;
  }
  return table === null && source.endsWith('\n') && text && !text.endsWith('\n')
    ? text + eol
    : text;
}

function toml(table: string | null): Change[] {
  const before = readText(config());
  if (before === null && table === null) return [];
  const text = editToml(before ?? '', table);
  if (text === before) return [];
  return [text ? { path: config(), text } : { path: config() }];
}

export const codex: Agent = {
  id: 'codex',
  name: 'Codex',
  found: () => existsSync(dir()),
  install: (root) => [
    ...editJson(join(dir(), 'hooks.json'), (data) => setHooks(data, hooks())),
    ...toml(
      [`[mcp_servers.${NAME}]`, 'command = "node"', `args = ["${script('server.mjs')}"]`].join(
        '\n',
      ),
    ),
    ...skills(root).flatMap((s) => putText(skill(s.name), s.text)),
  ],
  remove: () => [
    ...editJson(join(dir(), 'hooks.json'), (data) => setHooks(data, {})),
    ...toml(null),
    ...dropIfPresent(['remember', 'reflect', 'tidy'].map(skill)),
  ],
  after: 'В Codex один раз подтверди хуки: команда /hooks или «Настройки → Хуки».',
};
