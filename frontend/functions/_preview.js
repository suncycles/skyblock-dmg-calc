// Swaps the link-preview tags in index.html for a page's own. Shared by the functions in this folder;
// Pages only routes files that export an onRequest handler, so this one is never a URL.

// HTMLRewriter's setAttribute() escapes the value itself, so no manual HTML-escaping needed here.
class MetaContentRewriter {
  constructor(title, description, url) {
    this.title = title;
    this.description = description;
    this.url = url;
  }
  element(el) {
    const prop = el.getAttribute('property') || el.getAttribute('name');
    if (prop === 'og:title' || prop === 'twitter:title') el.setAttribute('content', this.title);
    else if (prop === 'og:description' || prop === 'twitter:description') el.setAttribute('content', this.description);
    else if (prop === 'og:url') el.setAttribute('content', this.url);
  }
}

export function withPreview(shell, { title, description, url }) {
  return new HTMLRewriter().on('meta', new MetaContentRewriter(title, description, url)).transform(shell);
}
