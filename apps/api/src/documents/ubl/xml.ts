/**
 * A very small XML writer: enough for UBL, readable in tests, and with escaping done in one place.
 * Nodes with undefined/null content are dropped, so optional elements are written as
 * `el('cbc:Note', maybeText)` without if-statements around them.
 */
export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string | null;
}

type Child = XmlNode | null | undefined | false;

export function el(name: string, content?: string | number | null | Child[], attrs: Record<string, string | undefined> = {}): XmlNode | null {
  const cleanAttrs = Object.fromEntries(Object.entries(attrs).filter((e): e is [string, string] => e[1] !== undefined));
  if (Array.isArray(content)) {
    const children = content.filter((c): c is XmlNode => Boolean(c));
    return children.length ? { name, attrs: cleanAttrs, children, text: null } : null;
  }
  if (content === undefined || content === null || content === '') return null;
  return { name, attrs: cleanAttrs, children: [], text: String(content) };
}

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, '&quot;');
}

/** Characters XML 1.0 forbids (control characters other than tab, LF, CR) are removed. */
function clean(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
}

export function serialize(root: XmlNode): string {
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>\n'];
  const write = (n: XmlNode, depth: number) => {
    const pad = '  '.repeat(depth);
    const attrs = Object.entries(n.attrs)
      .map(([k, v]) => ` ${k}="${escapeAttr(clean(v))}"`)
      .join('');
    if (n.text !== null) {
      out.push(`${pad}<${n.name}${attrs}>${escapeText(clean(n.text))}</${n.name}>\n`);
    } else {
      out.push(`${pad}<${n.name}${attrs}>\n`);
      for (const c of n.children) write(c, depth + 1);
      out.push(`${pad}</${n.name}>\n`);
    }
  };
  write(root, 0);
  return out.join('');
}
