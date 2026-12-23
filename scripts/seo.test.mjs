import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { addProfileSEO, writeSiteSEO } from './seo.mjs';

const host = 'https://www.yqflpt.space';

test('profile metadata uses rendered academic text, not editor fields or private URLs', () => {
  const dom = new JSDOM('<!doctype html><head><meta name="description" content="placeholder"></head>' +
    '<body data-profile-id="dengjie"><h2 id="profile-name">Jie Deng</h2>' +
    '<div id="profile-title">School of Mathematical Sciences,Peking University</div>' +
    '<div id="profile-research"><p>Elliptic PDE (e.g. Complex Monge–Ampère equations), pluripotential theory and Kähler geometry.</p>' +
    '<span hidden>unpublished</span></div><div id="profile-email">mail@example.org</div>' +
    '<div class="portrait-placeholder"><img src="/out/photo.jpg?signature=private"></div></body>');
  const { document } = dom.window;
  const body = document.body.outerHTML;
  const update = () => addProfileSEO(document, 'dengjie', { draft: 'unpublished', email: 'contact@example.org' });
  update();
  const head = document.head.outerHTML;
  update();
  assert.equal(document.head.outerHTML, head);
  assert.equal(document.body.outerHTML, body);
  assert.equal(document.head.querySelectorAll('meta[name="description"]').length, 1);
  assert.equal(document.querySelector('link[rel=canonical]').href, host + '/out/dengjie/');
  assert.equal(document.querySelector('meta[property="og:type"]').content, 'profile');
  assert.match(document.querySelector('meta[name="twitter:description"]').content, /Complex Monge–Ampère equations, pluripotential theory, and Kähler geometry\./);
  assert.doesNotMatch(head, /unpublished|example\.org|signature=|private|placeholder/);
  const data = JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent);
  assert.equal(data['@type'], 'ProfilePage');
  assert.equal(data.mainEntity['@type'], 'Person');
  assert.equal(data.mainEntity.name, 'Jie Deng');
  assert.equal(data.mainEntity.alternateName, '邓杰');
  assert.equal(data.mainEntity.affiliation.name, 'Peking University');
  assert.throws(() => addProfileSEO(document, 'wangboning', {}));
  dom.window.close();
});

test('separate identities, optional metadata and safe JSON-LD round trip', () => {
  const dom = new JSDOM('<!doctype html><head></head><body data-profile-id="wangboning">' +
    '<h2 id="profile-name">Boning Wang</h2><div id="profile-title">to be added</div>' +
    '<div id="profile-research">Topology and &lt;/script&gt;&lt;script&gt;x&lt;/script&gt;</div>' +
    '<div class="portrait-placeholder"><img src="/out/wangboning/photo.jpg"></div></body>');
  addProfileSEO(dom.window.document, 'wangboning', {});
  const result = new JSDOM(dom.serialize());
  const { document } = result.window;
  assert.equal(document.scripts.length, 1);
  const { mainEntity } = JSON.parse(document.scripts[0].textContent);
  assert.equal(mainEntity.alternateName, '王泊宁');
  assert.equal(mainEntity.image, host + '/out/wangboning/photo.jpg');
  assert.equal(mainEntity.url, host + '/out/wangboning/');
  assert.match(mainEntity.description, /Topology/);
  assert.doesNotMatch(document.head.outerHTML, /Peking University|Jie Deng|to be added/);
  result.window.close();
  dom.window.close();
});

test('sitemap is allowlisted, utility pages opt out, and body and redirects survive repeated builds', async t => {
  const base = tmpdir();
  const dir = await mkdtemp(join(base, 'academic-seo-'));
  t.after(async () => {
    assert.equal(dirname(dir), base);
    await rm(dir, { recursive: true, force: true });
  });
  const publicPages = ['out/', 'out/dengjie/', 'out/wangboning/', 'out/tool/'];
  const utilities = ['login/', 'in/', 'in/profile-editor/', 'in/fitness/', 'out/download/'];
  const body = '<body>\r\n<p>Jie &amp; Boning</p><script>let a = 1 < 2;</script>\r\n</body></html>';
  const redirect = '<meta http-equiv="refresh" content="0;url=/out/">';
  const read = path => readFile(join(dir, path), 'utf8');
  const pages = ['', ...publicPages, ...utilities, 'out/unpublished/'];
  for (const path of pages) {
    await mkdir(join(dir, path), { recursive: true });
    const extra = path === '' ? redirect : path === 'in/fitness/' ? '<meta name="robots" content="noindex">' : '';
    await writeFile(join(dir, path, 'index.html'), '<!doctype html><html><head>' + extra + '</head>' + body);
  }
  await writeSiteSEO(dir);
  const readPages = () => Promise.all(pages.map(path => read(path + 'index.html')));
  const first = await readPages();
  await writeSiteSEO(dir);
  assert.deepEqual(await readPages(), first);
  for (const page of first) assert.ok(page.endsWith(body));
  assert.ok(first[0].includes(redirect));
  assert.ok(first[0].includes(host + '/out/'));
  for (const page of ['out/', 'out/tool/']) assert.ok((await read(page + 'index.html')).includes(host + '/' + page));
  for (const page of utilities) {
    const html = await read(page + 'index.html');
    assert.equal(html.match(/name="robots"/g)?.length, 1);
    assert.ok(html.includes('noindex, nofollow'));
  }
  const sitemap = new JSDOM(await read('sitemap.xml'), { contentType: 'application/xml' });
  const urls = Array.from(sitemap.window.document.querySelectorAll('loc'), node => node.textContent);
  assert.deepEqual(urls, publicPages.map(path => host + '/' + path));
  sitemap.window.close();
  assert.ok((await read('robots.txt')).includes('Sitemap: ' + host + '/sitemap.xml'));
});
