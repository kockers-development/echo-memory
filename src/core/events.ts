import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { home, writeAtomic } from './files.ts';
import { fileHint } from './hints.ts';
import { refreshIndex, writeCompact, writeDraft } from './notes.ts';
import { inside, locate, register } from './registry.ts';
import { scrub } from './scrub.ts';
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
} from './state.ts';
import { catchUp } from './transcript.ts';
import { recordsWord } from './words.ts';

export interface HookInput {
  agent: string;
  session: string;
  cwd: string;
  prompt?: string;
  transcript?: string;
  file?: string;
  summary?: string;
  subagent?: boolean;
}

export interface HookOutput {
  context?: string;
  status?: string;
}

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
  const state = open(input);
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
    settle(state);
    state.saved = null;
  }
  return due(state);
}

function read(input: HookInput): HookOutput {
  if (!input.file) return {};
  const state = open(input);
  const known = state.hinted.length;
  const context = fileHint(locate(state.cwd), state, input.file);
  if (state.hinted.length !== known) saveState(state);
  return context ? { context } : {};
}

function edit(input: HookInput): HookOutput {
  const state = open(input);
  const path = input.file ? resolve(input.cwd, input.file) : null;
  if (path && inside(home(), path)) {
    if (path.toLowerCase().endsWith('.md') && existsSync(path)) {
      const text = readFileSync(path, 'utf8');
      const clean = scrub(text);
      if (clean !== text) writeAtomic(path, clean);
    }
    return {};
  }
  if (path) touch(state, path);
  else state.edited = true;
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
  const saved = state.saved;
  settle(state);
  state.saved = null;
  saveState(state);
  if (!saved) return {};
  return { status: `Память: сохранено${saved.length ? `, +${recordsWord(saved.length)}` : ''}` };
}

function end(input: HookInput): HookOutput {
  const state = open(input);
  catchUp(state, input.transcript);
  saveState(state);
  if (!state.edited && state.prompts < FIRST_ASK) return {};
  const place = locate(state.cwd);
  if (writeDraft(state, place.dir)) {
    register(place);
    saveState(state);
  }
  return {};
}

function compact(input: HookInput): HookOutput {
  if (!input.summary?.trim()) return {};
  const state = open(input);
  catchUp(state, input.transcript);
  const place = locate(state.cwd);
  writeCompact(state, place.dir, input.summary);
  register(place);
  refreshIndex(place.dir);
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
