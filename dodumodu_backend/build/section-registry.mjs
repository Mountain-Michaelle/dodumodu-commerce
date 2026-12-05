import { normalizeStorefront, ORDERABLE_SECTION_IDS } from '../../dodumodu_site/shared/scripts/storefrontSections.js';

const SENTINEL = '<div class="stick-sentinel" data-stick-sentinel aria-hidden="true"></div>';
const marker = (id) => new RegExp(`<!--section:${id}:start-->([\\s\\S]*?)<!--section:${id}:end-->`);

function take(source, id) {
  const match = source.match(marker(id));
  if (!match) throw new Error(`product template is missing section markers for ${id}`);
  return { rest: source.replace(match[0], ''), html: match[1] };
}

function summaryPart(source, id, enabled) {
  const match = source.match(new RegExp(`<!--summary:${id}:start-->([\\s\\S]*?)<!--summary:${id}:end-->`));
  if (!match) throw new Error(`product template is missing summary marker ${id}`);
  return source.replace(match[0], enabled ? match[1] : '');
}

/** Arrange the already-escaped section blocks without reconstructing the page in the browser. */
export function arrangeSections(html, page, escapeHtml, { productName = '' } = {}) {
  const storefront = normalizeStorefront(page?.storefront);
  const enabled = (id) => storefront.sections[id].enabled;

  const mainWrapper = html.match(/<!--main-sections:start-->([\s\S]*?)<!--main-sections:end-->/);
  if (!mainWrapper) throw new Error('product template is missing main-sections markers');
  let main = mainWrapper[1];
  const introWrapper = main.match(/<!--intro:start-->([\s\S]*?)<!--intro:end-->/);
  if (!introWrapper) throw new Error('product template is missing intro markers');
  main = main.replace(introWrapper[0], '');

  const intro = introWrapper[1];
  const gallery = enabled('gallery') ? take(intro, 'gallery').html : '';
  let summary = enabled('summary') ? take(intro, 'summary').html : '';
  if (summary) {
    for (const [part, flag] of [
      ['rating', 'showRating'], ['delivery', 'showDeliveryBadge'],
      ['copy', 'showSummary'], ['trust', 'showTrustBadges'],
    ]) summary = summaryPart(summary, part, storefront.summary[flag]);
  }
  const hiddenTitle = enabled('summary')
    ? ''
    : `<h1 id="product-title" class="visually-hidden">${escapeHtml(productName)}</h1>`;
  const columns = [gallery, summary].filter((value) => value.trim()).length;
  const introHtml = columns
    ? `${hiddenTitle}<div class="product-layout${columns === 1 ? ' product-layout--single' : ''}">${gallery}${summary}</div>`
    : hiddenTitle;

  const blocks = {};
  for (const id of ORDERABLE_SECTION_IDS) {
    if (id === 'gallery' || id === 'summary') continue;
    const extracted = take(main, id);
    main = extracted.rest;
    blocks[id] = enabled(id) ? extracted.html : '';
  }

  const ordered = [...ORDERABLE_SECTION_IDS].sort((a, b) => {
    const difference = storefront.sections[a].order - storefront.sections[b].order;
    return difference || ORDERABLE_SECTION_IDS.indexOf(a) - ORDERABLE_SECTION_IDS.indexOf(b);
  });
  const output = [];
  let introWritten = false;
  let sentinelWritten = false;
  for (const id of ordered) {
    if (id === 'gallery' || id === 'summary') {
      if (!introWritten && introHtml.trim()) {
        // stick.js pins the header once this marker scrolls past: the end of the product intro, which is
        // where Benefits starts by default. Anchoring here (not to #benefits) keeps it working when Benefits
        // is hidden, empty or moved.
        output.push(introHtml, SENTINEL);
        sentinelWritten = true;
      }
      introWritten = true;
      continue;
    }
    if (!blocks[id]?.trim()) continue;
    output.push(blocks[id]);
  }
  // No intro block at all: fall back to the end of the first section so the sticky script still has a target.
  if (!sentinelWritten) output.splice(Math.min(1, output.length), 0, SENTINEL);
  const remainder = main.replace(/<!--[\s\S]*?-->/g, '').trim();
  let result = html.replace(mainWrapper[0], `${remainder}${output.join('\n')}`);

  const footer = take(result, 'footer');
  result = footer.rest.replace(/<!--footer-position-->/, enabled('footer') ? footer.html : '');

  if (!enabled('order')) {
    // No visible link may target a checkout that is not present.
    result = result.replace(/<a\b[^>]*href="#order-form"[^>]*>[\s\S]*?<\/a>/g, '');
    result = result.replace(/<li>\s*<\/li>/g, '');
  }
  return result;
}
