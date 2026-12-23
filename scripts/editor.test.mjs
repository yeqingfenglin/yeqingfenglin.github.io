import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const source = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
const [html, content, experience, sections, editor] = await Promise.all([
  'in/profile-editor/index.html', 'out/assets/profile-content.js',
  'in/profile-editor/experience-editor.js', 'in/profile-editor/section-editor.js', 'in/profile-editor/editor.js'
].map(source));
const flush = () => new Promise(resolve => setImmediate(resolve));
const version = '2026-12-23T12:00:00.000Z';
const newer = '2026-12-23T12:01:00.000Z';

async function fixture(t, id = 'dengjie', initial = {}) {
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
        return { data: { profile: { files: [{ key: 'profiles/' + id + '/files/test.pdf', name: 'test.pdf' }], ...initial } } };
      }
      if (body.action === 'republish-profile') {
        if (state.retryError) throw new Error('mock failure');
        return { data: { ok: true, publication: state.publication } };
      }
      if (body.action !== 'put-profile') throw new Error('unexpected action');
      if (state.slowSave) await state.slowSave;
      const profile = { ...body.profile, updatedAt: state.updatedAt };
      if (state.legacy) delete profile.sections;
      return { data: { ok: true, publication: state.publication, profile } };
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
  for (const script of [content, experience, sections, editor]) window.eval(script);
  await flush();
  assert.equal(el('editor-main').hidden, false, el('editor-error').textContent);
  const click = async key => { el(key).click(); await flush(); };
  const edit = text => {
    const field = window.document.querySelector('[data-field="researchHtml"]');
    field.textContent = text;
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
    return field;
  };
  return { window, state, el, requests, reads, advance, edit, save: () => click('save-button'),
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

const sectionIds = app => [...app.el('profile-sections').children].map(section => section.id);
const action = (app, id, name) => app.el(id).querySelector('[data-section-action="' + name + '"]').click();

for (const [id, aboutHeading] of [['dengjie','Welcome to my academic homepage!'], ['wangboning','About Boning Wang']]) {
  test('About Me links to the editable original heading and introduction for ' + id, async t => {
    const aboutHtml = '<p>First paragraph.</p><p><a href="https://example.org/" target="_blank" rel="noopener noreferrer">Second</a></p>';
    const app = await fixture(t, id, {aboutHeading, aboutHtml});
    const about = app.el('about');
    const [h1, note, lead, controls] = about.children;
    assert.ok(h1.matches('h1[contenteditable="true"]'));
    assert.equal(h1.textContent, aboutHeading);
    assert.ok(note.matches('p.last-updated'));
    assert.ok(lead.matches('.lead[contenteditable="true"]'));
    assert.equal(lead.innerHTML, aboutHtml);
    assert.ok(controls.matches('.section-tools'));
    const link = app.el('section-index').querySelector('a[href="#about"]');
    assert.equal(link.textContent, 'About Me');
    assert.equal(link.title, aboutHeading);
    await app.save();
    const saved = app.requests.at(-1).profile;
    assert.equal(saved.aboutHeading, aboutHeading);
    assert.equal(saved.aboutHtml, aboutHtml);
  });
}

function writeSection(app, section, selector, markup) {
  const field = section.querySelector(selector);
  field.innerHTML = markup;
  field.dispatchEvent(new app.window.Event('input', { bubbles: true }));
  return field;
}

test('new rich sections round trip in navigation order with stable ids, links, and profile versions', async t => {
  const app = await fixture(t, 'dengjie', { updatedAt: version });
  assert.deepEqual(sectionIds(app), ['about','research','publications','education','teaching']);
  action(app, 'research', 'insert');
  const id = sectionIds(app)[2];
  assert.match(id, /^sec-[a-f0-9-]{36}$/);
  const section = app.el(id);
  assert.equal(app.window.document.activeElement, section.querySelector('.editable-text'));
  await app.save();
  assert.match(app.el('save-status').textContent, /请填写栏目标题/);
  assert.equal(app.requests.length, 1);
  writeSection(app, section, '.editable-text', '<em>Notes</em>');
  assert.equal(app.el('section-index').children[2].textContent, 'Notes');
  const link = app.el('link-file-select').options[1].value;
  writeSection(app, section, '.editable-rich', '<p onclick="x()">Edited <a href="' + link + '">PDF</a></p>');
  action(app, id, 'up');
  assert.equal(app.el('section-index').children[1].hash, '#' + id);
  app.el('add-section-button').click();
  const last = app.el('profile-sections').lastElementChild;
  writeSection(app, last, '.editable-text', 'Notes');
  assert.notEqual(last.id, id);
  app.state.updatedAt = newer;
  await app.save();
  const payload = app.requests.at(-1);
  assert.equal(payload.baseUpdatedAt, version);
  assert.equal(payload.profile.sections[1].headingHtml, '<em>Notes</em>');
  assert.match(payload.profile.sections[1].html, /download.*PDF/);
  assert.doesNotMatch(payload.profile.sections[1].html, /onclick/);
  assert.equal(payload.profile.sections.at(-1).html, '');
  const loaded = await fixture(t, 'dengjie', { ...payload.profile, updatedAt: newer });
  assert.deepEqual(sectionIds(loaded), sectionIds(app));
  assert.equal(loaded.el(id).querySelector('.editable-text').innerHTML, '<em>Notes</em>');
  assert.equal(loaded.el(id).querySelector('a').href, link);
  action(loaded, id, 'down');
  await loaded.save();
  assert.equal(loaded.requests.at(-1).baseUpdatedAt, newer);
  assert.equal(loaded.requests.at(-1).profile.sections[2].id, id);
});

test('remove, undo, save, and re-add a built-in table without leaking removed content', async t => {
  const app = await fixture(t, 'wangboning', { educationHtml: '<p>Original</p>' });
  const table = () => app.el('education').querySelector('table');
  const row = table().rows[0];
  row.cells[1].textContent = 'Changed';
  app.window.confirm = () => false;
  action(app, 'education', 'remove');
  assert.ok(sectionIds(app).includes('education'));
  app.window.confirm = () => true;
  action(app, 'education', 'remove');
  assert.equal(app.el('undo-section-button').hidden, false);
  app.el('undo-section-button').click();
  assert.equal(table().rows[0], row);
  assert.equal(sectionIds(app)[3], 'education');
  action(app, 'education', 'remove');
  action(app, 'about', 'remove');
  await app.save();
  const data = app.requests.at(-1).profile;
  assert.deepEqual(sectionIds(app), ['research', 'publications', 'teaching']);
  assert.equal(data.educationHeading, '');
  assert.equal(data.educationHtml, '');
  assert.equal(data.aboutHtml, '');
  assert.equal(data.textFormats.educationHeading, undefined);
  assert.doesNotMatch(JSON.stringify(data), /Changed/);
  assert.equal(app.el('undo-section-button').hidden, true);
  const restore = app.el('restore-section-select');
  restore.value = 'education';
  restore.dispatchEvent(new app.window.Event('change'));
  assert.equal(sectionIds(app).at(-1), 'education');
  assert.equal(table().textContent.trim(), '');
  app.el('education').querySelector('[data-experience-action="add"]').click();
  assert.equal(table().rows.length, 2);
  await app.save();
  assert.equal(app.requests.at(-1).profile.educationHeading, 'Education');
  assert.match(app.requests.at(-1).profile.educationHtml, /experience-table/);
});

test('empty layouts, custom removal, pending edits and unsupported backends retain the draft', async t => {
  const app = await fixture(t, 'dengjie', { sections: [] });
  app.window.confirm = () => true;
  assert.deepEqual(sectionIds(app), []);
  app.el('add-section-button').click();
  const section = app.el('profile-sections').firstElementChild;
  const field = writeSection(app, section, '.editable-text', 'Lectures');
  action(app, section.id, 'remove');
  assert.deepEqual(sectionIds(app), []);
  app.el('undo-section-button').click();
  assert.equal(app.el(section.id), section);
  app.state.legacy = true;
  app.window.console.error = () => {};
  await app.save();
  assert.match(app.el('save-status').textContent, /未确认栏目/);
  assert.equal(app.el(section.id), section);
  app.state.legacy = false;
  const delay = Promise.withResolvers();
  app.state.slowSave = delay.promise;
  await app.save();
  field.textContent = 'Newer draft';
  delay.resolve();
  await flush();
  assert.match(app.el('save-status').textContent, /尚未保存/);
  assert.equal(field.textContent, 'Newer draft');
  app.el('restore-button').click();
  assert.equal(app.el(section.id).querySelector('.editable-text').textContent, 'Lectures');
  action(app, section.id, 'remove');
  await app.save();
  assert.equal(app.requests.at(-1).profile.sections.length, 0);
  assert.deepEqual(sectionIds(app), []);
});

test('the layout limit applies to adding and restoring sections', async t => {
  const initial = Array.from({length: 49}, (_, i) => ({
    id: 'sec-12345678-1234-1234-1234-' + String(i).padStart(12, '0'),
    heading: 'Title ' + i, html: ''
  }));
  const app = await fixture(t, 'wangboning', { sections: initial });
  app.el('add-section-button').click();
  assert.equal(sectionIds(app).length, 50);
  assert.equal(app.el('add-section-button').disabled, true);
  assert.equal(app.el('restore-section-select').disabled, true);
  assert.equal(app.el('profile-sections').querySelector('[data-section-action="insert"]').disabled, true);
  const last = app.el('profile-sections').lastElementChild;
  writeSection(app, last, '.editable-text', 'x'.repeat(161));
  await app.save();
  assert.match(app.el('save-status').textContent, /160/);
  assert.equal(app.requests.length, 1);
});
