import test from 'node:test';
import assert from 'node:assert/strict';
import { wordToMarkdown } from './word.mjs';
import { wordFixture } from './fixtures.mjs';

const convert = bytes => wordToMarkdown(Buffer.from(bytes).toString('base64'));

test('translates headings, styling, list, relationships and tables without accessing the link', () => {
  assert.equal(convert(wordFixture()).markdown,
    '# 项目说明\n\n**中文重点 &amp; 状态**\n\n- 第一条\n\n[资料链接](<https://example.com/brief?one=1&two=2>)\n\n' +
    '| 任务 | 负责人 |\n| --- | --- |\n| 验收 | 小李 |');
});

test('rejects invalid archives, invalid XML and empty documents', () => {
  assert.match(convert(Buffer.from('not a zip')).error, /无法转换/);
  assert.match(convert(wordFixture('<w:p>')).error, /无法转换/);
  assert.match(convert(wordFixture('<w:p/>')).error, /没有可导入的文字/);
});
