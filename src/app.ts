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
  willCreate,
} from './agents/plan.ts';
import { logError, readJson, stateDir } from './core/files.ts';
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
        error: reason(error),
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

function dropOldCopies() {
  const dir = join(stateDir(), 'configs');
  if (!existsSync(dir)) return;
  const copies = readdirSync(dir).filter((name) => /^\d{4}(?:-\d\d){5}$/.test(name));
  for (const name of copies.sort().slice(0, -3)) {
    try {
      rmSync(join(dir, name), { recursive: true });
    } catch (error) {
      logError('configs', error);
    }
  }
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

function each(steps: Step[], run: (step: Step) => void) {
  for (const step of steps) {
    if (step.error) continue;
    try {
      run(step);
    } catch (error) {
      step.error = reason(error);
    }
  }
}

export function connect(steps: Step[]): string {
  const backup = join(stateDir(), 'configs', stamp());
  each(steps, ({ agent }) => {
    const changes = agent.install(root);
    const now = installed();
    saveInstalled({
      agents: [...new Set([...now.agents, agent.id])],
      created: [...new Set([...now.created, ...willCreate(changes)])],
    });
    apply(changes, backup);
  });
  dropOldCopies();
  return backup;
}

export function disconnect(steps: Step[]): string {
  const backup = join(stateDir(), 'configs', stamp());
  each(steps, ({ agent }) => {
    apply(agent.remove(), backup);
    const now = installed();
    saveInstalled({ ...now, agents: now.agents.filter((id) => id !== agent.id) });
  });
  const now = installed();
  if (!now.agents.length) {
    dropEmpty(now.created);
    saveInstalled({ agents: [], created: [] });
  }
  dropOldCopies();
  return backup;
}
