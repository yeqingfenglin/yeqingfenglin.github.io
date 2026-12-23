import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const source = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
const [html, content, experience, editor] = await Promise.all([
  'in/profile-editor/index.html', 'out/assets/profile-content.js',
  'in/profile-editor/experience-editor.js', 'in/profile-editor/editor.js'
].map(source));
const flush = () => new Promise(resolve => setImmediate(resolve));
const version = '2026-12-23T12:00:00.000Z';
const newer = '2026-12-23T12:01:00.000Z';

async function fixture(t, id = 'dengjie') {
  const dom = new JSDOM(html, { url: 'https://example.test/in/profile-editor/', runScripts: 'outside-only' });
  const { window } = dom;
  t.after(() => window.close());
  const el = key => window.document.getElementById(key);
  const requests = [];
  const reads = [];
  const state = { publication: 'queued', updatedAt: version };
  const username = [...editor.matchAll(/\['([^']+)', '([^']+)'\]/g)].find(match => match[2] === id)[1];
  const query = {
    select: () => query, eq: () => query,
    single: () => ({ data: { username, role: 'admin', status: 'approved' } })
  };
  const client = {
    auth: { getSession: () => ({ data: { session: { user: { id: 'test' }, access_token: 'mock' } } }) },
    from: () => query,
    functions: { async invoke(_, { body }) {
      requests.push(body);
      if (body.action === 'get-profile-editor') {
        return { data: { profile: { files: [{ key: 'profiles/' + id + '/files/test.pdf', name: 'test.pdf' }] } } };
      }
      if (body.action === 'republish-profile') {
        if (state.retryError) throw new Error('mock failure');
        return { data: { ok: true, publication: state.publication } };
      }
      if (body.action !== 'put-profile') throw new Error('unexpected action');
      if (state.slowSave) await state.slowSave;
      return { data: { ok: true, publication: state.publication, profile: { ...body.profile, updatedAt: state.updatedAt } } };
    } }
  };
  window.structuredClone = structuredClone;
  window.SITE_SUPABASE_CONFIG = { url: 'https://example.test', publishableKey: 'mock' };
  window.supabase = { createClient: () => client };
  window.fetch = async (url, options) => {
    reads.push({ url, options });
    const marker = await state.marker;
    return { ok: Boolean(marker), json: async () => marker };
  };
  let time = 0;
  let counter = 0;
  const timers = new Map();
  window.Date.now = () => time;
  window.setTimeout = (fn, delay) => {
    timers.set(++counter, { fn, at: time + delay });
    return counter;
  };
  window.clearTimeout = timer => timers.delete(timer);
  const advance = async ms => {
    const end = time + ms;
    while (timers.size) {
      const [key, task] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (task.at > end) break;
      timers.delete(key);
      time = task.at;
      task.fn();
      await flush();
    }
    time = end;
  };
  for (const script of [content, experience, editor]) window.eval(script);
  await flush();
  assert.equal(el('editor-main').hidden, false, el('editor-error').textContent);
  const click = async key => { el(key).click(); await flush(); };
  const edit = text => {
    const field = window.document.querySelector('[data-field="researchHtml"]');
    field.textContent = text;
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
    return field;
  };
  return { state, el, requests, reads, advance, edit, save: () => click('save-button'),
    retry: () => click('republish-button'), status: () => el('publication-status').textContent };
}

test('saved, queued, and published are separate, and each marker belongs to its owner', async t => {
  const app = await fixture(t);
  await app.save();
  assert.match(app.el('save-status').textContent, /已保存到 COS/);
  assert.match(app.status(), /排队/);
  assert.equal(app.reads.length, 0);
  const field = app.edit('working copy');
  app.state.marker = { profileId: 'wangboning', updatedAt: newer };
  await app.advance(5000);
  assert.match(app.status(), /排队/);
  const { url, options } = app.reads[0];
  assert.match(url, /^\/out\/dengjie\/published\.json\?v=\d+$/);
  assert.equal(options.cache, 'no-store');
  assert.equal(options.credentials, 'omit');
  app.state.marker = { profileId: 'dengjie', updatedAt: version };
  await app.advance(10000);
  assert.match(app.status(), /版本已上线/);
  assert.match(app.el('save-status').textContent, /尚未保存/);
  assert.equal(field.textContent, 'working copy');
  await app.advance(300000);
  assert.equal(app.reads.length, 2);
});

test('legacy, delayed and unconfigured responses allow retry without another save or changing the draft', async t => {
  const app = await fixture(t, 'wangboning');
  const file = new URL(app.el('link-file-select').options[1].value);
  assert.equal(file.pathname, '/out/download/');
  assert.equal(file.searchParams.get('key'), 'profiles/wangboning/files/test.pdf');
  app.state.publication = undefined;
  await app.save();
  assert.match(app.status(), /未确认/);
  const field = app.edit('unsaved');
  for (const publication of ['delayed', 'unconfigured']) {
    app.state.publication = publication;
    await app.retry();
    assert.equal(app.el('republish-button').hidden, false);
  }
  app.state.retryError = true;
  await app.retry();
  assert.match(app.status(), /失败/);
  app.state.retryError = false;
  app.state.publication = 'queued';
  await app.retry();
  assert.deepEqual({ ...app.requests.at(-1) }, { action: 'republish-profile', profileId: 'wangboning' });
  assert.equal(app.requests.filter(r => r.action === 'put-profile').length, 1);
  app.state.marker = { profileId: 'wangboning', updatedAt: newer };
  await app.advance(5000);
  assert.match(app.status(), /更新版本/);
  assert.equal(field.textContent, 'unsaved');
});

test('a slow save and responses from previous checks cannot overwrite newer edits or a later save', async t => {
  const app = await fixture(t);
  const hold = Promise.withResolvers();
  app.state.slowSave = hold.promise;
  await app.save();
  const field = app.edit('edited during the save');
  hold.resolve();
  await flush();
  assert.equal(field.textContent, 'edited during the save');
  assert.match(app.el('save-status').textContent, /尚未保存/);
  const old = Promise.withResolvers();
  app.state.marker = old.promise;
  await app.advance(5000);
  app.state.updatedAt = newer;
  await app.save();
  assert.equal(app.reads[0].options.signal.aborted, true);
  const previous = { profileId: 'dengjie', updatedAt: version };
  old.resolve(previous);
  await flush();
  assert.match(app.status(), /排队/);
  app.state.marker = previous;
  await app.advance(180000);
  assert.match(app.status(), /尚未确认/);
  assert.equal(app.el('republish-button').hidden, false);
  const count = app.reads.length;
  assert.ok(count > 2 && count < 12);
  await app.advance(600000);
  assert.equal(app.reads.length, count);
});
