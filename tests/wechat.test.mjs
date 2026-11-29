import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import wechatThemes from '../integrations/obsidian-blog-publisher/src/wechat-themes.js';
import wechatRender from '../integrations/obsidian-blog-publisher/src/wechat-render.js';
import { resolveLocalImages, optimizeForWechat, uploadWechatImages } from '../scripts/wechat-media.mjs';

const { createThemes } = wechatThemes;
const { renderWechatHtml, extractImages } = wechatRender;

test('all 5 WeChat themes render inline-styled HTML without <style> tags', () => {
  const sample = `---
title: 测试文章
slug: test-post
---
## 第一节

普通段落，含 **加粗**、*斜体*、~~删除~~、==高亮== 和 \`inline()\`。

> 普通引用段落

> [!tip] 小提示
> 这是一条 Obsidian Callout。

\`\`\`js
function greet(name) {
  return "hello " + name;
}
\`\`\`

- 列表项一
- [x] 已完成任务

| 字段 | 说明 |
| --- | :---: |
| A | 1 |

---

访问 [示例网站](https://example.com/a) 和 [重复链接](https://example.com/a)，以及 [[内部笔记|别名]]。
`;

  const themes = createThemes('#b23a2a');
  assert.equal(themes.length, 5);

  for (const theme of themes) {
    const res = renderWechatHtml({
      markdown: sample,
      frontmatter: { slug: 'test-post' },
      themeId: theme.id,
      accentColor: '#b23a2a',
      fontSize: 17,
      footnotes: true,
      includeFooter: true,
      siteUrl: 'https://old-rookie.pages.dev/',
      siteTitle: '没有终点',
    });
    assert.ok(!res.html.includes('<style'), `${theme.id} should not emit <style>`);
    assert.ok(res.html.includes('font-size:17px;'), `${theme.id} should apply configured body font size`);
    assert.ok(res.html.includes('text-align:justify;'), `${theme.id} should justify body paragraphs`);
    assert.ok(res.html.includes('第一节'), `${theme.id} should include heading`);
    assert.ok(res.html.includes('&nbsp;&nbsp;'), `${theme.id} should preserve code indentation`);
    assert.ok(res.html.includes('小提示'), `${theme.id} should render Obsidian callout`);
    assert.ok(res.html.includes('参考链接'), `${theme.id} should render footnotes section`);
    assert.equal(res.footnoteCount, 1, 'duplicate URLs should share one footnote');
    assert.ok(res.html.includes('别名') && !res.html.includes('[['), 'wikilinks should render cleanly without brackets');
    assert.ok(res.html.includes('https://old-rookie.pages.dev/blog/test-post/'), 'footer should include blog link');
  }
});

test('leading H1 title is stripped from WeChat body by default while H2+ headings remain', () => {
  const md = `---
title: Frontmatter Title
---
# 正文顶部一级标题

第一段正文。

## 二级标题
`;
  const res = renderWechatHtml({ markdown: md, themeId: 'book' });
  assert.ok(!res.html.includes('正文顶部一级标题'), 'leading H1 should be stripped from body');
  assert.ok(res.html.includes('第一段正文'), 'body paragraph should remain');
  assert.ok(res.html.includes('二级标题'), 'H2 heading should remain');
});

test('list items wrap bold prefix and colon content in a single <p> so WeChat does not break lines', () => {
  const md = `1. **跳批次**：让 Agent 自己分批拉取文档汇总。
- **为什么必须分批循环？**\u00A0上下文有限。`;
  const res = renderWechatHtml({ markdown: md, themeId: 'book', fontSize: 18 });
  assert.match(res.html, /<li[^>]*font-size:18px;[^>]*><p[^>]*font-size:18px;[^>]*><strong[^>]*>跳批次<\/strong>：让 Agent 自己分批拉取文档汇总。<\/p><\/li>/);
  assert.ok(!res.html.includes('\u00A0'), 'NBSP should be normalized to a regular space');
});

test('extractImages finds wiki, markdown, and optional heroImage while ignoring code blocks', () => {
  const md = `---
heroImage: assets/cover.jpg
---
正文图 ![[diagram.png|架构图]] 和 ![说明](assets/photo.webp) 和 ![外链](https://cdn.example.com/a.png)

\`\`\`md
![[ignored.png]]
![ignored](assets/ignored.jpg)
\`\`\`
`;
  const withoutCover = extractImages(md, { heroImage: 'assets/cover.jpg' }, { includeCover: false });
  assert.deepEqual(withoutCover.map(r => r.target), ['diagram.png', 'assets/photo.webp', 'https://cdn.example.com/a.png']);

  const withCover = extractImages(md, { heroImage: 'assets/cover.jpg' }, { includeCover: true });
  assert.deepEqual(withCover.map(r => r.target), ['assets/cover.jpg', 'diagram.png', 'assets/photo.webp', 'https://cdn.example.com/a.png']);
});

test('wechat-media resolves local images, converts webp to jpg for WeChat compatibility, and uploads via R2', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-wechat-'));
  try {
    const blogDir = path.join(tmp, 'blog');
    const assetsDir = path.join(blogDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });

    const pngBuf = await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 178, g: 58, b: 42, alpha: 1 } } }).png().toBuffer();
    const webpBuf = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 30, g: 120, b: 200 } } }).webp().toBuffer();

    fs.writeFileSync(path.join(assetsDir, 'shot.png'), pngBuf);
    fs.writeFileSync(path.join(assetsDir, 'cover.webp'), webpBuf);

    const articlePath = path.join(blogDir, 'demo.md');
    fs.writeFileSync(articlePath, `---
title: Demo
heroImage: assets/cover.webp
---
Hello ![[shot.png]]
`);

    const local = resolveLocalImages(tmp, articlePath, { includeCover: true });
    assert.equal(local.size, 2);

    const optimized = await optimizeForWechat(local);
    assert.equal(optimized.get('assets/cover.webp').ext, '.jpg');
    assert.equal(optimized.get('shot.png').ext, '.png');

    const uploadedKeys = [];
    const seen = new Set();
    const res = await uploadWechatImages(tmp, articlePath, {
      includeCover: true,
      config: { enabled: true, accountId: 'a'.repeat(32), bucket: 'demo-bucket', publicBaseUrl: 'https://img.example.com' },
      fetcher: async url => ({ status: seen.has(url) ? 200 : 404, ok: seen.has(url) }),
      put: async asset => { uploadedKeys.push(asset.key); seen.add(asset.url); },
    });

    assert.equal(res.ok, true);
    assert.equal(res.uploaded, 2);
    assert.equal(uploadedKeys.length, 2);
    assert.ok(res.urls['assets/cover.webp'].startsWith('https://img.example.com/blog/'));
    assert.ok(res.urls['assets/cover.webp'].endsWith('.jpg'));
    assert.ok(res.urls['shot.png'].endsWith('.png'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
