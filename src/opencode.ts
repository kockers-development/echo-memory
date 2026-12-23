import { startBackup } from './core/backup.ts';
import { handle } from './core/events.ts';
import { logError } from './core/files.ts';
import { toolPath } from './core/transcript.ts';

interface Hooks {
  prompt: { sessionID: string; prompt: { text: string } };
  'execute.after': { tool: string; sessionID: string; input: unknown; status: string };
}

interface Compaction {
  type: string;
  data: { sessionID: string; text: string };
}

interface Context {
  location: { directory: string };
  session: {
    hook(name: 'prompt', run: (event: Hooks['prompt']) => Promise<void>): Promise<unknown>;
    get(input: { sessionID: string }): Promise<{ parentID?: string | null }>;
    synthetic(input: { sessionID: string; text: string; resume: boolean }): Promise<unknown>;
    instructions: {
      entry: { put(input: { sessionID: string; key: string; value: string }): Promise<unknown> };
    };
  };
  tool: {
    hook(
      name: 'execute.after',
      run: (event: Hooks['execute.after']) => Promise<void>,
    ): Promise<unknown>;
  };
  event: { subscribe(options: { types: string[] }): AsyncIterable<Compaction> };
}

const TOOLS: Record<string, string> = {
  read: 'read',
  edit: 'edit',
  write: 'edit',
  patch: 'edit',
  apply_patch: 'edit',
};

async function safely(where: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    logError(`opencode ${where}`, error);
  }
}

export default {
  id: 'echo-memory',
  async setup(ctx: Context) {
    const cwd = ctx.location.directory;
    const own = new Map<string, boolean>();
    const fire = (event: string, session: string, extra = {}) =>
      handle(event, { agent: 'opencode', session, cwd, ...extra });
    const tell = async (sessionID: string, text: string | undefined) => {
      if (text) await ctx.session.synthetic({ sessionID, text, resume: false });
    };

    async function begin(sessionID: string): Promise<boolean> {
      const known = own.get(sessionID);
      if (known !== undefined) return known;
      const { parentID } = await ctx.session.get({ sessionID });
      own.set(sessionID, !parentID);
      if (parentID) return false;
      const { context } = fire('start', sessionID);
      await ctx.session.instructions.entry.put({
        sessionID,
        key: 'echo-memory',
        value: context ?? '',
      });
      startBackup();
      return true;
    }

    await ctx.session.hook('prompt', (event) =>
      safely('prompt', async () => {
        if (!(await begin(event.sessionID))) return;
        await tell(
          event.sessionID,
          fire('prompt', event.sessionID, { prompt: event.prompt.text }).context,
        );
      }),
    );

    await ctx.tool.hook('execute.after', (event) =>
      safely('tool', async () => {
        const input = event.input as Record<string, unknown> | null;
        const command = typeof input?.command === 'string' ? input.command : '';
        const name = TOOLS[event.tool] ?? (command ? 'read' : null);
        if (!name || event.status !== 'completed' || !own.has(event.sessionID)) return;
        const file = toolPath(input) || String(input?.filePath ?? '');
        const subagent = !own.get(event.sessionID);
        await tell(
          event.sessionID,
          fire(name, event.sessionID, { file, command, subagent }).context,
        );
      }),
    );

    void safely('compaction', async () => {
      for await (const event of ctx.event.subscribe({ types: ['session.compaction.ended'] })) {
        const { sessionID, text } = event.data;
        if (own.get(sessionID)) fire('compact', sessionID, { summary: text });
      }
    });

    return () => {
      for (const [sessionID, main] of own) {
        if (main) void safely('end', async () => void fire('end', sessionID));
      }
    };
  },
};
