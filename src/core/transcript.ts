import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { remember, type State, touch } from './state.ts';

const READ_LIMIT = 16 * 1024 * 1024;
const EDIT = /^(Edit|Write|MultiEdit|NotebookEdit|write_file|edit_file|apply_patch)$/;
const SHELL = /^(run_command|exec|exec_command|shell|shell_command)$/;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function readSince(path: string, offset: number): { entries: Json[]; offset: number } {
  const size = statSync(path, { throwIfNoEntry: false })?.size;
  if (size === undefined) return { entries: [], offset };
  const start = Math.max(size < offset ? 0 : offset, size - READ_LIMIT);
  if (size === start) return { entries: [], offset: start };
  const buffer = Buffer.alloc(size - start);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, buffer, 0, buffer.length, start);
  } finally {
    closeSync(fd);
  }
  const end = buffer.lastIndexOf(0x0a);
  if (end < 0) return { entries: [], offset: start };
  const entries: Json[] = [];
  for (const line of buffer.subarray(0, end).toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(obj(JSON.parse(line)));
    } catch {}
  }
  return { entries, offset: start + end + 1 };
}

function claude(e: Json, state: State) {
  if (e.isSidechain || e.type !== 'assistant') return;
  for (const part of list(obj(e.message).content)) {
    if (part.type === 'text') remember(state, 'assistant', str(part.text));
    if (part.type === 'tool_use' && EDIT.test(str(part.name))) {
      const input = obj(part.input);
      const path = str(input.file_path) || str(input.notebook_path);
      if (path) touch(state, path);
    }
  }
}

function unwrap(value: unknown): string {
  const text = str(value);
  if (!text.startsWith('"')) return text;
  try {
    return str(JSON.parse(text));
  } catch {
    return text;
  }
}

export function toolPath(args: unknown): string {
  const a = obj(args);
  return unwrap(a.Path ?? a.TargetFile ?? a.FilePath ?? a.file_path ?? a.path);
}

function antigravity(e: Json, state: State) {
  if (e.type === 'USER_INPUT') {
    state.prompts += 1;
    const raw = str(e.content);
    remember(state, 'user', /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(raw)?.[1] ?? raw);
  } else if (e.type === 'PLANNER_RESPONSE') {
    remember(state, 'assistant', str(e.content));
    let calls: unknown = e.tool_calls;
    if (typeof calls === 'string') {
      try {
        calls = JSON.parse(calls);
      } catch {
        calls = [];
      }
    }
    for (const call of list(calls)) {
      if (SHELL.test(str(call.name))) state.ran = true;
      if (!EDIT.test(str(call.name))) continue;
      const path = toolPath(call.args);
      if (path) touch(state, path);
    }
  }
}

export const patchPaths = (patch: string): string[] =>
  [...patch.matchAll(/\*\*\* (?:Add|Update|Delete) File: ([^\n\\]+(?:\\(?!n)[^\n\\]+)*)/g)].flatMap(
    (m) => m[1]?.trim() || [],
  );

function codex(e: Json, state: State) {
  const payload = obj(e.payload);
  if (e.type !== 'response_item') return;
  if (payload.type === 'message' && payload.role === 'assistant') {
    remember(
      state,
      'assistant',
      list(payload.content)
        .map((c) => str(c.text))
        .join('\n'),
    );
  }
  if (/_call$/.test(str(payload.type)) && SHELL.test(str(payload.name))) state.ran = true;
  if (/_call$/.test(str(payload.type)) && EDIT.test(str(payload.name))) {
    const patch = str(payload.input) || str(payload.arguments);
    for (const path of patchPaths(patch)) touch(state, path);
  }
}

const readers: Record<string, (e: Json, state: State) => void> = { claude, antigravity, codex };

export function catchUp(state: State, transcript: string | undefined) {
  const read = readers[state.agent];
  if (!transcript || !read) return;
  const { entries, offset } = readSince(transcript, state.offset);
  state.offset = offset;
  for (const e of entries) read(e, state);
}
