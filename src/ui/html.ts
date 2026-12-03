/** Escape data before interpolation into the small, static UI templates. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]!);
}

/**
 * The legacy tooltip API accepts HTML. Retain only emphasis and line breaks;
 * never attach remote elements, attributes, URLs, or event handlers to the DOM.
 */
export function tooltipContent(html: string): DocumentFragment {
  const source = document.createElement('template');
  source.innerHTML = html;
  const output = document.createDocumentFragment();

  const append = (from: Node, to: Node): void => {
    if (from.nodeType === Node.TEXT_NODE) {
      to.appendChild(document.createTextNode(from.textContent ?? ''));
      return;
    }
    if (!(from instanceof HTMLElement)) return;
    if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'TEMPLATE'].includes(from.tagName)) return;
    if (from.tagName === 'BR') {
      to.appendChild(document.createElement('br'));
      return;
    }
    if (from.tagName === 'B' || from.tagName === 'STRONG') {
      const bold = document.createElement('b');
      for (const child of from.childNodes) append(child, bold);
      to.appendChild(bold);
      return;
    }
    for (const child of from.childNodes) append(child, to);
  };

  for (const child of source.content.childNodes) append(child, output);
  return output;
}
