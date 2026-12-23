import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
const packages = new Set();
for (const name of ['hook', 'server', 'cli', 'opencode']) {
  const outfile = `dist/${name}.mjs`;
  const { metafile } = await build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: [`src/${name}.ts`],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    legalComments: 'none',
    metafile: true,
    charset: 'utf8',
    banner: name === 'server' ? banner : {},
    minify: name === 'server',
  });
  for (const [path, { bytesInOutput }] of Object.entries(metafile.outputs[outfile].inputs)) {
    const dir = /^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(path)?.[0];
    if (dir && bytesInOutput) packages.add(dir);
  }
  console.log(`${outfile} ${(statSync(at(outfile)).size / 1024).toFixed(0)} КБ`);
}

const licenses = [...packages].map((dir) => {
  const { name, version } = JSON.parse(readFileSync(at(`${dir}/package.json`), 'utf8'));
  const file = readdirSync(at(dir)).find((entry) => /^licen[cs]e/i.test(entry));
  if (!file) throw new Error(`у пакета ${name} нет файла лицензии`);
  const text = readFileSync(at(`${dir}/${file}`), 'utf8').replace(/\r\n/g, '\n');
  return `${name} ${version}\n\n${text.trim()}\n`;
});
writeFileSync(at('dist/THIRD_PARTY_LICENSES.txt'), licenses.sort().join(`\n${'-'.repeat(80)}\n\n`));
