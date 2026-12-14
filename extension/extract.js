(() => {
  const copy = document.cloneNode(true);
  copy.querySelectorAll('script:not([type="application/ld+json"]), form, nav, aside, [hidden], [aria-hidden="true"], [contenteditable]').forEach(node => node.remove());
  const article = new Readability(copy, {charThreshold: 200}).parse();
  const fallback = [...document.querySelectorAll('article p, main p')]
    .filter(node => node.getClientRects().length && !node.closest('nav, aside, form, [contenteditable]'))
    .map(p => p.innerText).join(' ');
  const text = (article?.textContent || fallback).replace(/\s+/g, ' ').trim();
  const title = article?.title || document.querySelector('h1')?.innerText || document.title;
  const date = Date.parse(article?.publishedTime || document.querySelector('meta[property="article:published_time"]')?.content);
  const canonical = document.querySelector('link[rel="canonical"]')?.href;
  const url = new URL(location.href);
  if (canonical && new URL(canonical).origin === url.origin) url.href = canonical;
  url.hash = '';
  url.username = url.password = '';
  for (const key of [...url.searchParams.keys()]){
    if (!['id', 'article', 'p'].includes(key)) url.searchParams.delete(key);
  }
  return {url: url.href, title: title.slice(0,500), text: text.slice(0,8000),
    published: Number.isFinite(date) ? new Date(date).toISOString() : null};
})();
