import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('..', import.meta.url);
const at = (path) => new URL(path, root);
const { version } = JSON.parse(readFileSync(at('package.json'), 'utf8'));
const plugin = JSON.parse(readFileSync(at('plugin.json'), 'utf8'));
if (plugin.version !== version) {
  plugin.version = version;
  writeFileSync(at('plugin.json'), `${JSON.stringify(plugin, null, 2)}\n`);
}

rmSync(at('dist'), { recursive: true, force: true });
mkdirSync(at('dist'));

const banner = {
  js: "import { createRequire as nodeRequire } from 'node:module'; const require = nodeRequire(import.meta.url);",
};
for (const name of ['hook', 'server', 'cli', 'opencode']) {
  const outfile = `dist/${name}.mjs`;
  await build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: [`src/${name}.ts`],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    legalComments: 'none',
    charset: 'utf8',
    banner: name === 'server' ? banner : {},
    minify: name === 'server',
  });
  console.log(`${outfile} ${(statSync(at(outfile)).size / 1024).toFixed(0)} КБ`);
}
