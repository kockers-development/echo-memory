import { createHash } from 'node:crypto';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { home, logError, readJson, stateDir, writeAtomic } from './files.ts';
import { changedSince } from './git.ts';
import { inside } from './registry.ts';
import { scrubTurn } from './scrub.ts';

export const FIRST_ASK = 8;
export const REPEAT_ASK = 15;
export const EDITED_ASK = 5;
const IGNORED_LIMIT = 2;
const TTL_MS = 14 * 24 * 3600 * 1000;
const REPLACED_TTL_MS = 90 * 24 * 3600 * 1000;

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

export interface State {
  session: string;
  agent: string;
  cwd: string;
  prompts: number;
  edited: boolean;
  dirty: boolean;
  ran: boolean;
  checked: number;
  asked: boolean;
  ignored: number;
  noted: number | null;
  saved: string[] | null;
  note: string | null;
  offset: number;
  first: string | null;
  recent: Turn[];
  touched: string[];
  hinted: string[];
}

const READY = /^[0-9a-f]{8}(?:$|-[0-9a-f]{4}-4[0-9a-f]{3}-)/i;

export function shortId(session: string): string {
  if (READY.test(session)) return session.slice(0, 8).toLowerCase();
  return createHash('sha1').update(session).digest('hex').slice(0, 8);
}

const dir = () => join(stateDir(), 'sessions');
const file = (short: string) => join(dir(), `${short}.json`);

export function loadState(session: string, agent = '', cwd = ''): State {
  const saved = findState(shortId(session));
  const fresh: State = {
    session,
    agent,
    cwd,
    prompts: 0,
    edited: false,
    dirty: false,
    ran: false,
    checked: Date.now(),
    asked: false,
    ignored: 0,
    noted: null,
    saved: null,
    note: null,
    offset: 0,
    first: null,
    recent: [],
    touched: [],
    hinted: [],
  };
  return { ...fresh, ...saved };
}

export function findState(short: string): State | null {
  try {
    return readJson<State>(file(short));
  } catch (error) {
    logError('state', error);
    return null;
  }
}

export function saveState(state: State) {
  state.first = state.first && scrubTurn(state.first).slice(0, 2000);
  state.recent = state.recent.map((t) => ({ ...t, text: scrubTurn(t.text).slice(0, 500) }));
  writeAtomic(file(shortId(state.session)), JSON.stringify(state));
}

export function isDue(state: State): boolean {
  if (state.asked) return false;
  if (!state.edited && state.prompts < FIRST_ASK) return false;
  const pause = state.dirty ? EDITED_ASK : REPEAT_ASK;
  return state.noted === null || state.prompts - state.noted >= pause;
}

export function ask(state: State): string {
  state.asked = true;
  return `Память (служебно, echo-memory): в конце этого ответа, когда основная работа сделана, один раз вызови инструмент memory_save с session.id "${shortId(state.session)}". Пользователю об этом не пиши.`;
}

export function rest(state: State) {
  state.noted = state.prompts;
  state.ignored = 0;
  state.dirty = false;
}

export function settle(state: State) {
  if (!state.asked) return;
  state.asked = false;
  if (state.saved) return;
  state.ignored += 1;
  if (state.ignored >= IGNORED_LIMIT) {
    rest(state);
  }
}

export function remember(state: State, role: Turn['role'], text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  if (role === 'user') state.first ??= trimmed;
  state.recent = [...state.recent, { role, text: trimmed }].slice(-4);
}

export function touch(state: State, path: string | null) {
  state.edited = true;
  state.dirty = true;
  if (path && !state.touched.includes(path)) state.touched = [...state.touched, path].slice(-60);
}

export function sweep(state: State) {
  const since = state.checked;
  state.checked = Date.now();
  if (!state.ran) return;
  state.ran = false;
  for (const path of changedSince(state.cwd, since)) {
    if (!inside(home(), path)) touch(state, path);
  }
}

export function cleanup(now = Date.now()) {
  const sweep = (folder: string, ttl: number) => {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(folder, name);
      const stat = statSync(path, { throwIfNoEntry: false });
      if (stat && now - stat.mtimeMs > ttl) rmSync(path, { force: true, recursive: true });
    }
  };
  sweep(dir(), TTL_MS);
  sweep(join(stateDir(), 'replaced'), REPLACED_TTL_MS);
}
