import { readFile, writeFile, mkdir, copyFile, readdir, stat, lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { JSDOM } from 'jsdom';
import { ids, origin, readProfile, attachmentKey, planAsset, fetchAsset, TemporarySourceError } from './source.mjs';
import { addProfileSEO, writeSiteSEO } from './seo.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const text = path => readFile(join(root, path), 'utf8');
const profilesPath = id => 'out/' + id + '/';
const privateSource = /(?:\b[a-z0-9-]+\.supabase\.co\b|\.myqcloud\.com\b|q-sign-(?:time|algorithm)|sb_publishable_|sb_secret_|github_pat_|supabase-config\.js|content-config\.js|@supabase\/|public-profile\.js)/i;
const programs = Promise.all([text('out/assets/profile-content.js'),text('scripts/render-profile.js')]);

// Run only the two trusted local programs. Neither user HTML nor page scripts execute.
export async function render(id, profile) {
  if (!ids.includes(id) || profile.profileId !== id) throw new Error('Mismatched profile');
  const dom = new JSDOM(await text(profilesPath(id) + 'index.html'), {
    url: origin + '/' + profilesPath(id), runScripts:'outside-only'
  });
  try {
    for (const program of await programs) dom.window.eval(program);
    const { document } = dom.window;
    dom.window.renderProfile(profile);
    const assets = new Map();
    const downloads = {};
    function include(item, avatar) {
      const asset = planAsset(item, id, avatar);
      assets.set(asset.hash, asset);
      return asset;
    }
    if (profile.avatar) {
      const img = document.querySelector('.portrait-placeholder img');
      if (!img) throw new Error('Missing profile image');
      img.setAttribute('src', include(profile.avatar, true).path);
    }
    for (const link of document.querySelectorAll('main a[href]')) {
      const key = attachmentKey(link.href, id);
      if (!key) continue;
      const file = profile.files.find(f => f.key === key);
      if (!file) throw new Error('An attachment linked from ' + id + ' is missing');
      const {path, hash, name} = include(file, false);
      link.setAttribute('href', path);
      link.setAttribute('download', name);
      downloads[hash] = { path, name };
    }
    addProfileSEO(document, id, profile);
    const html = dom.serialize();
    if (privateSource.test(html + JSON.stringify(downloads)) || html.includes('/out/download/?') ||
        html.includes('Profile content is being prepared')) throw new Error('Non-static content in ' + id);
    // Do not emit a serialized editor object, a catalog of unlinked files, or a signed URL.
    return { html, assets:[...assets.values()], downloads };
  } finally { dom.window.close(); }
}

async function write(dir, path, data) {
  const target = join(dir, path);
  await mkdir(dirname(target), {recursive:true});
  await writeFile(target, data);
}

export async function build(dir) {
  // A fresh staging directory prevents stale public files surviving a removal.
  await mkdir(dir, { recursive:true });
  if ((await readdir(dir)).length) throw new Error('Choose an empty build directory');
  const source = execFileSync('git', ['ls-files','-z'], {cwd:root, encoding:'utf8'}).split('\0');
  const app = /^(?:index\.html|CNAME|(?:supabase|content)-config\.js|(?:login|in)\/[a-zA-Z0-9._/-]+\.(?:html|css|m?js|ttf|txt)|out\/(?:index\.html|tool\/index\.html|tool\/downloads\/training-journal-local\.zip|download\/index\.html|assets\/(?:theme\.js|out\.css|profile-content\.js|download\.js)))$/;
  for (const path of source.filter(path => app.test(path))) {
    if (!(await lstat(join(root, path))).isFile()) throw new Error('Unexpected site file ' + path);
    await mkdir(dirname(join(dir, path)), {recursive:true});
    await copyFile(join(root, path), join(dir, path));
  }
  const pages = await Promise.all(ids.map(readProfile));
  let total = 0;
  const manifest = {};
  for (const profile of pages) {
    const {profileId:id, updatedAt} = profile;
    const {html,assets,downloads} = await render(id,profile);
    for (const item of assets) {
      total += item.size;
      if (total > 925_000_000) throw new Error('Pages capacity exceeded');
      await write(dir, item.path, await fetchAsset(item));
    }
    manifest[id] = downloads;
    await write(dir, profilesPath(id)+'index.html', html);
    await write(dir, profilesPath(id)+'published.json', JSON.stringify({profileId:id, updatedAt}));
    console.log('%s %s: %d public assets', id, updatedAt, assets.length);
  }
  await write(dir, 'out/download/links.json', JSON.stringify(manifest));
  await writeSiteSEO(dir);
  await write(dir,'.nojekyll','');
  const out = join(dir,'out');
  for (const file of await readdir(out, {recursive:true})) {
    if (!/\.(html|css|js|json)$/i.test(file)) continue;
    if (privateSource.test(await readFile(join(out,file),'utf8'))) throw new Error('Backend dependency found in ' + file);
  }
  for (const path of ['login/index.html','in/index.html','in/profile-editor/editor.js','out/tool/downloads/training-journal-local.zip','sitemap.xml','robots.txt']) {
    if (!(await stat(join(dir,path))).size) throw new Error('Missing required asset: ' + path);
  }
  console.log('Built both profiles (%d bytes of attachments and portraits).', total);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await build(process.argv[2] ? resolve(process.argv[2]) : join(root,'dist'));
  } catch (error) {
    if (!(error instanceof TemporarySourceError)) throw error;
    console.error(error.message);
    process.exitCode = 75; // EX_TEMPFAIL: try once more in a clean job.
  }
}
