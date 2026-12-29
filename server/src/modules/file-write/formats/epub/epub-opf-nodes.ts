/** An element as fast-xml-parser returns it with `preserveOrder`: one key for the tag, `:@` for the attributes. */
export type OrderedNode = Record<string, unknown>;

export const DC_NS_URI = 'http://purl.org/dc/elements/1.1/';

export function attr(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === 'string' ? v : '';
}

export function nodeTagName(node: OrderedNode): string {
  return Object.keys(node).find((k) => k !== ':@') ?? '';
}

export function localName(tag: string): string {
  return tag.split(':').at(-1) ?? '';
}

export function getNodeAttrs(node: OrderedNode): Record<string, unknown> {
  return (node[':@'] as Record<string, unknown>) ?? {};
}

export function getChildNodes(node: OrderedNode): OrderedNode[] {
  const children = node[nodeTagName(node)];
  return Array.isArray(children) ? (children as OrderedNode[]) : [];
}

export function getNodeText(node: OrderedNode): string {
  return getChildNodes(node)
    .map((child) => (typeof child['#text'] === 'string' ? child['#text'] : ''))
    .join('')
    .trim();
}

export function setNodeText(node: OrderedNode, text: string): void {
  node[nodeTagName(node)] = [{ '#text': text }];
}

// A file may bind Dublin Core to any prefix, on <package>, <metadata>, or the element itself. A
// literal dc: always counts: older files bind it to a legacy URI or leave it undeclared.
export function isDublinCore(tag: string, scopes: Record<string, unknown>[]): boolean {
  if (tag.startsWith('dc:')) return true;
  const separatorIndex = tag.indexOf(':');
  const declaration = separatorIndex === -1 ? '@_xmlns' : `@_xmlns:${tag.slice(0, separatorIndex)}`;
  const binding = scopes.map((scope) => attr(scope, declaration)).find((uri) => uri !== '');
  return binding === DC_NS_URI;
}

export function makeTextNode(tag: string, text: string, attrs: Record<string, unknown> = {}): OrderedNode {
  const node: OrderedNode = { [tag]: [{ '#text': text }] };
  if (Object.keys(attrs).length > 0) node[':@'] = attrs;
  return node;
}

export function makeEmptyNode(tag: string, attrs: Record<string, unknown> = {}): OrderedNode {
  const node: OrderedNode = { [tag]: [] };
  if (Object.keys(attrs).length > 0) node[':@'] = attrs;
  return node;
}

/** Hands out ids nothing in the package has or refers to, so a new element never takes over another one's refinements. */
export function createIdMinter(packageNodes: OrderedNode[]): (base: string) => string {
  const taken = new Set<string>();
  const collect = (nodes: OrderedNode[]): void => {
    for (const node of nodes) {
      const attrs = getNodeAttrs(node);
      taken.add(attr(attrs, '@_id'));
      taken.add(refinedId(node));
      collect(getChildNodes(node));
    }
  };
  collect(packageNodes);

  return (base) => {
    let id = base;
    for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}-${suffix}`;
    taken.add(id);
    return id;
  };
}

/** The id a meta refines, or an empty string. */
export function refinedId(node: OrderedNode): string {
  return attr(getNodeAttrs(node), '@_refines').replace(/^#/, '');
}
