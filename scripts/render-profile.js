(function () {
  'use strict';

  const { safeImageUrl, sanitizeHtml } = window.ProfileContent;
  function setText(id, value) {
    const element = document.getElementById(id);
    if (element && typeof value === 'string' && value.trim()) element.textContent = value;
  }

  function renderRichList(element, html) {
    if (element && typeof html === 'string') element.innerHTML = window.ProfileContent.cleanLegacy(/^\s*<li\b/i.test(html) ? `<ul class="academic-list">${html}</ul>` : html);
  }

  function formatText(target, text, html) {
    if (!target || !html) return false;
    const formatted = document.createElement('div');
    formatted.innerHTML = sanitizeHtml(html);
    if (!formatted.innerHTML || formatted.textContent.trim() !== String(text || '').trim()) return false;
    target.replaceChildren(...formatted.childNodes);
    return true;
  }

  const builtins = ['about', 'research', 'publications', 'education', 'teaching'];
  const customId = /^sec-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const greetings = new Set(['Welcome to my academic homepage!', 'About Jie Deng', 'About Boning Wang']);

  function customSection({ id, heading, headingHtml, html }) {
    if (!customId.test(id) || typeof heading !== 'string' || !heading.trim() || typeof html !== 'string') {
      throw new Error('Invalid public section');
    }
    const section = document.createElement('section');
    section.id = id;
    const title = document.createElement('h2');
    title.id = 'profile-' + id + '-heading';
    title.textContent = heading;
    formatText(title, heading, headingHtml);
    const content = document.createElement('div');
    content.className = 'section-copy';
    renderRichList(content, html);
    section.append(title, content);
    return section;
  }

  function changeHeadingLevel(element, level) {
    const title = document.createElement(level);
    title.id = element.id;
    title.className = element.className;
    title.append(...element.childNodes);
    element.replaceWith(title);
    return title;
  }

  // Only the saved, ordered sections may reach either the page or the download
  // manifest. Older profiles have no layout, while [] deliberately removes all.
  function renderSections(profile) {
    const layout = profile.sections === undefined ? builtins.map(id => ({ id })) : profile.sections;
    if (!Array.isArray(layout) || layout.length > 50) throw new Error('Invalid public section list');
    const article = document.querySelector('.academic-main');
    const nav = document.querySelector('.section-links');
    const seen = new Set();
    const ordered = layout.map(item => {
      const id = item?.id;
      if (typeof id !== 'string' || seen.has(id)) throw new Error('Invalid or duplicate public section');
      seen.add(id);
      const section = builtins.includes(id) ? document.getElementById(id) : customSection(item);
      const label = section.querySelector('h1,h2').textContent.replace(/\s+/g, ' ').trim();
      if (!label) throw new Error('Missing public section heading');
      const link = document.createElement('a');
      link.href = '#' + id;
      link.textContent = id === 'about' && greetings.has(label) ? 'About' : label;
      link.title = label;
      nav.append(link);
      return section;
    });
    if (ordered.length === builtins.length && ordered.every((section, i) => section.id === builtins[i])) return;

    // Keep a single primary heading and the update date even without About.
    if (ordered[0]?.id !== 'about') {
      const updated = document.getElementById('profile-updated');
      const firstTitle = ordered.length ? ordered[0].querySelector('h2') : document.getElementById('profile-name');
      changeHeadingLevel(firstTitle, 'h1').after(updated);
      if (seen.has('about')) changeHeadingLevel(document.getElementById('profile-about-heading'), 'h2');
    }
    article.replaceChildren(...ordered);
  }

  function renderProfile(profile) {
    profile = { ...profile };
    for (const field of ['title', 'location', 'email', 'linksHtml']) {
      const probe = document.createElement('div');
      probe.innerHTML = sanitizeHtml(profile[field]);
      const text = probe.textContent.replace(/\u00a0/g, ' ').trim();
      if (!text || /^(?:(?:Location|Email|Academic links|Academic title and affiliation)\s+)?to be added$/i.test(text)) profile[field] = 'to be added';
    }
    setText('profile-name', profile.displayName);
    document.querySelectorAll('[data-profile-name]').forEach(element => {
      if (profile.displayName) element.textContent = profile.displayName;
    });
    const portrait = document.querySelector('.portrait-placeholder');
    if (portrait) {
      const initials = profile.initials || String(profile.displayName || '').split(/\s+/).map(part => part[0] || '').join('').slice(0, 2).toUpperCase();
      const avatarUrl = safeImageUrl(profile.avatar?.url);
      portrait.innerHTML = '';
      portrait.setAttribute('aria-label', avatarUrl ? `Portrait of ${profile.displayName || 'profile owner'}` : `${profile.displayName || 'Profile owner'} initials`);
      const fallback = document.createElement('span');
      fallback.textContent = initials;
      portrait.appendChild(fallback);
      if (avatarUrl) {
        fallback.hidden = true;
        const image = document.createElement('img');
        image.src = avatarUrl;
        image.alt = `Portrait of ${profile.displayName || 'profile owner'}`;
        image.decoding = 'async';
        image.addEventListener('error', () => {
          image.remove();
          fallback.hidden = false;
          portrait.setAttribute('aria-label', `${profile.displayName || 'Profile owner'} initials`);
        }, { once: true });
        portrait.appendChild(image);
      }
    }
    setText('profile-title', profile.title);
    setText('profile-about-heading', profile.aboutHeading);
    setText('profile-research-heading', profile.researchHeading);
    setText('profile-publications-heading', profile.publicationsHeading);
    setText('profile-education-heading', profile.educationHeading);
    setText('profile-teaching-heading', profile.teachingHeading || 'Teaching');
    setText('profile-documents-heading', profile.documentsHeading);
    setText('profile-location', profile.location);
    const email = document.getElementById('profile-email');
    if (email && profile.email) {
      email.innerHTML = '';
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email)) {
        const link = document.createElement('a');
        link.href = `mailto:${profile.email}`;
        link.textContent = profile.email;
        email.appendChild(link);
      } else email.textContent = profile.email;
    }
    const links = document.getElementById('profile-links');
    if (links && profile.linksHtml) links.innerHTML = sanitizeHtml(profile.linksHtml);
    for (const id of builtins) {
      const html = profile[id + 'Html'];
      const table = id === 'education' || id === 'teaching';
      renderRichList(document.getElementById('profile-' + id), table ? window.ProfileContent.experienceTable(html || '') : html);
    }
    const textFields = {
      displayName: 'profile-name', title: 'profile-title', location: 'profile-location', email: 'profile-email',
      aboutHeading: 'profile-about-heading', researchHeading: 'profile-research-heading',
      publicationsHeading: 'profile-publications-heading', educationHeading: 'profile-education-heading',
      teachingHeading: 'profile-teaching-heading'
    };
    for (const [field, id] of Object.entries(textFields)) {
      const target = document.getElementById(id);
      if (!formatText(target, profile[field], profile.textFormats?.[field])) continue;
      if (field === 'email' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email)) {
        const link = document.createElement('a');
        link.href = `mailto:${profile.email}`;
        link.append(...target.childNodes);
        target.append(link);
      }
    }
    if (profile.updatedAt) {
      const updated = new Date(profile.updatedAt);
      if (!Number.isNaN(updated.getTime())) setText('profile-updated', `Last updated: ${updated.toLocaleDateString('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric' })}`);
    }
    renderSections(profile);
  }

  window.renderProfile = renderProfile;
})();
