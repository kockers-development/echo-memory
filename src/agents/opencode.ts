import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type Agent,
  dropIfPresent,
  editJson,
  type Json,
  obj,
  putText,
  script,
  skills,
} from './plan.ts';

const NAME = 'echo-memory';
const dir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
const plugin = () => join(dir(), 'plugins', NAME, 'index.ts');
const commands = () => join(dir(), 'commands', NAME);

function config(): string {
  const commented = join(dir(), 'opencode.jsonc');
  return existsSync(commented) ? commented : join(dir(), 'opencode.json');
}

export const opencode: Agent = {
  id: 'opencode',
  name: 'OpenCode',
  found: () => existsSync(dir()),
  install: (root) => [
    ...editJson(config(), (data) => {
      obj(obj(data, 'mcp'), 'servers')[NAME] = {
        type: 'local',
        command: ['node', script('server.mjs')],
      };
    }),
    ...putText(
      plugin(),
      `export { default } from '${pathToFileURL(script('opencode.mjs')).href}';\n`,
    ),
    ...skills(root).flatMap((s) => putText(join(commands(), `${s.name}.md`), s.text)),
  ],
  remove: () => [
    ...editJson(config(), (data) => {
      const mcp = data.mcp as Json | undefined;
      const servers = mcp?.servers as Json | undefined;
      if (!mcp || !servers?.[NAME]) return;
      delete servers[NAME];
      if (!Object.keys(servers).length) delete mcp.servers;
      if (!Object.keys(mcp).length) delete data.mcp;
    }),
    ...dropIfPresent([
      plugin(),
      ...['remember', 'reflect', 'tidy'].map((n) => join(commands(), `${n}.md`)),
    ]),
  ],
  after: 'Перезапусти OpenCode: opencode service restart.',
};
