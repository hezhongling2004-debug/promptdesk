import { zipSync, strToU8 } from 'fflate';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const p = (text, props = '') => '<w:p>' + props + '<w:r><w:t>' + text + '</w:t></w:r></w:p>';
const row = cells => '<w:tr>' + cells.map(text => '<w:tc>' + p(text) + '</w:tc>').join('') + '</w:tr>';
const header = '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>';
const bullet = '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="8"/></w:numPr></w:pPr>';

export function wordFixture(body) {
  const content = body ?? p('项目说明', header) +
    '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>中文重点 &amp; 状态</w:t></w:r></w:p>' +
    p('第一条', bullet) +
    '<w:p><w:hyperlink r:id="rId3"><w:r><w:t>资料链接</w:t></w:r></w:hyperlink></w:p>' +
    '<w:tbl>' + row(['任务', '负责人']) + row(['验收', '小李']) + '</w:tbl>';
  const files = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
      '</Types>',
    '_rels/.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + r + '/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<w:document xmlns:w="' + w + '" xmlns:r="' + r + '"><w:body>' + content + '</w:body></w:document>',
    'word/numbering.xml': '<w:numbering xmlns:w="' + w + '"><w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>' +
      '<w:num w:numId="8"><w:abstractNumId w:val="2"/></w:num></w:numbering>',
    'word/_rels/document.xml.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId2" Type="' + r + '/numbering" Target="numbering.xml"/>' +
      '<Relationship Id="rId3" Type="' + r + '/hyperlink" Target="https://example.com/brief?one=1&amp;two=2" TargetMode="External"/></Relationships>'
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])));
}

export function importFixtures(dir) {
  mkdirSync(dir, { recursive: true });
  const word = path.join(dir, '中文 提示词.docx');
  const skill = path.join(dir, '中文 技能.md');
  const legacy = path.join(dir, '旧版 提示词.doc');
  writeFileSync(word, wordFixture());
  writeFileSync(skill, '\uFEFF---\r\nname: standalone-skill\r\ndescription: 验证单文件技能\r\n---\r\n\r\n保留单文件技能正文。\r\n');
  copyFileSync(new URL('legacy-fixture.doc', import.meta.url), legacy);
  return { word, legacy, skill };
}
