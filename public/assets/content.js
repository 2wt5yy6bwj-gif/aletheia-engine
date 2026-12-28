/* Shared by the browser reader and the Pages worker. */
const contentPublishing = (() => {
  const templates = ['classic', 'paper', 'essay', 'visual'];
  const escape = value => String(value).replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const imagePath = /^\/assets\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:avif|webp|png|jpe?g)$/i;
  const theme = article => article.series ? 'everyday' :
    article.module === 'psychoanalysis' ? 'psychoanalysis' : article.module === 'club' ? 'club' : 'philosophy';

  function presentation(data, previous, hasAsset) {
    if (!Object.hasOwn(data, 'coverPath') && !Object.hasOwn(data, 'quoteLayout')) return previous || null;
    const src = Object.hasOwn(data, 'coverPath') ? data.coverPath : (previous?.cover?.src ?? '');
    const layout = Object.hasOwn(data, 'quoteLayout') ? data.quoteLayout : (previous?.quoteLayout ?? 'standard');
    if (!['standard', 'wide'].includes(layout) || typeof src !== 'string') {
      throw new Error('请选择有效的封面及引文版式。');
    }
    const result = layout === 'wide' ? { quoteLayout: 'wide' } : {};
    if (src) {
      const alt = data.coverAlt ?? previous?.cover?.alt;
      const credit = data.coverCredit ?? previous?.cover?.credit;
      if (src.length > 240 || !imagePath.test(src) || !hasAsset(src) ||
          [alt, credit].some(value => typeof value !== 'string' || !value.trim() || value.length > 180)) {
        throw new Error('请使用已有的站内图片，并填写替代文字及授权或署名说明。');
      }
      result.cover = { src, alt: alt.trim(), credit: credit.trim() };
    }
    return Object.keys(result).length ? result : null;
  }

  function renderCover(article) {
    const cover = article.presentation?.cover;
    if (!cover || !imagePath.test(cover.src)) return '';
    return `<figure class="publication-cover"><img src="${escape(cover.src)}" alt="${escape(cover.alt)}" decoding="async"><figcaption>${escape(cover.credit)}</figcaption></figure>`;
  }

  function splitSections(body) {
    const sections = [];
    let heading = '';
    let lines = [];
    function addSection() {
      if (lines.length || heading) sections.push({ heading, body: lines.join('\n').trim() });
      lines = [];
    }
    for (const line of body.trim().replace(/\r\n?/g, '\n').split('\n')) {
      if (line.startsWith('## ') && line.slice(3).trim()) {
        addSection();
        heading = line.slice(3).trim();
      } else if (line || lines.length || heading) lines.push(line);
    }
    addSection();
    return sections;
  }

  function parse(sections) {
    return {
      version: 1,
      sections: sections.map(({ heading, body }) => ({
        heading,
        blocks: body.split(/\n(?:[ \t]*\n)+/).filter(part => part.trim()).flatMap(part => {
          const image = /^!\[([^\]\n]*)\]\(([^\s)]+)\)(?:[ \t]+(.+))?$/.exec(part);
          if (image && imagePath.test(image[2])) {
            return { type: 'image', alt: image[1], src: image[2], caption: image[3] || '' };
          }
          const note = /^\[\^([\w-]{1,40})\]:[ \t]+([\s\S]+)$/.exec(part);
          if (note) return { type: 'note', key: note[1], text: note[2] };
          const lines = part.split('\n');
          if (part.startsWith('@ ')) {
            const references = lines.map(line => /^@ ([^|]+)\|[ \t]*([^\s]+)$/.exec(line));
            if (references.every(Boolean)) {
              return references.map(([, label, url]) => ({ type: 'reference', label: label.trim(), url }));
            }
          }
          if (lines.every(line => line.startsWith('> '))) {
            return { type: 'quote', text: lines.map(line => line.slice(2)).join('\n') };
          }
          if (lines.every(line => line.startsWith('- '))) {
            const items = lines.map(line => line.slice(2));
            const entries = items.map(item => {
              const separator = item.indexOf(' | ');
              return separator < 0 ? [] : [item.slice(0, separator).trim(), item.slice(separator + 3).trim()];
            });
            return entries.every(entry => entry.length === 2 && entry.every(Boolean)) ?
              { type: 'glossary', entries } : { type: 'list', items };
          }
          return { type: 'paragraph', text: part };
        }),
      })),
    };
  }

  function referenceURL(value) {
    if (typeof value !== 'string' || !/^https:\/\//i.test(value) || /[\\\s]/.test(value)) return '';
    try {
      const url = new URL(value);
      return !url.username && !url.password ? url.href : '';
    } catch {
      return '';
    }
  }

  function ready(content) {
    const nonempty = v => typeof v === 'string' && v.trim().length > 0;
    const validBlock = b => {
      if (!b || typeof b !== 'object' || Array.isArray(b)) return false;
      switch (b.type) {
        case 'paragraph': case 'quote': return nonempty(b.text);
        case 'list': return Array.isArray(b.items) && b.items.length > 0 && b.items.every(nonempty);
        case 'glossary': return Array.isArray(b.entries) && b.entries.length > 0 && b.entries.every(e => Array.isArray(e) && e.length === 2 && e.every(nonempty));
        case 'note': return /^[\w-]{1,40}$/.test(b.key || '') && nonempty(b.text);
        case 'reference': return nonempty(b.label) && !!referenceURL(b.url);
        case 'image': return typeof b.src === 'string' && imagePath.test(b.src) && typeof b.alt === 'string' && typeof b.caption === 'string';
        default: return false;
      }
    };
    return content?.version === 1 && Array.isArray(content.sections) &&
      content.sections.every(section => section && typeof section.heading === 'string' && Array.isArray(section.blocks) && section.blocks.every(validBlock));
  }

  function render(article, prefix = 'publication', nested = false) {
    const headingTag = nested ? 'h3' : 'h2';
    const { content, sections = [] } = article;
    if (!ready(content)) {
      return `<div class="space-y-8 leading-[1.95] text-obsidian/90 dark:text-neutral-200">${(Array.isArray(sections) ? sections : []).filter(s => s && typeof s.body === 'string').map((section, i) =>
        `<section class="space-y-3">${section.heading ? `<h2 class="font-serifsc text-xl sm:text-2xl font-medium text-obsidian dark:text-white">${escape(section.heading)}</h2>` : ''}
        <p class="${i === 0 ? 'drop-cap' : ''} font-serifsc reading-paragraph">${escape(section.body)}</p></section>`).join('')}</div>`;
    }

    const template = templates.includes(article.template) ? article.template : 'essay';
    const notes = new Map();
    const references = [];
    const headings = [];
    const firstReferences = new Set();
    const noteUses = new Set();
    for (const [index, section] of content.sections.entries()) {
      if (section.heading) headings.push({ title: section.heading, id: `${prefix}-section-${index}` });
      for (const block of section.blocks) {
        if (block?.type === 'note' && /^[\w-]{1,40}$/.test(block.key) && !notes.has(block.key)) {
          notes.set(block.key, { text: block.text, number: notes.size + 1 });
        }
      }
    }

    const jump = (id, label, extra = '') => `<a href="#${id}" data-publication-target="${id}"${extra}>${label}</a>`;
    const inline = value => escape(value).replace(/\[\^([\w-]{1,40})\]/g, (original, key) => {
      const note = notes.get(key);
      if (!note) return original;
      const first = !noteUses.has(key);
      noteUses.add(key);
      const id = first ? ` id="${prefix}-note-ref-${note.number}" tabindex="-1"` : '';
      return `<sup${id}>${jump(`${prefix}-note-${note.number}`, note.number, ` aria-label="注释 ${note.number}"`)}</sup>`;
    });

    const body = content.sections.map((section, index) => {
      const blocks = section.blocks.map(block => {
        switch (block?.type) {
          case 'paragraph': return `<p class="reading-paragraph">${inline(block.text)}</p>`;
          case 'quote': return `<blockquote><p class="reading-paragraph">${inline(block.text)}</p></blockquote>`;
          case 'list': return Array.isArray(block.items) ?
            `<ul>${block.items.map(item => `<li>${inline(item)}</li>`).join('')}</ul>` : '';
          case 'glossary': return Array.isArray(block.entries) ?
            `<dl>${block.entries.map(([term, definition]) => `<dt>${inline(term)}</dt><dd>${inline(definition)}</dd>`).join('')}</dl>` : '';
          case 'image': return imagePath.test(block.src) ?
            `<figure><img src="${escape(block.src)}" alt="${escape(block.alt)}" loading="lazy" decoding="async">${block.caption ? `<figcaption>${escape(block.caption)}</figcaption>` : ''}</figure>` : '';
          case 'reference': {
            const url = referenceURL(block.url);
            const item = url ? `<a href="${escape(url)}" rel="noreferrer">${escape(block.label)}</a>` :
              `${escape(block.label)} · ${escape(block.url)}`;
            if (!firstReferences.has(item)) references.push(item);
            firstReferences.add(item);
            return '';
          }
          default: return '';
        }
      }).join('');
      return `<section>${section.heading ? `<${headingTag} tabindex="-1" id="${prefix}-section-${index}">${escape(section.heading)}</${headingTag}>` : ''}${blocks}</section>`;
    }).join('');

    const toc = headings.length && (headings.length > 1 || template === 'classic' || template === 'paper')
      ? `<details class="publication-toc"><summary>文章目录</summary><nav aria-label="文章目录"><ol>${headings.map(h =>
        `<li>${jump(h.id, escape(h.title))}</li>`).join('')}</ol></nav></details>` : '';
    const footnotes = notes.size ? `<section class="publication-endmatter"><${headingTag}>注释</${headingTag}><ol>${[...notes].map(([key, note]) =>
      `<li tabindex="-1" id="${prefix}-note-${note.number}">${escape(note.text)}${noteUses.has(key) ?
        ' ' + jump(`${prefix}-note-ref-${note.number}`, '返回正文', ` aria-label="返回注释 ${note.number} 的正文位置"`) : ''}</li>`).join('')}</ol></section>` : '';
    const bibliography = references.length ? `<section class="publication-endmatter"><${headingTag}>参考文献</${headingTag}><ul>${references.map(item =>
      `<li>${item}</li>`).join('')}</ul></section>` : '';
    const abstract = template === 'paper' && article.summary ?
      `<section class="publication-abstract"><${headingTag}>摘要</${headingTag}><p>${escape(article.summary)}</p></section>` : '';
    const lead = nested && template === 'visual' && article.summary ?
      `<p class="publication-lead">${escape(article.summary)}</p>` : '';
    const info = article.sourceInfo;
    const provenance = info && [info.originalTitle,info.edition,info.translator,info.sourceRights,info.sourceUrl].some(Boolean)
      ? `<section class="publication-endmatter"><${headingTag}>版本与来源</${headingTag}>
          ${info.originalTitle ? `<p>原作：${escape(info.originalTitle)}</p>` : ''}
          ${info.edition ? `<p>版本：${escape(info.edition)}</p>` : ''}
          ${info.translator ? `<p>翻译或校订：${escape(info.translator)}</p>` : ''}
          ${info.sourceRights ? `<p>权利信息：${escape(info.sourceRights)}</p>` : ''}
          ${referenceURL(info.sourceUrl) ? `<p><a href="${escape(referenceURL(info.sourceUrl))}" rel="noreferrer">阅读来源与授权依据</a></p>` : ''}
        </section>` : '';
    const layout = article.presentation?.quoteLayout === 'wide' ? ' data-quote-layout="wide"' : '';
    return `<div class="publication" data-theme="${theme(article)}" data-template="${template}"${layout}>${nested ? renderCover(article) : ''}${abstract}${lead}${toc}${body}${footnotes}${bibliography}${provenance}</div>`;
  }

  function catalog(article) {
    if (!ready(article.content)) return article;
    const { content, sections, ...entry } = article;
    return { ...entry, contentOnDemand: true };
  }

  function renderPlain(text, className) {
    return `<p${className ? ` class="${escape(className)}"` : ''}>${escape(text)}</p>`;
  }

  function followLink(event) {
    const link = event.target.closest('[data-publication-target]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = document.getElementById(link.dataset.publicationTarget);
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  return { templates, theme, presentation, renderCover, splitSections, parse, ready, render, catalog, renderPlain, followLink };
})();
