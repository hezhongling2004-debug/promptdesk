import { strFromU8, unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';

const parts = new Set([
  'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels'
]);
const maxXML = 12 * 1024 * 1024;
const maxFile = 64 * 1024 * 1024;

function decode(base64) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes = new Uint8Array(base64.length / 4 * 3);
  let end = 0;
  for (let i = 0; i < base64.length; i += 4) {
    const a = alphabet.indexOf(base64[i]), b = alphabet.indexOf(base64[i + 1]);
    const c = alphabet.indexOf(base64[i + 2]), d = alphabet.indexOf(base64[i + 3]);
    bytes[end++] = (a << 2) | (b >> 4);
    if (c >= 0) bytes[end++] = (b << 4) | (c >> 2);
    if (d >= 0) bytes[end++] = (c << 6) | d;
  }
  return bytes.subarray(0, end);
}

function xml(bytes) {
  if (!bytes) return null;
  const parser = new SaxesParser({ xmlns: true });
  const stack = [];
  let root, nodes = 0;
  parser.on('doctype', () => { throw new Error('Word 文档含有不支持的 XML 声明。'); });
  parser.on('opentag', tag => {
    if (++nodes > 100_000 || stack.length > 100) throw new Error('Word 文档结构过大。');
    const attrs = Object.fromEntries(Object.values(tag.attributes).map(a => [a.local, a.value]));
    const el = { name: tag.local, attrs, children: [] };
    if (stack.length) stack[stack.length - 1].children.push(el);
    else root = el;
    stack.push(el);
  });
  parser.on('closetag', () => { stack.pop(); });
  const text = value => { stack[stack.length - 1]?.children.push(value); };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.write(strFromU8(bytes)).close();
  return root;
}

const elements = node => (node?.children || []).filter(child => typeof child !== 'string');
const children = (node, name) => elements(node).filter(child => child.name === name);
const first = (node, name) => children(node, name)[0];
const esc = value => value.replace(/([\\\[\]<>*_#~])/g, '\\$1').replaceAll('&', '&amp;');

function blocks(node) {
  return elements(node).flatMap(el => {
    if (['p', 'tbl'].includes(el.name)) return [el];
    if (['sdt', 'sdtContent', 'customXml', 'ins'].includes(el.name)) return blocks(el);
    return [];
  });
}

function notation(document, styleXML, numberingXML, relationships) {
  const styles = new Map(children(styleXML, 'style').map(el => [el.attrs.styleId, el]));
  const listIDs = new Map(children(numberingXML, 'num').map(el => [el.attrs.numId, first(el, 'abstractNumId')?.attrs.val]));
  const lists = new Map(children(numberingXML, 'abstractNum').map(el => [el.attrs.abstractNumId, el]));
  const links = new Map(children(relationships, 'Relationship').map(el => [el.attrs.Id, el.attrs.Target]));
  let hasText = false;

  function inline(node) {
    return elements(node).map(el => {
      switch (el.name) {
        case 't': {
          const value = el.children.filter(child => typeof child === 'string').join('');
          if (value.trim()) hasText = true;
          return esc(value);
        }
        case 'tab': return '    ';
        case 'br': case 'cr': return '  \n';
        case 'drawing': case 'pict': return '[图片]';
        case 'r': {
          const content = inline(el);
          if (!content.trim() || content === '[图片]') return content;
          const props = first(el, 'rPr');
          const on = key => { const prop = first(props, key); return prop && !['false', 'off', '0'].includes(prop.attrs.val); };
          return content.replace(/^(\s*)([\s\S]*?\S)(\s*)$/, (_match, leading, value, trailing) => {
            if (on('b')) value = '**' + value + '**';
            if (on('i')) value = '*' + value + '*';
            if (on('strike')) value = '~~' + value + '~~';
            return leading + value + trailing;
          });
        }
        case 'hyperlink': {
          const content = inline(el), target = links.get(el.attrs.id);
          return content && /^(?:https?:\/\/|mailto:)[^\s<>]+$/i.test(target || '')
            ? '[' + content + '](<' + target + '>)' : content;
        }
        case 'ins': case 'smartTag': case 'sdt': case 'sdtContent': case 'customXml': return inline(el);
        default: return '';
      }
    }).join('');
  }

  function paragraph(node) {
    const props = first(node, 'pPr');
    const styleID = first(props, 'pStyle')?.attrs.val || '';
    const style = styles.get(styleID);
    const styleProps = first(style, 'pPr');
    const outline = first(props, 'outlineLvl') || first(styleProps, 'outlineLvl');
    const heading = /^(?:heading|标题)\s*([1-6])$/i.exec(first(style, 'name')?.attrs.val || styleID);
    const level = Number(outline?.attrs.val);
    const text = inline(node).trim();
    if (!text) return { text };
    if (Number.isInteger(level) && level >= 0 && level < 6) return { text: '#'.repeat(level + 1) + ' ' + text };
    if (heading) return { text: '#'.repeat(Number(heading[1])) + ' ' + text };
    if (/^(?:title|标题)$/i.test(styleID)) return { text: '# ' + text };
    const num = first(props, 'numPr') || first(styleProps, 'numPr');
    const numID = first(num, 'numId')?.attrs.val;
    if (numID && numID !== '0') {
      const depth = first(num, 'ilvl')?.attrs.val || '0';
      const format = first(children(lists.get(listIDs.get(numID)), 'lvl').find(lvl => lvl.attrs.ilvl === depth), 'numFmt')?.attrs.val;
      const prefix = '    '.repeat(Math.min(Math.max(Number(depth) || 0, 0), 8));
      const bullet = format && format !== 'bullet' && format !== 'none' ? '1. ' : '- ';
      return { list: true, text: prefix + bullet + text.replaceAll('\n', '\n' + prefix + ' '.repeat(bullet.length)) };
    }
    return { text: text.replace(/^(\d+)([.)]) (?=\S)/gm, '$1\\$2 ').replace(/^([-+]) /gm, '\\$1 ') };
  }

  function table(node) {
    const rows = children(node, 'tr').map(row => children(row, 'tc').map(cell => (
      children(cell, 'p').map(p => inline(p).trim()).filter(Boolean).join('<br>')
        .replaceAll('\n', '<br>').replaceAll('|', '\\|')
    )));
    if (!rows.length) return '';
    const width = Math.max(...rows.map(row => row.length));
    if (!width) return '';
    const line = row => '| ' + Array.from({ length: width }, (_, index) => row[index] || '').join(' | ') + ' |';
    return [line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n');
  }

  const body = first(document, 'body');
  if (!body) throw new Error('找不到 Word 正文。');
  const lines = [];
  let previousList = false;
  for (const el of blocks(body)) {
    const result = el.name === 'p' ? paragraph(el) : { text: table(el) };
    if (!result.text) continue;
    if (lines.length && !(previousList && result.list)) lines.push('');
    lines.push(result.text);
    previousList = result.list;
  }
  if (!hasText) throw new Error('文档中没有可导入的文字。');
  return lines.join('\n');
}

export function wordToMarkdown(base64) {
  try {
    if (base64.length > Math.ceil(maxFile / 3) * 4) throw new Error('Word 文件不能大于 64 MB。');
    const seen = new Set();
    const archive = unzipSync(decode(base64), { filter: ({ name, originalSize }) => {
      if (!parts.has(name)) return false;
      if (seen.has(name) || originalSize > maxXML) throw new Error('Word 文档中的 XML 过大或存在重复。');
      seen.add(name);
      return true;
    } });
    const [main, styles, numbering, links] = [...parts].map(key => xml(archive[key]));
    return { markdown: notation(main, styles, numbering, links) };
  } catch (error) {
    return { error: '无法转换 Word 文档。' + error.message };
  }
}
