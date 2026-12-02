import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

await build({
  entryPoints: [fileURLToPath(new URL('word.mjs', import.meta.url))],
  outfile: fileURLToPath(new URL('../build/word-reader.cjs', import.meta.url)),
  bundle: true,
  format: 'iife',
  globalName: 'PromptDeskWord',
  footer: { js: 'if (typeof module !== "undefined") module.exports = PromptDeskWord;' },
  legalComments: 'eof',
  minify: true,
  target: 'safari17'
});

const notices = await Promise.all([
  ['fflate', 'node_modules/fflate/LICENSE'],
  ['saxes', 'saxes-LICENSE'],
  ['xmlchars', 'node_modules/xmlchars/LICENSE']
].map(async ([name, file]) => name + '\n\n' + (await readFile(new URL(file, import.meta.url), 'utf8')).trim()));
await writeFile(new URL('../build/word-reader-licenses.txt', import.meta.url), notices.join('\n\n') + '\n');
