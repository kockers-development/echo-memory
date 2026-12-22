import { closeSync, openSync, readSync } from 'node:fs';
import { render } from './agents/render.ts';
import { startBackup } from './core/backup.ts';
import { type HookInput, handle } from './core/events.ts';
import { logError } from './core/files.ts';
import { patchPaths, toolPath } from './core/transcript.ts';

const EVENTS: Record<string, string> = {
  SessionStart: 'start',
  UserPromptSubmit: 'prompt',
  PreInvocation: 'invocation',
  PostToolUse: 'edit',
  Stop: 'stop',
  SessionEnd: 'end',
  PostCompact: 'compact',
};

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function stdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    const timer = setTimeout(() => {
      process.stdin.destroy();
      resolve(data);
    }, 2000);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      resolve(data);
    });
    process.stdin.on('error', reject);
  });
}

function startedBySystem(transcript: string): boolean {
  if (!transcript) return false;
  let fd: number;
  try {
    fd = openSync(transcript, 'r');
  } catch {
    return false;
  }
  try {
    const buffer = Buffer.alloc(2048);
    const head = buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, 0));
    return /"source":"SYSTEM"/.test(head.split('\n')[0] ?? '');
  } finally {
    closeSync(fd);
  }
}

function read(agent: string, raw: Json): HookInput {
  if (agent === 'antigravity') {
    const spaces = raw.workspacePaths;
    const transcript = str(raw.transcriptPath);
    const call = raw.toolCall as Json | undefined;
    return {
      agent,
      session: str(raw.conversationId),
      cwd: str(raw.cwd) || (Array.isArray(spaces) ? str(spaces[0]) : '') || process.cwd(),
      transcript,
      file: toolPath(call?.args),
      subagent: Boolean(raw.isSubagent || raw.parentConversationId) || startedBySystem(transcript),
    };
  }
  const tool = raw.tool_input as Json | undefined;
  return {
    agent,
    session: str(raw.session_id),
    cwd: str(raw.cwd) || process.cwd(),
    prompt: str(raw.prompt),
    transcript: str(raw.transcript_path),
    file: toolPath(tool) || patchPaths(str(tool?.command))[0],
    summary: str(raw.compact_summary),
    subagent: Boolean(raw.agent_id),
  };
}

const [agent = '', name = ''] = process.argv.slice(2);
let output: object | null = null;
try {
  const input = read(agent, JSON.parse(await stdin()) as Json);
  const event = EVENTS[name];
  if (!event) throw new Error(`неизвестный хук ${name}`);
  const skip = input.subagent && agent === 'antigravity';
  output = render(agent, name, skip ? {} : handle(event, input));
  if (event === 'start') startBackup();
} catch (error) {
  logError(`${agent} ${name}`, error);
  output = render(agent, name, {});
}
if (output) process.stdout.write(JSON.stringify(output));
