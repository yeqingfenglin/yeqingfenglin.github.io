import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export const ids = ['dengjie', 'wangboning'];
export const origin = 'https://www.yqflpt.space';
const hosts = new Set([origin, 'https://yqflpt.space', 'https://yeqingfenglin.github.io']);
const keyHash = text => createHash('sha256').update(text).digest('hex');

// Only transient source failures should request a second runner. Never retry
// a broken link, rejected request or invalid profile as a successful build.
export class TemporarySourceError extends Error {}
class RejectedSourceError extends Error {}

// The profile function reads storage in Beijing. Try two nearby execution
// regions before leaving placement to the service. Never send these headers
// to storage or to a visitor's browser.
const profileRegions = ['ap-northeast-2', 'ap-northeast-1', null];

async function readBytes(url, options, limit, label, regions) {
  // Do not let errors or logs echo a transient download URL.
  let status = 'unavailable';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const region = regions?.[attempt];
      const headers = region ? { ...options.headers, 'x-region': region } : options.headers;
      const signal = AbortSignal.timeout(regions ? 12000 : 75000);
      const result = await fetch(url, { ...options, headers, signal, redirect: 'error' });
      status = result.status;
      if (!result.ok) {
        await result.body?.cancel();
        if (status < 500 && status !== 429 && status !== 408) throw new RejectedSourceError(label + ': HTTP ' + status);
      } else {
        if (Number(result.headers.get('content-length')) > limit) {
          await result.body?.cancel();
          throw new RejectedSourceError(label + ': too large');
        }
        const chunks = [];
        let bytes = 0;
        for await (const chunk of result.body) {
          bytes += chunk.length;
          if (bytes > limit) throw new RejectedSourceError(label + ': too large');
          chunks.push(chunk);
        }
        if (bytes) return Buffer.concat(chunks);
        status = 'empty body';
      }
    } catch (error) {
      if (error instanceof RejectedSourceError) throw error;
      status = error.name === 'TimeoutError' ? 'timeout' : 'network error';
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1200 * (attempt + 1)));
  }
  throw new TemporarySourceError(label + ': ' + status);
}

export async function readProfile(id) {
  if (!ids.includes(id)) throw new Error('Unknown profile');
  const config = await readFile(new URL('../supabase-config.js', import.meta.url), 'utf8');
  const service = config.match(/https:\/\/[a-z0-9]+\.supabase\.co\b/)?.[0];
  const key = config.match(/sb_publishable_[A-Za-z0-9_-]+/)?.[0];
  if (!service || !key) throw new Error('Public service configuration missing');
  const bytes = await readBytes(service + '/functions/v1/cos-content', {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json', Origin: origin, Authorization: 'Bearer ' + key },
    body: JSON.stringify({action:'get-public-profile', profileId:id})
  }, 4 * 1024 * 1024, 'Profile ' + id, profileRegions);
  let body;
  try { body = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Invalid public response'); }
  const p = body.profile;
  if (p?.profileId !== id || !p.displayName?.trim() || !Number.isFinite(Date.parse(p.updatedAt)) ||
      !Array.isArray(p.files) || ['aboutHtml','researchHtml','publicationsHtml','educationHtml','teachingHtml']
        .some(k => typeof p[k] !== 'string')) throw new Error('Missing or incomplete profile ' + id);
  return p;
}

export function attachmentKey(href, id) {
  const url = new URL(href, origin);
  if (!hosts.has(url.origin) || !/^\/out\/download\/?$/.test(url.pathname)) return null;
  const params = url.searchParams;
  const key = params.get('key');
  if (params.getAll('key').length !== 1 || params.getAll('profile').length !== 1 ||
      params.get('profile') !== id || !key?.startsWith('profiles/' + id + '/files/')) {
    throw new Error('Invalid public download link for ' + id);
  }
  return key;
}

export function planAsset(item, id, avatar = false) {
  const folder = avatar ? 'avatar' : 'files';
  const prefix = 'profiles/' + id + '/' + folder + '/';
  const name = item?.key?.slice(prefix.length) || '';
  const ext = name.split('.').at(-1).toLowerCase();
  const allowed = avatar ? /^(png|jpe?g|webp)$/ : /^(pdf|docx?|pptx?|xlsx?|txt|md|csv|zip|png|jpe?g|webp)$/;
  const limit = (avatar ? 10 : 25) * 1024 * 1024;
  if (!ids.includes(id) || !item?.key?.startsWith(prefix) || /[/\\\x00-\x1f]/.test(name) ||
      !allowed.test(ext) || !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > limit) {
    throw new Error('Invalid ' + folder + ' metadata for ' + id);
  }
  let url;
  try { url = new URL(item.url); } catch { throw new Error('Missing public object link'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^[a-z0-9-]+-\d+\.cos\.ap-beijing\.myqcloud\.com$/.test(url.hostname) ||
      decodeURIComponent(url.pathname) !== '/site-content/' + item.key) {
    throw new Error('Unexpected object origin or path for ' + id);
  }
  const hash = keyHash(item.key);
  const path = '/out/' + id + '/' + folder + '/' + hash.slice(0, 24) + '.' + ext;
  return { path, hash, ext, size:item.size, name:String(item.name || name).replace(/[/\\\x00-\x1f]/g,'-'), url };
}

export async function fetchAsset(asset) {
  const data = await readBytes(asset.url, {}, asset.size, 'Attachment ' + asset.path);
  if (data.length !== asset.size) throw new Error('Unexpected attachment size ' + asset.path);
  const head = data.subarray(0, 1024);
  const signatures = {
    pdf: () => head.includes('%PDF-'), jpg: () => head[0] === 255 && head[1] === 216,
    jpeg: () => head[0] === 255 && head[1] === 216,
    png: () => head.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
    webp: () => head.subarray(0,4).toString() === 'RIFF' && head.subarray(8,12).toString() === 'WEBP'
  };
  if (signatures[asset.ext] && !signatures[asset.ext]()) throw new Error('Incorrect attachment type: ' + asset.ext);
  return data;
}
