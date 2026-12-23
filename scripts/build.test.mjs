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
