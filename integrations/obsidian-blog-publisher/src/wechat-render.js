'use strict';

const { getTheme, FONT_MONO } = require('./wechat-themes');

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|svg)$/i;
const CALLOUT_LABELS = {
  note: ['📝', '笔记', '#2563eb'],
  info: ['ℹ️', '说明', '#2563eb'],
  tip: ['💡', '提示', '#059669'],
  hint: ['💡', '提示', '#059669'],
  important: ['📌', '要点', '#7c3aed'],
  warning: ['⚠️', '注意', '#d97706'],
  caution: ['🚨', '警示', '#dc2626'],
  danger: ['🚨', '警示', '#dc2626'],
  quote: ['💬', '引用', '#64748b'],
  summary: ['📋', '摘要', '#0284c7'],
};

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripFrontmatter(markdown) {
  return String(markdown || '').replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
}

// Mirrors scripts/obsidian.mjs: flush-left lines after lists/quotes become new paragraphs.
function separateLazyContinuations(text) {
  const lines = text.split('\n');
  const out = [];
  let block = null;
  for (const line of lines) {
    const blank = !line.trim();
    const indented = /^[ \t]/.test(line);
    const listItem = /^\s*(?:[-*+]|\d+[.)])\s/.test(line);
    const quote = /^\s*>/.test(line);
    if (!blank && !indented && !listItem && !quote && block) out.push('');
    out.push(line);
    block = blank ? null : listItem ? 'list' : quote ? 'quote' : block && indented && block === 'list' ? 'list' : null;
  }
  return out.join('\n');
}

function normalizeImageTarget(raw) {
  return String(raw || '')
    .trim()
    .replace(/^!?\[\[|\]\]$/g, '')
    .split('|')[0]
    .trim()
    .replace(/^<|>$/g, '')
    .split('#')[0]
    .trim();
}

function isRemoteUrl(target) {
  return /^https?:\/\//i.test(target) || /^data:image\//i.test(target);
}

function parseWikiImage(inner) {
  const [rawTarget, ...rest] = inner.split('|');
  const target = normalizeImageTarget(rawTarget);
  const label = rest.join('|').trim();
  const alt = label && !/^\d+(x\d+)?$/.test(label) ? label : '';
  return { target, alt };
}

// Extracts all image references from frontmatter (optional heroImage) and markdown body.
function extractImages(markdown, frontmatter = {}, { includeCover = false } = {}) {
  const refs = [];
  const seen = new Set();
  const add = raw => {
    const target = normalizeImageTarget(raw);
    if (!target || seen.has(target)) return;
    seen.add(target);
    refs.push({ target, remote: isRemoteUrl(target) });
  };
  if (includeCover && frontmatter?.heroImage) add(frontmatter.heroImage);

  // Strip fenced and inline code before scanning for images.
  const body = stripFrontmatter(markdown)
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\s*$/gm, '')
    .replace(/`[^`\n]+`/g, '');

  for (const match of body.matchAll(/!\[\[([^\]]+)\]\]/g)) {
    const { target } = parseWikiImage(match[1]);
    if (IMAGE_EXT.test(target)) add(target);
  }
  for (const match of body.matchAll(/!\[([^\]]*)\]\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)/g)) {
    add(match[2]);
  }
  return refs;
}

// Lightweight syntax highlighter producing inline-styled spans for WeChat.
const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
  'defer', 'del', 'do', 'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn',
  'for', 'from', 'func', 'function', 'go', 'if', 'impl', 'import', 'in', 'interface', 'is',
  'lambda', 'let', 'loop', 'match', 'mut', 'new', 'nil', 'None', 'not', 'null', 'or', 'package',
  'pass', 'pub', 'raise', 'return', 'select', 'self', 'struct', 'super', 'switch', 'this',
  'throw', 'true', 'True', 'False', 'try', 'type', 'typeof', 'undefined', 'use', 'var', 'void',
  'while', 'with', 'yield', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'DELETE',
  'CREATE', 'TABLE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ORDER', 'BY', 'GROUP', 'LIMIT', 'AS', 'AND', 'OR',
]);

function escapeCodeText(text) {
  return escapeHtml(text).replace(/ {2,}/g, m => '&nbsp;'.repeat(m.length));
}

function highlightCodeLine(line, lang, tokens) {
  if (!line) return '&nbsp;';
  const normalizedLang = (lang || '').toLowerCase();
  const useHashComment = ['py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml', 'ruby', 'rb'].includes(normalizedLang);
  const useDashComment = ['sql'].includes(normalizedLang);

  // Preserve leading spaces so WeChat never collapses indentation.
  const leadMatch = line.match(/^([ \t]+)/);
  let leadHtml = '';
  let rest = line;
  if (leadMatch) {
    leadHtml = leadMatch[1].replace(/\t/g, '  ').replace(/ /g, '&nbsp;');
    rest = line.slice(leadMatch[1].length);
  }
  if (!rest) return leadHtml || '&nbsp;';

  // Full-line comments
  if ((useHashComment && rest.startsWith('#')) || (!useHashComment && rest.startsWith('//')) || (useDashComment && rest.startsWith('--'))) {
    return `${leadHtml}<span style="color:${tokens.comment};font-style:italic;">${escapeCodeText(rest)}</span>`;
  }

  // Tokenize strings, comments, numbers, keywords, and identifiers.
  const pattern = useHashComment
    ? /(#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g;

  let out = leadHtml;
  let lastIndex = 0;
  for (const m of rest.matchAll(pattern)) {
    const idx = m.index;
    if (idx > lastIndex) out += escapeCodeText(rest.slice(lastIndex, idx));
    const tok = m[0];
    if ((useHashComment && tok.startsWith('#')) || tok.startsWith('//') || tok.startsWith('/*')) {
      out += `<span style="color:${tokens.comment};font-style:italic;">${escapeCodeText(tok)}</span>`;
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      out += `<span style="color:${tokens.string};">${escapeCodeText(tok)}</span>`;
    } else if (/^\d/.test(tok)) {
      out += `<span style="color:${tokens.number};">${escapeHtml(tok)}</span>`;
    } else if (KEYWORDS.has(tok)) {
      out += `<span style="color:${tokens.keyword};font-weight:600;">${escapeHtml(tok)}</span>`;
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
      out += `<span style="color:${tokens.type};">${escapeHtml(tok)}</span>`;
    } else if (rest[idx + tok.length] === '(') {
      out += `<span style="color:${tokens.func};">${escapeHtml(tok)}</span>`;
    } else {
      out += escapeHtml(tok);
    }
    lastIndex = idx + tok.length;
  }
  if (lastIndex < rest.length) out += escapeCodeText(rest.slice(lastIndex));
  return out;
}

function renderCodeBlock(code, lang, theme) {
  const c = theme.code;
  const cleanLang = (lang || '').trim().split(/\s+/)[0];
  const lines = code.replace(/\n$/, '').split('\n');
  const bodyHtml = lines.map(line => highlightCodeLine(line, cleanLang, c)).join('<br/>');

  let header = '';
  if (c.macDots) {
    // Use real Unicode bullets so WeChat's sanitizer never strips empty <span> elements, and avoid float.
    const dots = `<span style="font-size:11px;letter-spacing:3px;line-height:1;">`
      + `<span style="color:#ff5f56;">●</span>`
      + `<span style="color:#ffbd2e;">●</span>`
      + `<span style="color:#27c93f;">●</span>`
      + `</span>`;
    const label = cleanLang
      ? `<span style="font-size:12px;color:${c.headerText};font-family:${FONT_MONO};line-height:1;text-transform:lowercase;">${escapeHtml(cleanLang)}</span>`
      : '';
    header = `<section style="display:flex;align-items:center;justify-content:space-between;background:${c.headerBg};padding:8px 14px;border-bottom:1px solid ${c.border};">${dots}${label}</section>`;
  } else if (cleanLang) {
    header = `<section style="background:${c.headerBg};padding:6px 14px;border-bottom:1px solid ${c.border};font-size:12px;line-height:1.2;color:${c.headerText};font-family:${FONT_MONO};text-align:right;text-transform:lowercase;">${escapeHtml(cleanLang)}</section>`;
  }

  return `<section style="margin:20px 0;border-radius:8px;overflow:hidden;border:1px solid ${c.border};background:${c.bg};">`
    + header
    + `<pre style="margin:0;padding:14px 16px;overflow-x:auto;-webkit-overflow-scrolling:touch;background:${c.bg};font-family:${FONT_MONO};font-size:13px;line-height:1.65;color:${c.text};white-space:nowrap;word-wrap:normal;word-break:normal;"><code style="font-family:${FONT_MONO};font-size:13px;line-height:1.65;color:${c.text};background:transparent;padding:0;white-space:nowrap;word-wrap:normal;word-break:normal;display:inline-block;min-width:100%;">${bodyHtml}</code></pre>`
    + `</section>`;
}

function renderFigure(target, alt, ctx) {
  const src = ctx.resolveImage ? ctx.resolveImage(target) : target;
  if (!src) {
    return `<section style="margin:18px 0;padding:12px;border:1px dashed ${ctx.theme.tableBorder};border-radius:6px;text-align:center;color:${ctx.theme.muted};font-size:13px;">[未找到图片：${escapeHtml(target)}]</section>`;
  }
  const cleanAlt = (alt || '').trim();
  const showCaption = Boolean(cleanAlt && !IMAGE_EXT.test(cleanAlt) && cleanAlt !== target);
  const caption = showCaption
    ? `<section style="margin-top:8px;font-size:13px;color:${ctx.theme.muted};line-height:1.5;text-align:center;">${escapeHtml(cleanAlt)}</section>`
    : '';
  return `<section style="margin:22px 0;text-align:center;">`
    + `<img src="${escapeHtml(src)}" alt="${escapeHtml(cleanAlt)}" style="max-width:100%;height:auto;border-radius:6px;display:block;margin:0 auto;border:1px solid ${ctx.theme.tableBorder};"/>`
    + caption
    + `</section>`;
}

function renderInline(text, ctx) {
  const slots = [];
  const stash = html => `\u0000INL${slots.push(html) - 1}\u0000`;

  // Normalize non-breaking spaces so WeChat editor does not break inline runs awkwardly.
  let s = String(text || '').replace(/\u00A0/g, ' ');

  // 1. Inline code
  s = s.replace(/`([^`\n]+)`/g, (_, code) =>
    stash(`<code style="${ctx.theme.inlineCodeStyle}">${escapeHtml(code)}</code>`)
  );

  // 2. Inline Obsidian image embeds
  s = s.replace(/!\[\[([^\]]+)\]\]/g, (full, inner) => {
    const { target, alt } = parseWikiImage(inner);
    if (!IMAGE_EXT.test(target)) return escapeHtml(alt || target);
    return stash(renderFigure(target, alt, ctx));
  });

  // 3. Inline Markdown images
  s = s.replace(/!\[([^\]]*)\]\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)/g, (_, alt, rawTarget) => {
    const target = normalizeImageTarget(rawTarget);
    return stash(renderFigure(target, alt, ctx));
  });

  // 4. Markdown links
  s = s.replace(/\[([^\]]+)\]\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)/g, (_, label, rawUrl) => {
    const url = rawUrl.trim().replace(/^<|>$/g, '');
    const inner = renderInlineSimple(label, ctx);
    if (ctx.footnotes && /^https?:\/\//i.test(url)) {
      let num = ctx.linkMap.get(url);
      if (!num) {
        num = ctx.links.length + 1;
        ctx.linkMap.set(url, num);
        ctx.links.push({ num, label: label.replace(/[*_`~]/g, '').trim() || url, url });
      }
      return stash(
        `<span style="color:${ctx.theme.accent};border-bottom:1px solid ${ctx.theme.accent};padding-bottom:1px;">${inner}</span>`
        + `<sup style="color:${ctx.theme.accent};font-size:11px;margin-left:2px;">[${num}]</sup>`
      );
    }
    return stash(`<a href="${escapeHtml(url)}" style="color:${ctx.theme.accent};text-decoration:underline;">${inner}</a>`);
  });

  // 5. Obsidian wikilinks [[Note|Alias]] or [[Note]] -> plain text
  s = s.replace(/\[\[([^\]]+)\]\]/g, (_, inner) => {
    const parts = inner.split('|');
    const display = (parts[1] || parts[0]).trim();
    return stash(`<span style="color:${ctx.theme.strong};">${escapeHtml(display)}</span>`);
  });

  s = renderInlineSimple(s, ctx);
  return s.replace(/\u0000INL(\d+)\u0000/g, (_, n) => slots[Number(n)]);
}

function renderInlineSimple(text, ctx) {
  let s = escapeHtml(text);
  // Bold + italic
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, `<strong style="color:${ctx.theme.strong};font-weight:700;"><em>$1</em></strong>`);
  // Bold
  s = s.replace(/\*\*([^*]+)\*\*/g, `<strong style="color:${ctx.theme.strong};font-weight:700;">$1</strong>`);
  s = s.replace(/__([^_]+)__/g, `<strong style="color:${ctx.theme.strong};font-weight:700;">$1</strong>`);
  // Strikethrough
  s = s.replace(/~~([^~]+)~~/g, `<del style="color:${ctx.theme.muted};">$1</del>`);
  // Obsidian highlight ==text==
  s = s.replace(/==([^=]+)==/g, `<mark style="background:#fef08a;color:${ctx.theme.strong};padding:1px 4px;border-radius:3px;">$1</mark>`);
  // Italic (avoid matching underscores inside words)
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em style="font-style:italic;">$2</em>');
  return s;
}

function parseTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(cell => cell.trim());
}

function isTableDivider(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)
    || /^\s*\|\s*:?-{3,}:?\s*\|\s*$/.test(line);
}

function parseAlignments(line) {
  return parseTableRow(line).map(cell => {
    if (cell.startsWith(':') && cell.endsWith(':')) return 'center';
    if (cell.endsWith(':')) return 'right';
    return 'left';
  });
}

function renderTable(lines, ctx) {
  const headers = parseTableRow(lines[0]);
  const aligns = parseAlignments(lines[1]);
  const rows = lines.slice(2).map(parseTableRow);
  const t = ctx.theme;

  const ths = headers.map((cell, i) =>
    `<th style="padding:8px 10px;border:1px solid ${t.tableBorder};background:${t.tableHeaderBg};color:${t.strong};font-weight:600;text-align:${aligns[i] || 'left'};">${renderInline(cell, ctx)}</th>`
  ).join('');

  const trs = rows.map(row => {
    const tds = headers.map((_, i) =>
      `<td style="padding:8px 10px;border:1px solid ${t.tableBorder};color:${t.text};text-align:${aligns[i] || 'left'};">${renderInline(row[i] || '', ctx)}</td>`
    ).join('');
    return `<tr>${tds}</tr>`;
  }).join('');

  return `<section style="margin:20px 0;overflow-x:auto;">`
    + `<table style="width:100%;border-collapse:collapse;font-size:${t.tableFontSize};line-height:1.6;">`
    + `<thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></section>`;
}

function renderBlockquote(rawLines, ctx) {
  const stripped = rawLines.map(l => l.replace(/^\s*>\s?/, ''));
  const calloutMatch = stripped[0]?.match(/^\[!([a-zA-Z0-9_-]+)\]([+-])?\s*(.*)$/);
  if (calloutMatch) {
    const kind = calloutMatch[1].toLowerCase();
    const [icon, defaultLabel, color] = CALLOUT_LABELS[kind] || ['📌', kind.toUpperCase(), ctx.theme.accent];
    const title = (calloutMatch[3] || defaultLabel).trim();
    const innerMd = stripped.slice(1).join('\n').trim();
    const innerHtml = innerMd ? renderBlocks(innerMd, ctx, true) : '';
    return `<section style="margin:20px 0;padding:12px 16px;border-left:3px solid ${color};background:${ctx.theme.calloutBg};border-radius:0 8px 8px 0;">`
      + `<p style="margin:0 0 ${innerHtml ? '8px' : '0'};font-weight:700;color:${color};font-size:${ctx.theme.quoteFontSize};line-height:1.5;">${icon} ${escapeHtml(title)}</p>`
      + (innerHtml ? `<section style="font-size:${ctx.theme.quoteFontSize};color:${ctx.theme.text};">${innerHtml}</section>` : '')
      + `</section>`;
  }

  const innerHtml = renderBlocks(stripped.join('\n'), ctx, true);
  return `<blockquote style="${ctx.theme.quoteStyle}">${innerHtml}</blockquote>`;
}

function renderList(lines, ordered, ctx) {
  const t = ctx.theme;
  const tag = ordered ? 'ol' : 'ul';
  const items = [];
  for (const line of lines) {
    const match = line.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);
    if (match) {
      items.push({ indent: match[1].length, lines: [match[2]] });
    } else if (items.length) {
      items[items.length - 1].lines.push(line.trim());
    }
  }
  const lis = items.map(item => {
    const renderedLines = item.lines.map((lineText, idx) => {
      let content = lineText;
      if (idx === 0) {
        const taskMatch = content.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === 'x';
          content = `${checked ? '☑' : '☐'} ${taskMatch[2]}`;
        }
      }
      return renderInline(content, ctx);
    }).join('<br/>');
    const extraMargin = item.indent >= 2 ? 'margin-left:18px;' : '';
    // Wrapping li content in a single <p> prevents WeChat's editor from splitting bold prefixes onto separate lines.
    return `<li style="margin:8px 0;${extraMargin}font-size:${t.fontSize};line-height:${t.lineHeight};color:${t.text};">`
      + `<p style="margin:0;padding:0;font-size:${t.fontSize};line-height:${t.lineHeight};letter-spacing:${t.letterSpacing};color:${t.text};text-align:justify;">${renderedLines}</p>`
      + `</li>`;
  }).join('');
  return `<${tag} style="margin:14px 0 18px;padding-left:22px;font-size:${t.fontSize};color:${t.text};">${lis}</${tag}>`;
}

function renderBlocks(markdown, ctx, compact = false) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  const t = ctx.theme;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) { i++; continue; }

    // Fenced code block
    const fence = line.match(/^(`{3,}|~{3,})\s*(.*)$/);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2] || '';
      const codeLines = [];
      i++;
      while (i < lines.length && !new RegExp(`^${marker[0]}{${marker.length},}\\s*$`).test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(renderCodeBlock(codeLines.join('\n'), lang, t));
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      blocks.push(t.hrHtml);
      i++;
      continue;
    }

    // Headings
    const heading = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (heading) {
      const level = heading[1].length;
      const text = renderInline(heading[2], ctx);
      if (level === 1) {
        blocks.push(`<h1 style="${t.h2Style}font-size:21px;">${text}</h1>`);
      } else if (level === 2) {
        blocks.push(`<h2 style="${t.h2Style}">${text}</h2>`);
      } else if (level === 3) {
        blocks.push(`<h3 style="${t.h3Style}">${text}</h3>`);
      } else {
        blocks.push(`<h4 style="${t.h4Style}">${text}</h4>`);
      }
      i++;
      continue;
    }

    // Blockquote / Callout
    if (/^\s*>/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        qLines.push(lines[i]);
        i++;
      }
      blocks.push(renderBlockquote(qLines, ctx));
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const tLines = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        tLines.push(lines[i]);
        i++;
      }
      blocks.push(renderTable(tLines, ctx));
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const lLines = [];
      while (i < lines.length && (/^\s*[-*+]\s+/.test(lines[i]) || (/^[ \t]+\S/.test(lines[i]) && lLines.length))) {
        lLines.push(lines[i]);
        i++;
      }
      blocks.push(renderList(lLines, false, ctx));
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const lLines = [];
      while (i < lines.length && (/^\s*\d+[.)]\s+/.test(lines[i]) || (/^[ \t]+\S/.test(lines[i]) && lLines.length))) {
        lLines.push(lines[i]);
        i++;
      }
      blocks.push(renderList(lLines, true, ctx));
      continue;
    }

    // Standalone single image line (avoid wrapping block figure in <p>)
    const standaloneWiki = line.trim().match(/^!\[\[([^\]]+)\]\]$/);
    if (standaloneWiki) {
      const { target, alt } = parseWikiImage(standaloneWiki[1]);
      if (IMAGE_EXT.test(target)) {
        blocks.push(renderFigure(target, alt, ctx));
        i++;
        continue;
      }
    }
    const standaloneMdImg = line.trim().match(/^!\[([^\]]*)\]\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)$/);
    if (standaloneMdImg) {
      blocks.push(renderFigure(normalizeImageTarget(standaloneMdImg[2]), standaloneMdImg[1], ctx));
      i++;
      continue;
    }

    // Normal paragraph: each line in Obsidian becomes its own paragraph (matches blog line-breaks).
    const pFont = compact ? t.quoteFontSize : t.fontSize;
    const margin = compact ? 'margin:0 0 10px;' : 'margin:0 0 16px;';
    blocks.push(`<p style="${margin}line-height:${t.lineHeight};letter-spacing:${t.letterSpacing};color:${t.text};font-size:${pFont};text-align:justify;">${renderInline(line, ctx)}</p>`);
    i++;
  }

  return blocks.join('\n');
}

function renderFootnotes(links, theme) {
  if (!links.length) return '';
  const items = links.map(l =>
    `<p style="margin:6px 0;font-size:${theme.metaFontSize};line-height:1.65;color:${theme.muted};word-break:break-all;">`
    + `<span style="color:${theme.accent};font-weight:600;margin-right:4px;">[${l.num}]</span>`
    + `<span style="color:${theme.text};">${escapeHtml(l.label)}</span>`
    + `：<span style="color:${theme.muted};">${escapeHtml(l.url)}</span></p>`
  ).join('');
  return `<section style="margin-top:32px;padding-top:16px;border-top:1px solid ${theme.tableBorder};">`
    + `<p style="margin:0 0 10px;font-size:${theme.quoteFontSize};font-weight:700;color:${theme.strong};">参考链接</p>`
    + items
    + `</section>`;
}

function renderFooter({ siteUrl, siteTitle, slug }, theme) {
  if (!siteUrl || !slug) return '';
  const articleUrl = new URL(`blog/${encodeURIComponent(slug)}/`, siteUrl).href;
  const label = siteTitle ? `本文同步发布于「${siteTitle}」` : '本文同步发布于个人博客';
  return `<section style="margin-top:28px;padding:12px 14px;border-radius:6px;background:${theme.calloutBg};border:1px solid ${theme.tableBorder};font-size:${theme.metaFontSize};line-height:1.65;color:${theme.muted};word-break:break-all;">`
    + `<p style="margin:0 0 4px;color:${theme.strong};font-weight:600;">${escapeHtml(label)}</p>`
    + `<p style="margin:0;color:${theme.muted};">原文地址：${escapeHtml(articleUrl)}</p>`
    + `</section>`;
}

function stripLeadingH1(markdown) {
  return String(markdown || '').replace(/^\s*#\s+[^\n]+(?:\r?\n|$)/, '');
}

function renderWechatHtml({
  markdown = '',
  frontmatter = {},
  themeId = 'book',
  accentColor,
  fontSize = 17,
  includeCover = false,
  footnotes = true,
  includeFooter = true,
  stripTitle = true,
  siteUrl = '',
  siteTitle = '',
  resolveImage,
} = {}) {
  const theme = getTheme(themeId, accentColor, fontSize);
  const ctx = { theme, footnotes, resolveImage, links: [], linkMap: new Map() };
  const rawBody = stripFrontmatter(markdown);
  const body = separateLazyContinuations(stripTitle ? stripLeadingH1(rawBody) : rawBody);

  const parts = [];
  if (includeCover && frontmatter?.heroImage) {
    parts.push(renderFigure(normalizeImageTarget(frontmatter.heroImage), '', ctx));
  }
  parts.push(renderBlocks(body, ctx, false));
  if (footnotes && ctx.links.length) {
    parts.push(renderFootnotes(ctx.links, theme));
  }
  if (includeFooter) {
    const footer = renderFooter({ siteUrl, siteTitle, slug: frontmatter?.slug }, theme);
    if (footer) parts.push(footer);
  }

  const html = `<section style="font-family:${theme.font};font-size:${theme.fontSize};line-height:${theme.lineHeight};letter-spacing:${theme.letterSpacing};color:${theme.text};background:${theme.bg};padding:4px 2px;word-wrap:break-word;">`
    + parts.filter(Boolean).join('\n')
    + `</section>`;

  const plainText = body.replace(/^#{1,6}\s+/gm, '').trim();
  const imageRefs = extractImages(markdown, frontmatter, { includeCover });
  const charCount = plainText.replace(/\s+/g, '').length;

  return {
    html,
    plainText,
    theme,
    imageRefs,
    footnoteCount: ctx.links.length,
    charCount,
  };
}

module.exports = {
  renderWechatHtml,
  extractImages,
  normalizeImageTarget,
  isRemoteUrl,
  stripFrontmatter,
};
