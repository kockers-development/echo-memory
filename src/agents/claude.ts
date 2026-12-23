import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type Agent,
  dropIfPresent,
  editJson,
  isOurs,
  type Json,
  obj,
  putText,
  script,
  skills,
} from './plan.ts';

const NAME = 'echo-memory';
const own = () => process.env.CLAUDE_CONFIG_DIR;
const dir = () => own() || join(homedir(), '.claude');
const settings = () => join(dir(), 'settings.json');
const main = () => join(own() || homedir(), '.claude.json');
const commands = () => join(dir(), 'commands', NAME);

const run = (event: string, timeout: number) => ({
  type: 'command',
  command: `node "${script('hook.mjs')}" claude ${event}`,
  timeout,
});

const call = (name: string, event: string, extra: Json = {}) => ({
  type: 'mcp_tool',
  server: NAME,
  tool: 'hook',
  input: {
    event,
    name,
    agent: 'claude',
    session: '$' + '{session_id}',
    cwd: '$' + '{cwd}',
    ...extra,
  },
  timeout: 10,
});

const file = { file: '$' + '{tool_input.file_path}', subagent: '$' + '{agent_id}' };

const hooks = (): Record<string, Json> => ({
  SessionStart: { hooks: [run('SessionStart', 10)] },
  UserPromptSubmit: {
    hooks: [call('UserPromptSubmit', 'prompt', { prompt: '$' + '{prompt}' })],
  },
  PreToolUse: {
    matcher: 'Read|Bash|PowerShell',
    hooks: [call('PreToolUse', 'read', { ...file, command: '$' + '{tool_input.command}' })],
  },
  PostToolUse: {
    matcher: 'Edit|Write|MultiEdit|NotebookEdit',
    hooks: [call('PostToolUse', 'edit', file)],
  },
  Stop: { hooks: [call('Stop', 'stop', { transcript: '$' + '{transcript_path}' })] },
  PostCompact: { hooks: [run('PostCompact', 10)] },
  SessionEnd: { hooks: [run('SessionEnd', 10)] },
});

export function setHooks(data: Json, wanted: Record<string, Json>) {
  if (!data.hooks && !Object.keys(wanted).length) return;
  const all = obj(data, 'hooks');
  for (const event of new Set([...Object.keys(all), ...Object.keys(wanted)])) {
    const groups = (Array.isArray(all[event]) ? all[event] : []) as Json[];
    const ours = (h: Json) => (h.type === 'mcp_tool' ? h.server === NAME : isOurs(h.command));
    const list = (g: Json) => (Array.isArray(g.hooks) ? (g.hooks as Json[]) : []);
    const mine = groups.filter((g) => list(g).some(ours));
    const want = wanted[event];
    if (want && mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(want)) continue;
    if (!want && !mine.length) continue;
    const next = groups.flatMap((g) => {
      if (!mine.includes(g)) return [g];
      const hooks = list(g).filter((h) => !ours(h));
      return hooks.length ? [{ ...g, hooks }] : [];
    });
    if (want) next.push(want);
    if (next.length) all[event] = next;
    else delete all[event];
  }
  if (!Object.keys(all).length) delete data.hooks;
}

export const claude: Agent = {
  id: 'claude',
  name: 'Claude Code',
  found: () => existsSync(dir()),
  install: (root) => [
    ...editJson(settings(), (data) => setHooks(data, hooks())),
    ...editJson(main(), (data) => {
      obj(data, 'mcpServers')[NAME] = {
        type: 'stdio',
        command: 'node',
        args: [script('server.mjs')],
      };
    }),
    ...skills(root).flatMap((s) => putText(join(commands(), `${s.name}.md`), s.text)),
  ],
  remove: () => [
    ...editJson(settings(), (data) => setHooks(data, {})),
    ...editJson(main(), (data) => {
      const servers = data.mcpServers as Json | undefined;
      if (!servers?.[NAME]) return;
      delete servers[NAME];
      if (!Object.keys(servers).length) delete data.mcpServers;
    }),
    ...dropIfPresent(['remember', 'reflect', 'tidy'].map((n) => join(commands(), `${n}.md`))),
  ],
  after: 'Открытые сессии Claude подхватят память после перезапуска.',
};
