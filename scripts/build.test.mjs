import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { JSDOM } from 'jsdom';
import { attachmentKey, planAsset } from './source.mjs';
import { render } from './build.mjs';

function examples(id) {
  const item = (folder, name) => ({
    name, key:'profiles/'+id+'/'+folder+'/'+name, size:8,
    url:'https://example-1234567890.cos.ap-beijing.myqcloud.com/site-content/profiles/'+id+'/'+folder+'/'+encodeURIComponent(name)+'?q-sign-time=temporary'
  });
  const file = item('files','文章-1.pdf');
  const href = 'https://www.yqflpt.space/out/download/?profile='+id+'&key='+encodeURIComponent(file.key);
  const profile = {profileId:id, displayName:'Test name', aboutHtml:'<p>2026.&nbsp; Unchanged &amp; exact.</p>',
    updatedAt:'2026-12-02T01:49:39.326Z', avatar:item('avatar','photo.jpg'),
    files:[file,item('files','unused.pdf')], publicationsHtml:'<a href="'+href.replace('&','&amp;')+'">PDF</a> <a href="https://arxiv.org/abs/2611.41865">arxiv</a>'};
  return {file,href,profile};
}

for (const id of ['dengjie','wangboning']) test('static public rendering and legacy downloads for '+id, async t => {
  const {href,profile,file} = examples(id);
  const {html,assets,downloads} = await render(id,profile);
  assert.equal(assets.length,2);
  assert.doesNotMatch(html + JSON.stringify(downloads), /temporary|supabase|myqcloud|unused\.pdf|\/out\/download\//i);
  const dom = new JSDOM(html);
  t.after(()=>dom.window.close());
  const doc = dom.window.document;
  assert.deepEqual([...doc.querySelectorAll('.section-links a')].map(a => [a.hash, a.textContent]), [
    ['#about', 'About Me'], ['#research', 'Research Interests'], ['#publications', 'Selected Publications'],
    ['#education', 'Education'], ['#teaching', 'Teaching']
  ]);
  assert.equal(doc.querySelector('#profile-about').textContent,'2026.\u00a0 Unchanged & exact.');
  assert.equal(doc.querySelector('#profile-publications a[download]').getAttribute('href'),planAsset(file,id).path);
  assert.equal(doc.querySelector('#profile-publications a:last-child').href,'https://arxiv.org/abs/2611.41865');
  assert.equal(doc.querySelector('img').getAttribute('src'),planAsset(profile.avatar,id,true).path);
  const read = name => readFile(new URL('../out/'+name,import.meta.url),'utf8');
  const legacy = new JSDOM(await read('download/index.html'),{url:href,runScripts:'outside-only'});
  const w = legacy.window;
  t.after(()=>w.close());
  w.TextEncoder=TextEncoder;
  Object.defineProperty(w,'crypto',{value:webcrypto});
  w.fetch = async path=>{
    assert.equal(path,'/out/download/links.json');
    return {ok:true,json:async()=>({[id]:downloads})};
  };
  const clicked = new Promise(resolve=>{
    w.HTMLAnchorElement.prototype.click = function(){resolve([this.pathname,this.download])};
  });
  w.eval(await read('assets/download.js'));
  assert.deepEqual(await clicked,[planAsset(file,id).path,file.name]);
});

test('reject incomplete profiles and unexpected asset paths',async()=>{
  const {file,href,profile}=examples('dengjie');
  assert.throws(()=>attachmentKey(href,'wangboning'));
  assert.throws(()=>planAsset({...file,url:'https://example.com/'},'dengjie'));
  assert.throws(()=>planAsset({...file,key:'profiles/dengjie/files/x.html'},'dengjie'));
  assert.throws(()=>planAsset({...file,size:50_000_000},'dengjie'));
  await assert.rejects(render('dengjie',{...profile,files:[]}), /missing/);
  await assert.rejects(render('dengjie',{...profile,publicationsHtml:'<a href="https://x.supabase.co/private">PDF</a>'}), /Non-static/);
});

const custom = 'sec-7c9dc94c-2b95-4f2d-9788-f6c62a123456';
const other = 'sec-10569998-45dc-4d83-908c-911a9c345678';
const anchors = doc => Array.from(doc.querySelectorAll('.section-links a'), a => [a.hash, a.textContent]);

test('the navigation follows section order, rich headings, and custom downloads', async t => {
  const {profile, file, href} = examples('dengjie');
  profile.aboutHeading = 'Welcome to my academic homepage!';
  profile.sections = [
    {id:'education'},
    {id:custom, heading:'Notes & Talks', headingHtml:'<em>Notes &amp; Talks</em>',
      html:'<p onclick="unsafe()"><a href="'+href+'">Read PDF</a><img src="https://invalid.test/img"></p>'},
    {id:'about'},
    {id:other, heading:'笔记 <Math>', headingHtml:'<i>previous heading</i>', html:'<p>Hello</p>'}
  ];
  profile.researchHtml = 'Retired research topics';
  profile.educationHeading = 'Appointments';
  profile.textFormats = {educationHeading:'<strong>Appointments</strong>'};
  profile.educationHtml = '<table data-time-width="38"><tr><td>2026</td><td>Here</td></tr></table>';
  const {html,assets,downloads} = await render('dengjie', profile);
  assert.doesNotMatch(html, /Retired research topics|previous heading|invalid\.test|unsafe\(\)|2611\.41865/);
  const dom = new JSDOM(html);
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  assert.deepEqual(anchors(doc), [
    ['#education','Appointments'], ['#'+custom,'Notes & Talks'], ['#about','About Me'], ['#'+other,'笔记 <Math>']
  ]);
  assert.equal(doc.querySelector('.section-links a[href="#about"]').title,profile.aboutHeading);
  assert.equal(doc.querySelector('.section-links a *'),null);
  assert.deepEqual([...doc.querySelectorAll('.academic-main > section')].map(s => s.id),profile.sections.map(s => s.id));
  assert.equal(doc.querySelectorAll('h1').length,1);
  assert.equal(doc.querySelector('#education h1 strong').textContent,'Appointments');
  assert.equal(doc.querySelector('#education table').dataset.timeWidth,'38');
  assert.equal(doc.querySelector('#education #profile-updated').textContent.includes('2026'),true);
  assert.equal(doc.querySelector('#'+custom+' h2 em').textContent,'Notes & Talks');
  const asset = planAsset(file,'dengjie');
  assert.equal(doc.querySelector('#'+custom+' [download]').getAttribute('href'),asset.path);
  assert.deepEqual(Object.keys(downloads),[asset.hash]);
  assert.equal(assets.length,2);
  assert.equal(doc.querySelector('.nav-actions a').getAttribute('href'),'/out/');
  assert.ok(doc.querySelector('.nav-actions [data-theme-select]'));
});

test('renaming keeps anchors stable, removal unpublishes downloads, and zero sections is valid', async t => {
  const {profile} = examples('wangboning');
  profile.files = [];
  profile.aboutHeading = 'Biography';
  for (const sections of [[{id:'about'},{id:custom, heading:'New title', html:''}],[]]) {
    const {html,assets,downloads} = await render('wangboning',{...profile,sections});
    const dom = new JSDOM(html);
    t.after(() => dom.window.close());
    const doc = dom.window.document;
    assert.deepEqual(anchors(doc), sections.length ? [['#about','About Me'],['#'+custom,'New title']] : []);
    if (sections.length) assert.equal(doc.querySelector('#profile-about-heading').textContent, 'Biography');
    assert.equal(doc.querySelectorAll('h1').length,1);
    assert.ok(doc.querySelector('#profile-updated'));
    assert.equal(doc.querySelector('.academic-main').children.length,sections.length);
    assert.doesNotMatch(html, /Research Interests|Publications|2611\.41865|education and teaching/);
    assert.equal(assets.length,1);
    assert.equal(Object.keys(downloads).length,0);
  }
});

test('ambiguous or invalid section layouts stop publishing', async () => {
  const {profile} = examples('dengjie');
  const item = {id: custom, heading:'Notes', html:'Some text'};
  for (const sections of [null, {}, [null], [item,item], [{id:'about'},{id:'about'}], [{...item, id:'main'}],
    [{...item, id:'sec-invalid'}], [{...item, heading:' '}], Array(51).fill(item)]) {
    await assert.rejects(render('dengjie',{...profile,sections}), /section/);
  }
});

test('removing an unsupported link still cleans the formatted text inside it', async t => {
  const { profile } = examples('dengjie');
  profile.sections = [{id:custom, heading:'Notes', html:'<a href="relative"><b data-extra="draft">Notes</b></a>'}];
  const { html } = await render('dengjie',profile);
  const dom = new JSDOM(html);
  t.after(() => dom.window.close());
  assert.equal(dom.window.document.querySelector('.section-copy').innerHTML, '<b>Notes</b>');
});
