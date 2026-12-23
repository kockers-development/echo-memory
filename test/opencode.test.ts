import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { shortId } from '../src/core/state.ts';
import plugin from '../src/opencode.ts';
import { folder, memoryOf, put, record, sandbox } from './helpers.ts';

sandbox();

type Run = (event: Record<string, unknown>) => Promise<void>;

async function open(cwd: string, parents: Record<string, string> = {}) {
  const hooks: Record<string, Run> = {};
  const start: string[] = [];
  const said: string[] = [];
  const hook = async (name: string, run: Run) => {
    hooks[name] = run;
  };
  const events = [{ type: 'x', data: { sessionID: 'ses_main', text: 'Суть сжатия' } }];
  const context = {
    location: { directory: cwd },
    session: {
      hook,
      get: async ({ sessionID }: { sessionID: string }) => ({ parentID: parents[sessionID] }),
      synthetic: async ({ text }: { text: string }) => said.push(text),
      instructions: { entry: { put: async ({ value }: { value: string }) => start.push(value) } },
    },
    tool: { hook },
    event: {
      async *subscribe() {
        await new Promise((resolve) => setTimeout(resolve, 50));
        yield* events;
      },
    },
  };
  const stop = await plugin.setup(context as unknown as Parameters<typeof plugin.setup>[0]);
  const prompt = (sessionID: string, text: string) =>
    hooks.prompt?.({ sessionID, prompt: { text } });
  const tool = (sessionID: string, name: string, filePath: string) =>
    hooks['execute.after']?.({ sessionID, tool: name, status: 'completed', input: { filePath } });
  const run = (sessionID: string, command: string) =>
    hooks['execute.after']?.({ sessionID, tool: 'bash', status: 'completed', input: { command } });
  return { start, said, prompt, tool, run, stop };
}

it('OpenCode: память приходит один раз, правка вызывает просьбу об итоге', async () => {
  const app = folder('app');
  record(app, 'a', { description: 'Главное', files: '[a.ts]' });
  put(join(app, 'a.ts'), 'x');
  const { start, said, prompt, tool, run, stop } = await open(app);
  await prompt('ses_main', 'Почини');
  await prompt('ses_main', 'И ещё');
  expect(start).toHaveLength(1);
  expect(start[0]).toContain('- a: Главное');
  expect(said).toHaveLength(0);
  await run('ses_main', 'cat a.ts');
  expect(said.shift()).toContain('- a: Главное');
  await tool('ses_main', 'edit', join(app, 'a.ts'));
  expect(said[0]).toContain(`session.id "${shortId('ses_main')}"`);
  await new Promise((resolve) => setTimeout(resolve, 80));
  stop();
  const [name] = readdirSync(join(memoryOf(app), 'sessions'));
  const text = readFileSync(join(memoryOf(app), 'sessions', name ?? ''), 'utf8');
  expect(text).toContain('Суть сжатия');
  expect(text).toContain('agent: opencode');
});

it('OpenCode: субагенту память не шлётся и итог с него не просят', async () => {
  const app = folder('app');
  const { start, said, prompt, tool } = await open(app, { ses_child: 'ses_main' });
  await prompt('ses_child', 'Помоги');
  await tool('ses_child', 'edit', join(app, 'a.ts'));
  expect([...start, ...said]).toHaveLength(0);
});
