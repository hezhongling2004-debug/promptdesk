'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const limit = 64 * 1024 * 1024;

async function readFile(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('请选择 64 MB 以内的普通 Word 文件。');
  const data = await fs.readFile(file);
  if (data.length > limit) throw new Error('Word 文件不能大于 64 MB。');
  return data;
}

async function convertLegacy(data) {
  if (process.platform !== 'win32') throw new Error('请先把旧版 .doc 另存为 .docx。');
  const candidates = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432]
    .filter(dir => dir && path.isAbsolute(dir))
    .map(dir => path.join(dir, 'LibreOffice', 'program', 'soffice.exe'));
  let executable;
  for (const candidate of candidates) {
    try { await fs.access(candidate); executable = candidate; break; } catch { /* try the next installation */ }
  }
  if (!executable) throw new Error('旧版 .doc 需要 LibreOffice。也可以在 Word 中另存为 .docx 后导入。');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'PromptDesk-Word-'));
  try {
    const source = path.join(temp, 'source.doc');
    await fs.writeFile(source, data);
    await run(executable, ['-env:UserInstallation=' + pathToFileURL(path.join(temp, 'profile')).href,
      '--headless', '--norestore', '--convert-to', 'docx', '--outdir', temp, source],
    { windowsHide: true, timeout: 60_000 });
    return await readFile(path.join(temp, 'source.docx'));
  } catch {
    throw new Error('无法转换旧版 .doc。请另存为 .docx 后导入。');
  } finally { await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

async function wordPrompt(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('请选择 Word 文件。');
  const ext = path.extname(file);
  if (!['.docx', '.doc'].includes(ext.toLowerCase())) throw new Error('请选择 .docx 或 .doc 文件。');
  let data = await readFile(file);
  if (ext.toLowerCase() === '.doc') data = await convertLegacy(data);
  const source = path.join(__dirname, '../Assets/word-reader.cjs');
  const fallback = path.join(__dirname, '../build/word-reader.cjs');
  const { wordToMarkdown } = require(require('node:fs').existsSync(source) ? source : fallback);
  const { markdown, error } = wordToMarkdown(data.toString('base64'));
  if (error) throw new Error(error);
  return { title: path.basename(file, ext).trim() || 'Word 提示词', category: '未分类', tool: '通用', body: markdown };
}

module.exports = { wordPrompt };
