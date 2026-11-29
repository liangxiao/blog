import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { readMediaConfig, uploadMedia } from './media.mjs';
import wechatRender from '../integrations/obsidian-blog-publisher/src/wechat-render.js';

const { extractImages } = wechatRender;

const ALLOWED_EXTS = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};

function within(base, file) {
  const rel = path.relative(base, file);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function allFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.name.startsWith('.') ? [] : e.isDirectory() ? allFiles(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []
  );
}

export function resolveLocalImages(vault, source, { includeCover = false } = {}) {
  vault = fs.realpathSync(vault);
  source = fs.realpathSync(source);
  if (!within(vault, source) || !source.endsWith('.md')) {
    throw new Error('只能处理当前知识库中的 Markdown 文章。');
  }
  const markdown = fs.readFileSync(source, 'utf8');
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const frontmatter = {};
  if (match) {
    const doc = parseDocument(match[1]);
    if (!doc.errors.length && doc.get('heroImage')) {
      frontmatter.heroImage = String(doc.get('heroImage'));
    }
  }

  const refs = extractImages(markdown, frontmatter, { includeCover });
  const localFiles = new Map();
  let index;

  for (const ref of refs) {
    if (ref.remote) continue;
    let target = ref.target;
    try { target = decodeURIComponent(target); } catch { /* keep raw */ }
    const direct = [path.resolve(path.dirname(source), target), path.resolve(vault, target)];
    let found = direct.find(f => within(vault, f) && fs.existsSync(f) && fs.statSync(f).isFile());
    if (!found) {
      index ??= allFiles(vault);
      const matches = index.filter(f => path.relative(vault, f) === target || path.basename(f) === target);
      if (matches.length !== 1) {
        throw new Error(`找不到图片或存在同名图片：${ref.target}`);
      }
      found = matches[0];
    }
    found = fs.realpathSync(found);
    if (!within(vault, found)) throw new Error(`图片不能指向知识库外：${ref.target}`);
    const ext = path.extname(found).toLowerCase();
    if (!ALLOWED_EXTS[ext]) throw new Error(`不支持的图片格式：${ref.target}`);
    const data = fs.readFileSync(found);
    if (data.length > 20 * 1024 * 1024) throw new Error(`图片超过 20MB，无法上传：${ref.target}`);
    localFiles.set(ref.target, { file: found, ext, data });
  }

  return localFiles;
}

// WeChat Official Account editor reliably fetches JPG/PNG/GIF on paste; avoid WebP/AVIF.
export async function optimizeForWechat(localFiles) {
  const prepared = new Map();
  let sharpMod = null;
  const getSharp = async () => (sharpMod ??= (await import('sharp')).default);

  for (const [ref, item] of localFiles) {
    const { ext, data } = item;
    if (ext === '.gif' || ext === '.svg') {
      prepared.set(ref, { data, ext, contentType: ALLOWED_EXTS[ext] });
      continue;
    }
    const sharp = await getSharp();
    const metadata = await sharp(data, { animated: true }).metadata();
    if ((metadata.pages || 1) > 1) {
      prepared.set(ref, { data, ext, contentType: ALLOWED_EXTS[ext] });
      continue;
    }
    const pipeline = sharp(data).rotate().resize({ width: 1600, withoutEnlargement: true });
    if (ext === '.png') {
      const out = await pipeline.png({ compressionLevel: 8 }).toBuffer();
      const chosen = out.length < data.length ? out : data;
      prepared.set(ref, { data: chosen, ext: '.png', contentType: 'image/png' });
    } else {
      const out = await pipeline.jpeg({ quality: 88, mozjpeg: true }).toBuffer();
      const chosen = (ext === '.jpg' || ext === '.jpeg') && out.length >= data.length ? data : out;
      prepared.set(ref, { data: chosen, ext: '.jpg', contentType: 'image/jpeg' });
    }
  }
  return prepared;
}

export async function uploadWechatImages(vault, source, { includeCover = false, config, fetcher, put } = {}) {
  const localFiles = resolveLocalImages(vault, source, { includeCover });
  if (!localFiles.size) {
    return { ok: true, urls: {}, total: 0, uploaded: 0, skipped: 0 };
  }
  const mediaConfig = config || readMediaConfig();
  if (!mediaConfig) {
    throw new Error('图床尚未启用，无法将本地图片转为公网链接。请先在博客设置中配置 R2 图床。');
  }
  const prepared = await optimizeForWechat(localFiles);
  const uploads = new Map();
  const urls = {};

  for (const [ref, item] of prepared) {
    const hash = crypto.createHash('sha256').update(item.data).digest('hex');
    const key = `blog/${hash}${item.ext}`;
    const url = `${mediaConfig.publicBaseUrl}/${key}`;
    urls[ref] = url;
    if (!uploads.has(key)) {
      uploads.set(key, { key, url, data: item.data, contentType: item.contentType });
    }
  }

  const summary = await uploadMedia(uploads, mediaConfig, { fetcher, put });
  return { ok: true, urls, ...summary };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const includeCover = args.includes('--cover');
  const positional = args.filter(a => !a.startsWith('--'));
  const [vault, source] = positional;
  (async () => {
    try {
      if (!vault || !source) throw new Error('用法：node scripts/wechat-media.mjs VAULT ARTICLE [--cover]');
      const result = await uploadWechatImages(vault, source, { includeCover });
      console.log(JSON.stringify(result));
    } catch (error) {
      console.log(JSON.stringify({ ok: false, error: error.message || String(error) }));
      process.exitCode = 1;
    }
  })();
}
