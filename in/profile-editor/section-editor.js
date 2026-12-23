(function () {
  'use strict';

  const list = document.getElementById('profile-sections');
  const inactive = document.getElementById('inactive-sections');
  const index = document.getElementById('section-index');
  const add = document.getElementById('add-section-button');
  const restore = document.getElementById('restore-section-select');
  const undo = document.getElementById('undo-section-button');
  const standard = new Map([...list.children].map(section => [section.id, section]));
  const customId = /^sec-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const limit = 50;
  const removed = [];
  const { sanitizeHtml } = window.ProfileContent;
  const heading = section => section.querySelector('.editable-text');
  const body = section => section.querySelector('.editable-rich');
  const title = section => heading(section).textContent.trim();
  const clone = id => document.getElementById(id).content.firstElementChild.cloneNode(true);

  function prepare(section) {
    const controls = clone('section-tools');
    if (section.id === 'about') section.append(controls);
    else section.prepend(controls);
    heading(section).setAttribute('aria-required', 'true');
    heading(section).dataset.placeholder = '输入标题';
    return section;
  }
  standard.forEach(prepare);

  function customSection({ id, heading: text = '', headingHtml = '', html = '' }) {
    const section = prepare(clone('custom-section'));
    section.id = id;
    const field = heading(section);
    field.innerHTML = sanitizeHtml(headingHtml);
    if (!field.innerHTML || field.textContent.trim() !== text) field.textContent = text;
    body(section).innerHTML = sanitizeHtml(html);
    return section;
  }

  function describe(section, position) {
    const label = title(section) || '未命名栏目';
    const count = '第 ' + (position + 1) + ' 栏';
    const tools = section.querySelector('.section-tools');
    tools.setAttribute('aria-label', count + ' · ' + label);
    tools.querySelector('.section-position').textContent = count;
    heading(section).setAttribute('aria-label', count + '标题');
    body(section).setAttribute('aria-label', label + '正文');
    index.children[position].textContent = section.id === 'about' ? 'About Me' : label;
    index.children[position].title = label;
  }

  function refresh() {
    const sections = [...list.children];
    const full = sections.length >= limit;
    document.getElementById('section-count').textContent = sections.length + ' / ' + limit;
    add.disabled = restore.disabled = undo.disabled = full;
    undo.hidden = !removed.length;
    index.replaceChildren();
    sections.forEach((section, position) => {
      const link = document.createElement('a');
      link.href = '#' + section.id;
      index.append(link);
      describe(section, position);
      section.querySelector('[data-section-action="up"]').disabled = position === 0;
      section.querySelector('[data-section-action="down"]').disabled = position === sections.length - 1;
      section.querySelector('[data-section-action="insert"]').disabled = full;
    });
    restore.replaceChildren(new Option('重新加入原有栏目', ''));
    for (const [id, section] of standard) {
      if (inactive.contains(section)) restore.add(new Option(title(section) || id, id));
    }
    restore.hidden = restore.options.length === 1;
  }

  // Preserve the original DOM nodes and table handlers while moving sections.
  // Only the visible list is included in the publication payload.
  function load(profile, defaults) {
    const sections = profile.sections === undefined
      ? [...standard.keys()].map(id => ({ id })) : profile.sections;
    if (!Array.isArray(sections) || sections.length > limit ||
        new Set(sections.map(item => item?.id)).size !== sections.length ||
        sections.some(item => !standard.has(item?.id) && (!customId.test(item?.id) ||
          typeof item?.heading !== 'string' || typeof item?.html !== 'string'))) {
      throw new Error('栏目数据无法识别，已暂停编辑以保护现有内容。请刷新后重试。');
    }
    removed.length = 0;
    inactive.replaceChildren(...standard.values());
    list.replaceChildren();
    for (const item of sections) list.append(standard.get(item.id) || customSection(item));
    for (const [id, section] of standard) {
      const field = heading(section);
      field.removeAttribute('aria-invalid');
      if (!title(section) || section.parentElement === inactive) field.textContent = defaults[id + 'Heading'];
      if (section.parentElement === inactive) body(section).replaceChildren();
    }
    refresh();
  }

  function reveal(section, target = heading(section)) {
    target.focus({ preventScroll: true });
    section.scrollIntoView?.({ block: 'start' });
  }

  function changed() {
    refresh();
    list.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function insert(section, before = null) {
    if (list.childElementCount >= limit) return;
    list.insertBefore(section, before);
    changed();
    reveal(section);
  }

  function create(before) {
    insert(customSection({ id: 'sec-' + crypto.randomUUID() }), before);
  }

  add.addEventListener('click', () => create(null));
  undo.addEventListener('click', () => {
    const entry = removed.pop();
    if (entry) insert(entry.section, list.children[entry.position] || null);
  });
  restore.addEventListener('change', () => {
    const section = standard.get(restore.value);
    if (!section || !inactive.contains(section)) return;
    const previous = removed.findIndex(entry => entry.section === section);
    if (previous !== -1) removed.splice(previous, 1);
    insert(section);
  });

  list.addEventListener('click', event => {
    const button = event.target.closest('button[data-section-action]');
    if (!button || button.disabled) return;
    const section = button.closest('section');
    const action = button.dataset.sectionAction;
    if (action === 'insert') return create(section.nextElementSibling);
    if (action === 'remove') {
      const label = title(section) || '未命名栏目';
      if (!confirm('删除“' + label + '”及其正文？保存前可撤销，保存后将从公开主页和导航中移除。')) return;
      const next = section.nextElementSibling || section.previousElementSibling;
      removed.push({ section, position: [...list.children].indexOf(section) });
      if (standard.has(section.id)) inactive.append(section);
      else section.remove();
      changed();
      if (next) reveal(next);
      else add.focus();
      return;
    }
    if (action === 'up') section.previousElementSibling.before(section);
    else if (action === 'down') section.nextElementSibling.after(section);
    changed();
    reveal(section, button.disabled ? heading(section) : button);
  });
  list.addEventListener('input', event => {
    const field = event.target.closest('.editable-text');
    if (!field) return;
    const section = field.closest('section');
    field.removeAttribute('aria-invalid');
    describe(section, [...list.children].indexOf(section));
  });
  list.addEventListener('keydown', event => {
    if (event.isComposing || event.key !== 'Enter' || !event.target.closest('.editable-text')) return;
    event.preventDefault();
    const rich = body(event.target.closest('section'));
    (rich.querySelector('td[contenteditable]') || rich).focus();
  });

  function validate() {
    for (const section of list.children) {
      const text = title(section);
      if (text && text.length <= 160) continue;
      heading(section).setAttribute('aria-invalid', 'true');
      reveal(section);
      return text ? '栏目标题不能超过 160 个字符' : '请填写栏目标题，或删除不需要的栏目';
    }
    return '';
  }

  function collect(profile) {
    for (const id of standard.keys()) {
      if (!inactive.contains(standard.get(id))) continue;
      profile[id + 'Heading'] = '';
      profile[id + 'Html'] = '';
      delete profile.textFormats[id + 'Heading'];
    }
    profile.sections = [...list.children].map(section => {
      const id = section.id;
      if (standard.has(id)) return { id };
      return {
        id, heading: title(section),
        headingHtml: sanitizeHtml(heading(section).innerHTML).trim(),
        html: sanitizeHtml(body(section).innerHTML).trim()
      };
    });
  }

  window.SectionEditor = { load, validate, collect };
})();
