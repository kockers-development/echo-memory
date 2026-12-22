import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, expect, it } from 'vitest';
import { loadProjects } from '../src/core/registry.ts';
import { shortId } from '../src/core/state.ts';
import { box, folder, mem, memoryOf, put, record, sandbox } from './helpers.ts';

sandbox();

const dist = (name: string) => join(import.meta.dirname, '..', 'dist', name);
let client: Client | null = null;

async function connect(cwd: string) {
  client = new Client({ name: 'test-agent', version: '1' });
  const env = { ...process.env, ECHO_MEMORY_HOME: mem } as Record<string, string>;
  delete env.CLAUDE_PROJECT_DIR;
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [dist('server.mjs')], cwd, env }),
  );
  return client;
}

afterEach(async () => {
  await client?.close();
  client = null;
});

async function call(name: string, args: Record<string, unknown>) {
  const res = await client?.callTool({ name, arguments: args });
  const content = res?.content as { text: string }[];
  return { text: content[0]?.text ?? '', error: Boolean(res?.isError) };
}

function hook(agent: string, event: string, input: object) {
  const res = spawnSync(process.execPath, [dist('hook.mjs'), agent, event], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ECHO_MEMORY_HOME: mem },
  });
  return { code: res.status, out: res.stdout ? JSON.parse(res.stdout) : null };
}

it('виден ровно четырьмя инструментами, служебный скрыт, но отвечает', async () => {
  const app = folder('app');
  const c = await connect(app);
  const { tools } = await c.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    'memory_read',
    'memory_save',
    'memory_search',
    'memory_start',
  ]);
  const { text } = await call('hook', {
    agent: 'claude',
    event: 'edit',
    name: 'PostToolUse',
    session: '44444444-d',
    cwd: app,
    file: join(app, 'a.ts'),
  });
  expect(JSON.parse(text).hookSpecificOutput).toMatchObject({ hookEventName: 'PostToolUse' });
  expect((await call('hook', { event: 'нет' })).text).toBe('{}');
});

it('записал один агент — нашёл другой', async () => {
  const app = folder('app');
  await connect(app);
  const saved = await call('memory_save', {
    session: { id: '55555555', title: 'Чинили кеш', done: 'Готово', next: 'Релиз' },
    records: [{ name: 'cache', title: 'Кеш живёт неделю', body: 'Потому что', kind: 'decision' }],
  });
  expect(saved).toMatchObject({ error: false });
  await client?.close();
  await connect(app);
  const { text } = await call('memory_search', { query: 'сколько живёт кеш' });
  expect(text).toContain('app:cache — Кеш живёт неделю (decision');
  expect(
    (await call('memory_read', { ids: ['app:cache', 'cache'] })).text.match(/Потому что/g),
  ).toHaveLength(2);
  expect((await call('memory_start', {})).text).toContain('- cache: Кеш живёт неделю');
});

it('чтение не выходит за папку памяти', async () => {
  const app = folder('app');
  record(app, 'a');
  put(join(box, 'secret.md'), 'тайна');
  await connect(app);
  await call('memory_start', {});
  const { text } = await call('memory_read', { ids: ['app:../../../secret', '../../../secret'] });
  expect(text).not.toContain('тайна');
});

it('ошибка аргументов приходит текстом, сервер живёт дальше', async () => {
  await connect(folder('app'));
  expect(await call('memory_save', {})).toMatchObject({ error: true });
  expect((await call('memory_search', { query: 'x', scope: 'нет' })).text).toContain('нет');
});

it('хук: старт отдаёт память, битый вход не роняет агента', () => {
  const app = folder('app');
  record(app, 'a', { description: 'Главное' });
  const ok = hook('claude', 'SessionStart', { session_id: '66666666-e', cwd: app });
  expect(ok.out.hookSpecificOutput.additionalContext).toContain('- a: Главное');
  expect(hook('claude', 'SessionStart', {})).toEqual({ code: 0, out: null });
  expect(hook('antigravity', 'Stop', {})).toEqual({ code: 0, out: { decision: 'stop' } });
  expect(readFileSync(join(mem, '.state', 'errors.log'), 'utf8')).toContain('claude SessionStart');
});

it('Antigravity получает тот же текст в своём формате', () => {
  const app = folder('app');
  record(app, 'a', { description: 'Главное' });
  const { out } = hook('antigravity', 'SessionStart', {
    conversationId: '77',
    workspacePaths: [app],
  });
  const step = out.injectSteps[0].systemMessage;
  expect(step.systemMessage).toContain('- a: Главное');
  expect(step.metadata.user_markdown).toContain('1 запись');
});

it('Codex: старт, правка через патч и просьба об итоге', () => {
  const app = folder('app');
  record(app, 'a', { description: 'Главное' });
  const base = { session_id: '01a29dc8-cf0b', cwd: app, transcript_path: null };
  const start = hook('codex', 'SessionStart', { ...base, source: 'startup' });
  expect(start.out.hookSpecificOutput.additionalContext).toContain('- a: Главное');
  const patch = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n+1\n*** End Patch';
  const edit = hook('codex', 'PostToolUse', { ...base, tool_input: { command: patch } });
  expect(edit.out.hookSpecificOutput.additionalContext).toContain(
    `session.id "${shortId(base.session_id)}"`,
  );
  hook('codex', 'SessionEnd', { ...base, reason: 'other' });
  const [note] = readdirSync(join(memoryOf(app), 'sessions'));
  const text = readFileSync(join(memoryOf(app), 'sessions', note ?? ''), 'utf8');
  expect(text).toContain('agent: codex');
  expect(text).toContain('a.ts');
});

it('сервер узнаёт сессию по служебным полям вызова', async () => {
  const app = folder('app');
  record(app, 'a', { description: 'Главное' });
  hook('antigravity', 'SessionStart', { conversationId: 'conv-1', workspacePaths: [app] });
  await connect(folder('elsewhere'));
  const res = await client?.callTool({
    name: 'memory_start',
    arguments: {},
    _meta: { 'antigravity.google/conversation_id': 'conv-1' },
  });
  expect(JSON.stringify(res?.content)).toContain('Память проекта app');
});

it('сводка при сжатии приходит через хук', () => {
  const app = folder('app');
  hook('claude', 'PostCompact', { session_id: '88888888-f', cwd: app, compact_summary: 'Суть' });
  expect(readdirSync(join(memoryOf(app), 'sessions'))).toHaveLength(1);
});

it('записи строкой JSON и выдуманный id сессии', async () => {
  const [one, two] = [folder('one'), folder('two')];
  const session = { id: 'session-1', title: 'Итог', done: 'Первый', next: '—' };
  const records = JSON.stringify([{ name: 'a', title: 'А', body: 'б', kind: 'gotcha' }]);
  await connect(one);
  expect((await call('memory_save', { session, records })).text).toContain('Новая запись: one:a');
  await call('memory_save', { session: { ...session, done: 'Первый и дальше' } });
  await client?.close();
  await connect(two);
  await call('memory_save', { session: { ...session, done: 'Второй' } });
  expect((await call('memory_save', { records: 'не массив' })).text).toContain('массив');
  for (const [path, done] of [
    [one, 'Первый и дальше'],
    [two, 'Второй'],
  ] as const) {
    const dir = join(memoryOf(path), 'sessions');
    const names = readdirSync(dir);
    expect(names).toHaveLength(1);
    expect(readFileSync(join(dir, names[0] ?? ''), 'utf8')).toContain(done);
  }
});

it('хук отвечает, даже если агент не закрыл ввод', async () => {
  const app = folder('app');
  record(app, 'a', { description: 'Главное' });
  const child = spawn(process.execPath, [dist('hook.mjs'), 'claude', 'SessionStart'], {
    env: { ...process.env, ECHO_MEMORY_HOME: mem },
  });
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  child.stdin.write(JSON.stringify({ session_id: '99999999', cwd: app }));
  expect(await new Promise((resolve) => child.on('exit', resolve))).toBe(0);
  expect(out).toContain('Главное');
});

it('одновременные старты заводят один проект', async () => {
  const app = folder('app');
  record(app, 'a');
  const starts = [1, 2, 3, 4, 5, 6].map((n) => {
    const child = spawn(process.execPath, [dist('hook.mjs'), 'claude', 'SessionStart'], {
      env: { ...process.env, ECHO_MEMORY_HOME: mem },
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.stdin.end(JSON.stringify({ session_id: `9999999${n}`, cwd: app }));
    return new Promise((resolve) => child.on('exit', resolve));
  });
  await Promise.all(starts);
  expect(loadProjects()).toHaveLength(1);
});
