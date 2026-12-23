import { resolve } from 'node:path';
import { home } from './files.ts';
import { hint } from './hints.ts';
import { refreshIndex, writeCompact, writeDraft } from './notes.ts';
import { inside, locate, memoryDir, register } from './registry.ts';
import { scrubFile } from './scrub.ts';
import { buildStart } from './start.ts';
import {
  ask,
  cleanup,
  FIRST_ASK,
  isDue,
  loadState,
  remember,
  type State,
  saveState,
  settle,
  shortId,
  touch,
  trackEdits,
} from './state.ts';
import { catchUp } from './transcript.ts';

export interface HookInput {
  agent: string;
  session: string;
  cwd: string;
  prompt?: string;
  transcript?: string;
  file?: string;
  command?: string;
  summary?: string;
  subagent?: boolean;
}

export interface HookOutput {
  context?: string;
  status?: string;
}

const AUTOMATIC =
  /^\s*<(?:task-notification|agent-message|ci-monitor-event|side-sessions-event)[\s>]/;

function open(input: HookInput): State {
  const state = loadState(input.session, input.agent, input.cwd);
  if (!state.cwd) state.cwd = input.cwd;
  if (!state.agent) state.agent = input.agent;
  return state;
}

function start(input: HookInput): HookOutput {
  const state = open(input);
  state.cwd = input.cwd;
  state.agent = input.agent;
  state.hinted = [];
  state.checked = Date.now();
  saveState(state);
  cleanup();
  const { text, status } = buildStart(locate(input.cwd), shortId(input.session));
  return { context: text, status };
}

function due(state: State): HookOutput {
  const context = isDue(state) ? ask(state) : undefined;
  saveState(state);
  return context ? { context } : {};
}

function prompt(input: HookInput): HookOutput {
  if (AUTOMATIC.test(input.prompt ?? '')) return {};
  const state = open(input);
  trackEdits(state);
  settle(state);
  state.saved = null;
  state.prompts += 1;
  remember(state, 'user', input.prompt ?? '');
  return due(state);
}

function invocation(input: HookInput): HookOutput {
  const state = open(input);
  const before = state.prompts;
  catchUp(state, input.transcript);
  if (state.prompts > before) {
    trackEdits(state);
    settle(state);
    state.saved = null;
  }
  return due(state);
}

function read(input: HookInput): HookOutput {
  if (!input.file && !input.command) return {};
  const state = open(input);
  const place = locate(state.cwd);
  const known = state.hinted.length;
  const context = hint(place, state, input.command || resolve(place.path, input.file ?? ''));
  if (input.command) state.ran = true;
  if (input.command || state.hinted.length !== known) saveState(state);
  return context ? { context } : {};
}

function edit(input: HookInput): HookOutput {
  const state = open(input);
  const path = input.file ? resolve(input.cwd, input.file) : null;
  if (path && inside(home(), path)) {
    if (path.toLowerCase().endsWith('.md')) scrubFile(path);
    return {};
  }
  touch(state, path);
  if (input.subagent) {
    saveState(state);
    return {};
  }
  return due(state);
}

function stop(input: HookInput): HookOutput {
  if (input.subagent) return {};
  const state = open(input);
  catchUp(state, input.transcript);
  trackEdits(state);
  const saved = state.saved;
  settle(state);
  state.saved = null;
  saveState(state);
  return saved?.length ? { status: `Память: ${saved.join(', ')}` } : {};
}

function end(input: HookInput): HookOutput {
  const state = open(input);
  catchUp(state, input.transcript);
  trackEdits(state);
  saveState(state);
  if (!state.edited && state.prompts < FIRST_ASK) return {};
  const dir = memoryDir(register(locate(state.cwd)).id);
  if (writeDraft(state, dir)) saveState(state);
  return {};
}

function compact(input: HookInput): HookOutput {
  if (!input.summary?.trim()) return {};
  const state = open(input);
  catchUp(state, input.transcript);
  const dir = memoryDir(register(locate(state.cwd)).id);
  writeCompact(state, dir, input.summary);
  refreshIndex(dir);
  saveState(state);
  return {};
}

const handlers = { start, prompt, invocation, read, edit, stop, end, compact };
export type HookEvent = keyof typeof handlers;

export function handle(event: string, input: HookInput): HookOutput {
  const handler = handlers[event as HookEvent];
  if (!handler) throw new Error(`неизвестное событие: ${event}`);
  if (!input.session) throw new Error(`${event}: нет идентификатора сессии`);
  return handler(input);
}
