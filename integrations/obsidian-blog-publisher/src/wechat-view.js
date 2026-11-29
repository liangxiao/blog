'use strict';

const { ItemView, Notice, setIcon, debounce, MarkdownView } = require('obsidian');
const { createThemes } = require('./wechat-themes');
const { renderWechatHtml, extractImages, isRemoteUrl } = require('./wechat-render');
const { frontmatter, imageUrl } = require('./articles');

const WECHAT_VIEW_TYPE = 'blog-wechat-preview';

function writeClipboardHtml(html, plainText) {
  try {
    const electron = require('electron');
    if (electron?.clipboard?.write) {
      electron.clipboard.write({ html, text: plainText || '' });
      return Promise.resolve();
    }
  } catch { /* fallback to Web Clipboard API */ }

  if (typeof ClipboardItem !== 'undefined' && navigator?.clipboard?.write) {
    const item = new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([plainText || ''], { type: 'text/plain' }),
    });
    return navigator.clipboard.write([item]);
  }
  return Promise.reject(new Error('当前环境不支持写入富文本剪贴板'));
}

class WechatPreviewView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.targetFile = null;
    this.copying = false;
    this.requestRender = debounce(() => this.render(), 200, true);
  }

  getViewType() { return WECHAT_VIEW_TYPE; }
  getDisplayText() { return '公众号预览'; }
  getIcon() { return 'smartphone'; }

  get prefs() {
    return this.plugin.wechatPrefs;
  }

  async onOpen() {
    this.containerEl.children[1].addClass('blog-wechat-panel');
    this.syncActiveFile();
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => {
      if (this.syncActiveFile()) this.requestRender();
    }));
    this.registerEvent(this.app.workspace.on('file-open', file => {
      if (file?.extension === 'md') {
        this.targetFile = file;
        this.requestRender();
      }
    }));
    this.registerEvent(this.app.workspace.on('editor-change', (_editor, info) => {
      if (info?.file && (!this.targetFile || info.file.path === this.targetFile.path)) {
        this.targetFile = info.file;
        this.requestRender();
      }
    }));
    this.registerEvent(this.app.metadataCache.on('changed', file => {
      if (this.targetFile && file.path === this.targetFile.path) this.requestRender();
    }));
    this.registerEvent(this.app.vault.on('modify', file => {
      if (this.targetFile && file.path === this.targetFile.path) this.requestRender();
    }));
    this.render();
  }

  setFile(file) {
    if (file?.extension === 'md') {
      this.targetFile = file;
      this.render();
    }
  }

  syncActiveFile() {
    const active = this.app.workspace.getActiveFile();
    if (active?.extension === 'md') {
      const changed = !this.targetFile || this.targetFile.path !== active.path;
      this.targetFile = active;
      return changed;
    }
    return false;
  }

  async readMarkdown(file) {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (activeView?.file?.path === file.path && activeView.editor) {
      return activeView.editor.getValue();
    }
    return this.app.vault.cachedRead(file);
  }

  async savePref(patch) {
    await this.plugin.updateWechatPrefs(patch);
    this.render();
  }

  async render() {
    const root = this.containerEl.children[1];
    const prevScroll = root.querySelector('.blog-wechat-canvas')?.scrollTop || 0;
    root.empty();

    const file = this.targetFile;
    if (!file || !this.app.vault.getAbstractFileByPath(file.path)) {
      const empty = root.createDiv({ cls: 'blog-wechat-empty' });
      empty.createEl('p', { text: '打开任意一篇 Markdown 文章，即可实时预览公众号排版并一键带图复制。', cls: 'blog-muted' });
      return;
    }

    const markdown = await this.readMarkdown(file);
    const fm = frontmatter(this.app, file);
    const title = typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : file.basename;
    const author = this.plugin.siteAuthor || '';
    const pubDate = fm.pubDate ? String(fm.pubDate).slice(0, 10) : '';
    const prefs = this.prefs;
    const themes = createThemes(this.plugin.siteAccent);

    const rendered = renderWechatHtml({
      markdown,
      frontmatter: fm,
      themeId: prefs.theme,
      accentColor: this.plugin.siteAccent,
      fontSize: prefs.fontSize,
      includeCover: prefs.includeCover,
      footnotes: prefs.footnotes,
      includeFooter: prefs.includeFooter,
      siteUrl: this.plugin.siteUrl || '',
      siteTitle: this.plugin.siteTitle || '',
      resolveImage: raw => imageUrl(this.app, raw, file.path),
    });

    const localCount = rendered.imageRefs.filter(r => !r.remote).length;
    const totalImages = rendered.imageRefs.length;

    // 1. Sticky Toolbar
    const toolbar = root.createDiv({ cls: 'blog-wechat-toolbar' });

    const topRow = toolbar.createDiv({ cls: 'blog-wechat-row' });
    const metaInfo = topRow.createDiv({ cls: 'blog-wechat-meta' });
    metaInfo.createSpan({ text: `${rendered.charCount} 字` });
    if (totalImages) metaInfo.createSpan({ text: `· ${totalImages} 图${localCount ? `（含 ${localCount} 本地）` : ''}` });
    if (rendered.footnoteCount) metaInfo.createSpan({ text: `· ${rendered.footnoteCount} 脚注` });

    const copyBtn = topRow.createEl('button', { cls: 'blog-button mod-cta blog-wechat-copy' });
    setIcon(copyBtn.createSpan({ cls: 'blog-button-icon' }), this.copying ? 'loader' : 'copy');
    copyBtn.createSpan({ text: this.copying ? '正在处理图片…' : '一键带图复制' });
    copyBtn.disabled = this.copying;
    copyBtn.addEventListener('click', () => this.copyForWechat(file));

    // Theme selector pills
    const themeBar = toolbar.createDiv({ cls: 'blog-wechat-themes' });
    for (const theme of themes) {
      const btn = themeBar.createEl('button', {
        cls: `blog-wechat-theme-btn${prefs.theme === theme.id ? ' is-active' : ''}`,
      });
      btn.setAttribute('aria-label', theme.desc);
      const swatch = btn.createSpan({ cls: 'blog-wechat-swatch' });
      swatch.style.background = theme.swatch;
      btn.createSpan({ text: theme.name });
      btn.addEventListener('click', () => this.savePref({ theme: theme.id }));
    }

    // Compact option toggles + font size switcher
    const optsBar = toolbar.createDiv({ cls: 'blog-wechat-options' });
    const sizeGroup = optsBar.createDiv({ cls: 'blog-wechat-sizes' });
    sizeGroup.createSpan({ text: '字号', cls: 'blog-wechat-size-label' });
    for (const sz of [15, 16, 17, 18]) {
      const btn = sizeGroup.createEl('button', {
        cls: `blog-wechat-chip${prefs.fontSize === sz ? ' is-on' : ''}`,
        text: `${sz}`,
      });
      btn.setAttribute('aria-label', `正文字号 ${sz}px`);
      btn.addEventListener('click', () => this.savePref({ fontSize: sz }));
    }
    const addToggle = (key, label) => {
      const btn = optsBar.createEl('button', {
        cls: `blog-wechat-chip${prefs[key] ? ' is-on' : ''}`,
        text: label,
      });
      btn.addEventListener('click', () => this.savePref({ [key]: !prefs[key] }));
    };
    addToggle('includeCover', '正文含封面');
    addToggle('footnotes', '外链转脚注');
    addToggle('includeFooter', '文末附博客');
    addToggle('phoneFrame', '手机宽度');

    // 2. Preview Canvas
    const canvas = root.createDiv({ cls: 'blog-wechat-canvas' });
    const frame = canvas.createDiv({ cls: `blog-wechat-paper${prefs.phoneFrame ? ' is-phone' : ''}` });

    // Simulated WeChat article header (preview-only; title has quick copy icon)
    const header = frame.createDiv({ cls: 'blog-wechat-article-head' });
    const titleRow = header.createDiv({ cls: 'blog-wechat-title-row' });
    titleRow.createEl('h1', { text: title, cls: 'blog-wechat-article-title' });
    const copyTitleBtn = titleRow.createEl('button', { cls: 'clickable-icon blog-wechat-title-copy' });
    setIcon(copyTitleBtn, 'copy');
    copyTitleBtn.setAttribute('aria-label', '复制标题');
    copyTitleBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(title);
      new Notice('已复制文章标题');
    });

    const sub = header.createDiv({ cls: 'blog-wechat-article-sub' });
    if (author) sub.createSpan({ text: author, cls: 'blog-wechat-author' });
    if (pubDate) sub.createSpan({ text: pubDate });
    if (fm.description) {
      const descCopy = sub.createEl('button', { cls: 'blog-link-button', text: '复制摘要' });
      descCopy.addEventListener('click', () => {
        navigator.clipboard.writeText(String(fm.description));
        new Notice('已复制文章摘要');
      });
    }

    const bodyHost = frame.createDiv({ cls: 'blog-wechat-article-body' });
    bodyHost.innerHTML = rendered.html;

    if (prevScroll) canvas.scrollTop = prevScroll;
  }

  async copyForWechat(file) {
    if (this.copying) return;
    this.copying = true;
    this.render();
    try {
      await this.plugin.saveEditor(file);
      const markdown = await this.app.vault.read(file);
      const fm = frontmatter(this.app, file);
      const prefs = this.prefs;

      const refs = extractImages(markdown, fm, { includeCover: prefs.includeCover });
      const localRefs = refs.filter(r => !r.remote);
      let urlMap = {};
      let uploadedCount = 0;

      if (localRefs.length) {
        const result = await this.plugin.uploadWechatImages(file, prefs.includeCover);
        urlMap = result.urls || {};
        uploadedCount = result.uploaded || 0;
      }

      const rendered = renderWechatHtml({
        markdown,
        frontmatter: fm,
        themeId: prefs.theme,
        accentColor: this.plugin.siteAccent,
        fontSize: prefs.fontSize,
        includeCover: prefs.includeCover,
        footnotes: prefs.footnotes,
        includeFooter: prefs.includeFooter,
        siteUrl: this.plugin.siteUrl || '',
        siteTitle: this.plugin.siteTitle || '',
        resolveImage: raw => (isRemoteUrl(raw) ? raw : urlMap[raw] || ''),
      });

      await writeClipboardHtml(rendered.html, rendered.plainText);
      const imgNote = refs.length
        ? `（含 ${refs.length} 张图${uploadedCount ? `，新上传 ${uploadedCount} 张` : ''}）`
        : '';
      new Notice(`已复制公众号排版${imgNote}，直接去微信后台 Cmd+V 粘贴即可`, 5000);
    } catch (error) {
      new Notice(`复制失败：${error.message}`, 8000);
    } finally {
      this.copying = false;
      this.render();
    }
  }
}

module.exports = { WechatPreviewView, WECHAT_VIEW_TYPE };
