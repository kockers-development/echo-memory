import { existsSync, lstatSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { same } from '../core/registry.ts';
import { type Agent, appDir, type Change } from './plan.ts';

const config = () => join(homedir(), '.gemini', 'config');
const plugin = () => join(config(), 'plugins', 'echo-memory');
const isLink = () => lstatSync(plugin(), { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
const isClone = () => !isLink() && existsSync(join(plugin(), '.git'));

export const antigravity: Agent = {
  id: 'antigravity',
  name: 'Antigravity',
  found: () => existsSync(config()),
  install: (): Change[] => {
    if (isClone()) return [];
    if (isLink() && same(readlinkSync(plugin()), appDir())) return [];
    return [{ path: plugin(), link: appDir() }];
  },
  remove: () => (isLink() ? [{ path: plugin() }] : []),
  after: 'Antigravity подхватит память в новом диалоге.',
};
