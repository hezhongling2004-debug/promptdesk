'use strict';
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const limit = 64 * 1024 * 1024;

async function readFile(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('请选择 64 MB 以内的普通 Word 文件。');
  const data = await fs.readFile(file);
  if (data.length > limit) throw new Error('Word 文件不能大于 64 MB。');
  return data;
}

function reader(name) {
  const packaged = path.join(__dirname, '../Assets', name);
  return existsSync(packaged) ? packaged : path.join(__dirname, '../build', name);
}

async function convertLegacy(data) {
  const worker = new Worker(reader('legacy-word-reader.cjs'), { workerData: data,
    resourceLimits: { maxOldGenerationSizeMb: 96 } });
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('旧版 Word 读取超时。')), 15_000);
      worker.once('message', resolve);
      worker.once('error', () => reject(new Error('无法读取旧版 Word 文档。')));
      worker.once('exit', () => reject(new Error('旧版 Word 文档读取中断。')));
    });
  } finally {
    clearTimeout(timeout);
    await worker.terminate();
  }
}

async function wordPrompt(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('请选择 Word 文件。');
  const ext = path.extname(file);
  if (!['.docx', '.doc'].includes(ext.toLowerCase())) throw new Error('请选择 .docx 或 .doc 文件。');
  const data = await readFile(file);
  const { markdown, error } = ext.toLowerCase() === '.doc' ? await convertLegacy(data)
    : require(reader('word-reader.cjs')).wordToMarkdown(data.toString('base64'));
  if (error) throw new Error(error);
  return { title: path.basename(file, ext).trim() || 'Word 提示词', category: '未分类', tool: '通用', body: markdown };
}

module.exports = { wordPrompt };
