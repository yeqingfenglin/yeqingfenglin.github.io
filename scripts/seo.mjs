import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

const origin = 'https://www.yqflpt.space';
const aliases = new Map([['dengjie', '邓杰'], ['wangboning', '王泊宁']]);
const publicPaths = ['/out/', ...Array.from(aliases.keys(), id => '/out/' + id + '/'), '/out/tool/'];

function tag(document, key, value, attributes) {
  const head = document.head;
  const type = key === 'rel' ? 'link' : 'meta';
  let element = head.querySelector(type + '[' + key + '="' + value + '"]');
  if (!element) {
    element = document.createElement(type);
    element.setAttribute(key, value);
    head.appendChild(element);
  }
  for (const [name, content] of Object.entries(attributes)) element.setAttribute(name, content);
}

function describe(document, path, title, description, type = 'website') {
  const url = origin + path;
  document.title = title;
  tag(document, 'rel', 'canonical', { href: url });
  tag(document, 'name', 'description', { content: description });
  for (const [key, content] of Object.entries({ url, type, title, description })) {
    tag(document, 'property', 'og:' + key, { content });
  }
  for (const [key, content] of Object.entries({ card: 'summary', title, description })) {
    tag(document, 'name', 'twitter:' + key, { content });
  }
}

function publicText(document, id) {
  const copy = document.getElementById(id)?.cloneNode(true);
  if (!copy) return '';
  copy.querySelectorAll('[hidden], [aria-hidden="true"], script, style, template').forEach(node => node.remove());
  copy.querySelectorAll('p, li, br, div').forEach(node => node.after(' '));
  const text = copy.textContent.replace(/https?:\/\/\S+|\S+@\S+/gi, '').replace(/\s+/g, ' ').trim();
  return /^(to be added|Research areas, current questions,)/i.test(text) ? '' : text;
}

function researchSummary(research) {
  // Prefer complete research terms to a clipped sentence in a long introduction.
  const topics = research.match(/\b(?:complex Monge[–-]Amp[èe]re equations?|pluripotential theory|K[äa]hler geometry|low(?:er)?[ -]dimensional topology|knot theory|geometric topology)\b/giu);
  const terms = [...new Set(topics)].slice(0, 3);
  if (terms.length > 1) {
    return 'Research interests include ' + new Intl.ListFormat('en').format(terms) + '.';
  }
  const sentence = research.split(/(?<=[.!?。！？])\s+(?=[\p{Lu}\p{Script=Han}])/u)[0];
  if (!sentence) return 'Research, publications, education and teaching.';
  if (sentence.length > 145) return sentence.slice(0, 144).replace(/\s+\S*$/, '') + '…';
  return /[.!?。！？]$/u.test(sentence) ? sentence : sentence + '.';
}

// Only summarize text already shown in the public profile. Do not serialize
// the editor object, contact information, signed asset URLs or raw HTML.
export function addProfileSEO(document, profileId, _profile) {
  const alias = aliases.get(profileId);
  const name = publicText(document, 'profile-name');
  if (!alias || !name || (document.body.dataset.profileId && document.body.dataset.profileId !== profileId)) {
    throw new Error('Missing or inconsistent academic profile identity');
  }
  const path = '/out/' + profileId + '/';
  const url = origin + path;
  const titleLine = publicText(document, 'profile-title');
  const affiliation = titleLine.match(/\bPeking University\b/i)?.[0] || '';
  const research = publicText(document, 'profile-research');
  const fullName = name.includes(alias) ? name : name + ' (' + alias + ')';
  const title = [fullName, 'Academic Homepage', affiliation].filter(Boolean).join(' | ');
  const description = 'Academic profile of ' + fullName + (affiliation ? ' at ' + affiliation : '') + '. ' +
    researchSummary(research);
  describe(document, path, title, description, 'profile');

  const person = { '@type': 'Person', '@id': url + '#person', name, alternateName: alias, url, description };
  if (affiliation) person.affiliation = { '@type': 'CollegeOrUniversity', name: affiliation };
  const image = document.querySelector('.portrait-placeholder img')?.getAttribute('src');
  if (image && /^\/out\/[a-z0-9._/-]+\.(?:jpe?g|png|webp|avif)$/i.test(image) && !image.includes('..')) {
    person.image = origin + image;
    tag(document, 'property', 'og:image', { content: person.image });
    tag(document, 'name', 'twitter:image', { content: person.image });
  }
  const data = { '@context': 'https://schema.org', '@type': 'ProfilePage', url, name: title, mainEntity: person };
  document.head.querySelector('#academic-profile-jsonld')?.remove();
  const script = document.createElement('script');
  script.id = 'academic-profile-jsonld';
  script.type = 'application/ld+json';
  script.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
  document.head.appendChild(script);
}

async function editHead(file, update) {
  const source = await readFile(file, 'utf8');
  const dom = new JSDOM(source, { includeNodeLocations: true });
  try {
    const document = dom.window.document;
    const location = dom.nodeLocation(document.head);
    if (!location?.startTag || !location?.endTag) throw new Error('Expected an explicit head in ' + file);
    update(document);
    // Preserve everything outside the head byte-for-byte, including inline application scripts.
    const html = source.slice(0, location.startTag.endOffset) + document.head.innerHTML +
      source.slice(location.endTag.startOffset);
    if (html !== source) await writeFile(file, html);
  } finally {
    dom.window.close();
  }
}

async function hideUtilities(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) await hideUtilities(file);
    else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
      await editHead(file, document => tag(document, 'name', 'robots', { content: 'noindex, nofollow' }));
    }
  }
}

export async function writeSiteSEO(dir) {
  const landing = document => describe(document, '/out/', 'Jie Deng & Boning Wang | Academic Profiles',
    'Research, publications and teaching of Jie Deng and Boning Wang, with links to their academic homepages and tools.');
  await editHead(join(dir, 'index.html'), landing);
  await editHead(join(dir, 'out', 'index.html'), landing);
  await editHead(join(dir, 'out', 'tool', 'index.html'), document => describe(document, '/out/tool/',
    'Useful Tools | Jie Deng & Boning Wang',
    'Tools from Jie Deng and Boning Wang, including a downloadable training journal for planning and recording workouts.'));
  for (const folder of ['login', 'in', 'out/download']) {
    try {
      await hideUtilities(join(dir, folder));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const urls = [];
  for (const path of publicPaths) {
    try {
      await access(join(dir, path, 'index.html'));
      urls.push('  <url><loc>' + origin + path + '</loc></url>');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  await writeFile(join(dir, 'sitemap.xml'), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls, '</urlset>', ''
  ].join('\n'));
  // Crawlers must be able to read the noindex directives on utility pages.
  await writeFile(join(dir, 'robots.txt'), 'User-agent: *\nAllow: /\n\nSitemap: ' + origin + '/sitemap.xml\n');
}
