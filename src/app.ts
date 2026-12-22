import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { antigravity } from './agents/antigravity.ts';
import { claude } from './agents/claude.ts';
import { codex } from './agents/codex.ts';
import { opencode } from './agents/opencode.ts';
import {
  type Agent,
  appDir,
  apply,
  type Change,
  dropEmpty,
  installed,
  saveInstalled,
} from './agents/plan.ts';
import { readJson, stateDir } from './core/files.ts';
import { same } from './core/registry.ts';

export const AGENTS: Agent[] = [claude, antigravity, opencode, codex];
const PARTS = [
  'dist',
  'skills',
  'assets',
  'plugin.json',
  'hooks.json',
  'mcp_config.json',
  'LICENSE',
];

export const root = fileURLToPath(new URL('..', import.meta.url));
export const versionOf = (dir: string) =>
  readJson<{ version: string }>(join(dir, 'plugin.json'))?.version ?? null;

export interface Step {
  agent: Agent;
  changes: Change[];
  error?: string;
}

export function plan(ids: string[], kind: 'install' | 'remove'): Step[] {
  const known = installed().agents;
  const wanted = AGENTS.filter((a) =>
    ids.length ? ids.includes(a.id) : kind === 'install' ? a.found() : known.includes(a.id),
  );
  return wanted.map((agent) => {
    try {
      return { agent, changes: kind === 'install' ? agent.install(root) : agent.remove() };
    } catch (error) {
      return {
        agent,
        changes: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

export function copyProgram() {
  if (same(root, appDir())) return;
  mkdirSync(appDir(), { recursive: true });
  for (const part of PARTS) {
    const from = join(root, part);
    const to = join(appDir(), part);
    cpSync(from, to, { recursive: true, force: true });
    if (part === 'dist' || part === 'skills') {
      for (const name of readdirSync(to)) {
        if (!existsSync(join(from, name))) rmSync(join(to, name), { recursive: true });
      }
    }
  }
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

export function connect(steps: Step[]): string {
  const backup = join(stateDir(), 'configs', stamp());
  for (const { agent, changes, error } of steps) {
    if (error) continue;
    const created = apply(changes, backup);
    const now = installed();
    saveInstalled({
      agents: [...new Set([...now.agents, agent.id])],
      created: [...new Set([...now.created, ...created])],
    });
  }
  return backup;
}

export function disconnect(steps: Step[]): string {
  const backup = join(stateDir(), 'configs', stamp());
  for (const { agent, changes, error } of steps) {
    if (error) continue;
    apply(changes, backup);
    const now = installed();
    saveInstalled({ ...now, agents: now.agents.filter((id) => id !== agent.id) });
  }
  const now = installed();
  if (!now.agents.length) {
    dropEmpty(now.created);
    saveInstalled({ agents: [], created: [] });
  }
  return backup;
}
