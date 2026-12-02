'use strict';
const { parentPort, workerData } = require('node:worker_threads');
// The pinned component's OLE reader handles binary .doc files. The .docx path
// stays with the shared converter used by both app builds.
const WordOleExtractor = require('word-extractor/lib/word-ole-extractor');
const BufferReader = require('word-extractor/lib/buffer-reader');

async function convert() {
  const buffer = Buffer.from(workerData.buffer, workerData.byteOffset, workerData.byteLength);
  if (buffer.length < 512 || buffer.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1') {
    throw new Error('不是有效的旧版 Word 文档。');
  }
  const doc = await new WordOleExtractor().extract(new BufferReader(buffer));
  const markdown = doc.getBody().replace(/\r\n?/g, '\n').trim().split(/\n+/)
    .map(line => line.replace(/([\\\[\]<>*_#~])/g, '\\$1').replace(/^([-+]|[0-9]+[.)]) /, '\\$1 '))
    .join('\n\n');
  if (!markdown.trim()) throw new Error('文档中没有可导入的文字。');
  return markdown;
}

convert().then(markdown => parentPort.postMessage({ markdown }),
  () => parentPort.postMessage({ error: '无法读取旧版 .doc。也可以另存为 .docx 后导入。' }));
