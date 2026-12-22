import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readText } from '../core/files.ts';
import { type Agent, type Change, dropIfPresent, putText, script, skills } from './plan.ts';

const config = () => join(homedir(), '.gemini', 'config');
const plugin = () => join(config(), 'plugins', 'echo-memory');
const isClone = () => existsSync(join(plugin(), '.git'));
const isLink = () => Boolean(lstatSync(plugin(), { throwIfNoEntry: false })?.isSymbolicLink());

function wanted(root: string): Map<string, string> {
  const files = new Map(
    ['plugin.json', 'hooks.json', 'mcp_config.json', join('assets', 'logo.svg')].map((name) => [
      name,
      (readText(join(root, name)) ?? '')
        .replaceAll('node ./dist/hook.mjs', `node \\"${script('hook.mjs')}\\"`)
        .replaceAll('$' + '{PLUGIN_ROOT}/dist/server.mjs', script('server.mjs')),
    ]),
  );
  for (const s of skills(root)) files.set(join('skills', s.name, 'SKILL.md'), s.text);
  return files;
}

function present(): string[] {
  if (!existsSync(plugin())) return [];
  return readdirSync(plugin(), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => join(d.parentPath, d.name));
}

export const antigravity: Agent = {
  id: 'antigravity',
  name: 'Antigravity',
  found: () => existsSync(config()),
  install: (root): Change[] => {
    if (isClone()) return [];
    if (isLink()) {
      throw new Error(`${plugin()} — ссылка на другую папку. Убери ссылку и повтори install`);
    }
    const files = [...wanted(root)].map(([name, text]) => ({ path: join(plugin(), name), text }));
    const extra = present().filter((path) => !files.some((f) => f.path === path));
    return [...files.flatMap((f) => putText(f.path, f.text)), ...dropIfPresent(extra)];
  },
  remove: () => (isClone() || isLink() ? [] : dropIfPresent(present())),
  after: 'Antigravity подхватит память в новом диалоге.',
};
