import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { editToml } from '../src/agents/codex.ts';
import { connect, plan } from '../src/app.ts';
import { box, folder, mem, put, sandbox } from './helpers.ts';

sandbox();

const KEYS = ['USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME'];
const env = { ...process.env };
let user = '';

beforeEach(() => {
  user = folder('user');
  for (const key of KEYS) delete process.env[key];
  process.env.USERPROFILE = user;
  if (homedir() !== user) throw new Error('тест вышел бы в настоящий профиль');
});
afterEach(() => {
  for (const key of KEYS) {
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
});

const at = (...parts: string[]) => join(user, ...parts);
const text = (...parts: string[]) => readFileSync(at(...parts), 'utf8');
const json = (...parts: string[]) => JSON.parse(text(...parts));

function cli(...args: string[]) {
  const res = spawnSync(process.execPath, ['dist/cli.mjs', ...args], {
    encoding: 'utf8',
    env: process.env,
    cwd: join(import.meta.dirname, '..'),
  });
  return { code: res.status, out: res.stdout, err: res.stderr };
}

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const path = join(dir, name);
    out[name] = statSync(path).isDirectory() ? '<папка>' : readFileSync(path, 'utf8');
  }
  return out;
}

const SETTINGS = {
  permissions: { allow: ['Read'] },
  hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: 'node other.mjs' }] }],
    PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'lint' }] }],
  },
};
const TOML = 'model = "x" # любимая\n\n[mcp_servers.other]\ncommand = "a"\n';

function profile() {
  put(at('.claude', 'settings.json'), `${JSON.stringify(SETTINGS, null, 2)}\n`);
  put(at('.claude.json'), JSON.stringify({ numStartups: 5, mcpServers: { a: {} } }, null, 2));
  put(at('.gemini', 'config', 'config.json'), '{}');
  put(at('.config', 'opencode', 'opencode.json'), '{\r\n\t"theme": "x"\r\n}\r\n');
  put(at('.codex', 'config.toml'), TOML);
}

it('ставится во все четыре агента и убирается без следа', () => {
  profile();
  const before = snapshot(user);
  const first = cli('install', '--yes');
  expect(first).toMatchObject({ code: 0, err: '' });

  const settings = json('.claude', 'settings.json');
  expect(settings.permissions).toEqual(SETTINGS.permissions);
  expect(settings.hooks.SessionStart).toHaveLength(2);
  expect(settings.hooks.SessionStart[0]).toEqual(SETTINGS.hooks.SessionStart[0]);
  const perTool = [...settings.hooks.PreToolUse, settings.hooks.PostToolUse[1]];
  for (const group of [...perTool, ...settings.hooks.UserPromptSubmit, ...settings.hooks.Stop]) {
    expect(group.hooks[0]).toMatchObject({ type: 'mcp_tool', server: 'echo-memory' });
  }
  expect(json('.claude.json')).toMatchObject({ numStartups: 5, mcpServers: { a: {} } });
  expect(json('.claude.json').mcpServers['echo-memory'].args[0]).toMatch(/\.app\/dist\/server/);
  expect(existsSync(at('.claude', 'commands', 'echo-memory', 'tidy.md'))).toBe(true);
  const plugin = ['.gemini', 'config', 'plugins', 'echo-memory'];
  expect(json(...plugin, 'hooks.json')['echo-memory'].Stop[0].command).toMatch(
    /^node "[^"]+\/\.app\/dist\/hook\.mjs" antigravity Stop$/,
  );
  expect(json(...plugin, 'mcp_config.json').mcpServers['echo-memory'].args[0]).toMatch(
    /\/\.app\/dist\/server\.mjs$/,
  );
  expect(text('.config', 'opencode', 'opencode.json')).toContain('\r\n\t"mcp"');
  expect(text('.codex', 'config.toml').startsWith(TOML)).toBe(true);
  expect(json('.codex', 'hooks.json').hooks.SessionStart).toHaveLength(1);

  const connected = snapshot(user);
  expect(cli('install', '--yes').out.match(/менять нечего/g)).toHaveLength(4);
  expect(snapshot(user)).toEqual(connected);

  put(join(mem, 'C--x', 'memory', 'a.md'), 'запись');
  expect(cli('uninstall', '--yes').code).toBe(0);
  expect(snapshot(user)).toEqual(before);
  expect(readFileSync(join(mem, 'C--x', 'memory', 'a.md'), 'utf8')).toBe('запись');
}, 30000);

it('подключает только названного агента', () => {
  profile();
  expect(cli('install', 'codex', '--yes').code).toBe(0);
  expect(json('.claude', 'settings.json')).toEqual(SETTINGS);
  expect(existsSync(at('.codex', 'hooks.json'))).toBe(true);
  expect(cli('install', 'cursor', '--yes')).toMatchObject({ code: 1 });
});

it('без ответа и без --yes ничего не меняет', () => {
  profile();
  const before = snapshot(user);
  expect(cli('install').code).toBe(1);
  expect(snapshot(user)).toEqual(before);
});

it('битые настройки одного агента не трогает и не мешают остальным', () => {
  profile();
  put(at('.claude', 'settings.json'), '{ не json');
  const res = cli('install', '--yes');
  expect(res.code).toBe(1);
  expect(res.out).toContain('ошибка JSON');
  expect(text('.claude', 'settings.json')).toBe('{ не json');
  expect(existsSync(at('.codex', 'hooks.json'))).toBe(true);
});

it('сбой записи у одного агента не останавливает следующих', () => {
  profile();
  put(at('.config', 'opencode', 'plugins', 'echo-memory', 'index.ts', 'x'), '');
  const res = cli('install', '--yes');
  expect(res.code).toBe(1);
  expect(res.out).toContain('⚠ OpenCode');
  expect(existsSync(at('.codex', 'hooks.json'))).toBe(true);
});

it('прежнюю папку плагина Antigravity сохраняет, клон репозитория не трогает', () => {
  profile();
  const plugin = at('.gemini', 'config', 'plugins', 'echo-memory');
  put(join(plugin, 'old.txt'), 'прежний');
  cli('install', 'antigravity', '--yes');
  expect(readdirSync(plugin).sort()).toEqual([
    'assets',
    'hooks.json',
    'mcp_config.json',
    'plugin.json',
    'skills',
  ]);
  const configs = join(mem, '.state', 'configs');
  const saved = readdirSync(configs, { recursive: true, encoding: 'utf8' });
  expect(saved.some((f) => f.endsWith('old.txt'))).toBe(true);
  cli('uninstall', '--yes');
  expect(existsSync(join(mem, '.app', 'plugin.json'))).toBe(true);
  expect(existsSync(join(plugin, 'plugin.json'))).toBe(false);
  put(join(plugin, '.git', 'HEAD'), 'ref');
  cli('install', 'antigravity', '--yes');
  expect(existsSync(join(plugin, 'plugin.json'))).toBe(false);
});

it('установленная программа находит память без переменной окружения', () => {
  profile();
  cli('install', 'codex', '--yes');
  put(join(mem, 'C--gone', 'memory', 'a.md'), 'x');
  delete process.env.ECHO_MEMORY_HOME;
  const res = spawnSync(process.execPath, [join(mem, '.app', 'dist', 'cli.mjs'), 'projects'], {
    encoding: 'utf8',
    env: process.env,
  });
  expect(res.stdout).toContain('C--gone');
});

it('doctor видит живую установку и сломанные настройки', () => {
  profile();
  cli('install', '--yes');
  const ok = cli('doctor');
  expect(ok.out).toContain('✓ Claude Code подключён');
  expect(ok.out).toMatch(/✓ MCP-сервер отвечает/);
  expect(ok.code).toBe(0);
  put(at('.claude', 'settings.json'), '{}');
  const broken = cli('doctor');
  expect(broken.out).toContain('✗ Claude Code: настройки изменились');
  expect(broken.code).toBe(1);
}, 30000);

describe('config.toml', () => {
  const table = '[mcp_servers.echo-memory]\ncommand = "node"';

  it('добавляет и убирает раздел, не меняя остального', () => {
    for (const source of [TOML, TOML.replace(/\n/g, '\r\n'), 'a = 1\n']) {
      const next = editToml(source, table);
      expect(next).toContain('[mcp_servers.echo-memory]');
      expect(editToml(next, table)).toBe(next);
      expect(editToml(next, null)).toBe(source);
    }
  });

  it('обновляет свой раздел посреди файла, подтверждения инструментов сохраняет', () => {
    const other = '[mcp_servers.other]\ncommand = "a"\n';
    const source = `[mcp_servers.echo-memory]\ncommand = "old"\n\n[mcp_servers.echo-memory.tools.memory_save]\napproval_mode = "approve"\n\n${other}`;
    const next = editToml(source, table);
    expect(next).toBe(source.replace('"old"', '"node"'));
    expect(editToml(next, null)).toBe(other);
  });
});

it('move привязывает память к новой папке, память новой папки вливает', () => {
  const next = folder('New');
  const busy = folder('Busy');
  put(join(mem, 'C--gone-Old', 'memory', 'a.md'), 'x');
  cli('projects');
  expect(cli('move', 'C--gone-Old', next).code).toBe(0);
  expect(cli('projects').out).toContain(next);
  const id = busy.replace(/[^A-Za-z0-9]/g, '-');
  put(join(mem, id, 'memory', 'b.md'), 'y');
  cli('projects');
  expect(cli('move', 'New', busy).out).toContain('файлов: 1');
  expect(existsSync(join(mem, id, 'memory', 'b.md'))).toBe(false);
  expect(existsSync(join(box, 'Busy'))).toBe(true);
});

it('настройки, изменённые после показа плана, не теряются', () => {
  profile();
  const steps = plan(['claude'], 'install');
  put(at('.claude.json'), JSON.stringify({ numStartups: 6, token: 'new' }));
  connect(steps);
  expect(json('.claude.json')).toMatchObject({ numStartups: 6, token: 'new' });
  expect(json('.claude.json').mcpServers['echo-memory']).toBeTruthy();
});

it('подключение, упавшее на середине, снимается', () => {
  profile();
  const before = text('.config', 'opencode', 'opencode.json');
  put(at('.config', 'opencode', 'commands'), 'не папка');
  expect(cli('install', 'opencode', '--yes').out).toContain('⚠ OpenCode');
  expect(text('.config', 'opencode', 'opencode.json')).toContain('echo-memory');
  cli('uninstall', '--yes');
  expect(text('.config', 'opencode', 'opencode.json')).toBe(before);
});

it('папку плагина Antigravity по ссылке не трогает', () => {
  profile();
  const work = folder('work');
  put(join(work, 'main.ts'), 'работа');
  folder('user', '.gemini', 'config', 'plugins');
  symlinkSync(work, at('.gemini', 'config', 'plugins', 'echo-memory'), 'junction');
  expect(cli('install', 'antigravity', '--yes').out).toContain('ссылка на другую папку');
  cli('uninstall', 'antigravity', '--yes');
  expect(readdirSync(work)).toEqual(['main.ts']);
});

it('config.toml: чужие комментарии и свои ключи пользователя на месте', () => {
  const table = '[mcp_servers.echo-memory]\ncommand = "node"\nargs = ["a"]';
  const tail = '# моя модель\n[profiles.x]\nmodel = "y"\n';
  const source = `[mcp_servers.echo-memory]\ncommand = "old"\nargs = [\n  "b",\n]\nstartup_timeout_sec = 30\n\n${tail}`;
  const next = editToml(source, table);
  expect(next).toBe(`${table}\nstartup_timeout_sec = 30\n\n${tail}`);
  expect(editToml(next, table)).toBe(next);
  expect(editToml(next, null)).toBe(tail);
});

it('неверный ключ: подсказка вместо стека', () => {
  const res = cli('search', 'слово', '--project');
  expect(res.err).toContain('ключ без значения');
  expect(res.err).not.toContain('node:internal');
});

it('занятая старая копия настроек не обрывает установку', async () => {
  profile();
  const configs = join(mem, '.state', 'configs');
  for (const n of [1, 2, 3, 4]) put(join(configs, `2026-01-0${n}-10-00-00`, 'a.json'), '{}');
  const busy = join(configs, '2026-01-01-10-00-00');
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { cwd: busy });
  try {
    expect(() => connect(plan(['claude'], 'install'))).not.toThrow();
    expect(existsSync(busy)).toBe(true);
    expect(existsSync(join(configs, '2026-01-02-10-00-00'))).toBe(false);
  } finally {
    const closed = once(holder, 'exit');
    holder.kill();
    await closed;
  }
});

it('хранит три последние копии настроек, чужие папки рядом не трогает', () => {
  profile();
  const configs = join(mem, '.state', 'configs');
  const old = [1, 2, 3, 4].map((n) => `2026-01-0${n}-10-00-00`);
  for (const name of [...old, 'my-own', '2026-01-01']) put(join(configs, name, 'a.json'), '{}');
  connect(plan(['claude'], 'install'));
  const left = readdirSync(configs);
  expect(left).toEqual(expect.arrayContaining(['my-own', '2026-01-01', ...old.slice(2)]));
  expect(left).toHaveLength(5);
});
