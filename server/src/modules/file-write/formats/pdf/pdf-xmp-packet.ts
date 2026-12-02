import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';

import { BOOKORBIT_NS_PREFIX, BOOKORBIT_NS_URI } from '../shared/bookorbit-ns';

/** The prefixes a scan reads properties under, and the namespaces they stand for. */
const NAMESPACES: Record<string, string> = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  dc: 'http://purl.org/dc/elements/1.1/',
  xmp: 'http://ns.adobe.com/xap/1.0/',
  pdf: 'http://ns.adobe.com/pdf/1.3/',
  pdfaid: 'http://www.aiim.org/pdfa/ns/id/',
  [BOOKORBIT_NS_PREFIX]: BOOKORBIT_NS_URI,
};
const WRITTEN_PREFIXES = ['dc', 'xmp', BOOKORBIT_NS_PREFIX];

// XMP packet wrapper is required by the XMP spec - many readers (Calibre, Adobe) silently
// ignore XMP that lacks the <?xpacket?> processing instructions. The U+FEFF BOM in the
// begin PI signals UTF-8 encoding; id is the standard fixed identifier.
const PACKET_START = '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n';
const PACKET_END = '\n<?xpacket end="w"?>';
const EMPTY_PACKET = `<x:xmpmeta xmlns:x="adobe:ns:meta/">\n  <rdf:RDF xmlns:rdf="${NAMESPACES.rdf}">\n  </rdf:RDF>\n</x:xmpmeta>`;

/** Editing software can grow a packet to hundreds of megabytes of history. One that size is started over. */
const MAX_PACKET_LENGTH = 8 * 1024 * 1024;

const DESCRIPTION = 'rdf:Description';
const ITEM = 'rdf:li';
const ITEM_INDENT = '\n            ';
const PROPERTY_INDENT = '\n         ';
const DESCRIPTION_INDENT = '\n      ';

// Nothing is decoded on the way in or encoded on the way out, so whatever is not replaced is
// written back as it was.
const VERBATIM = {
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  preserveOrder: true,
  textNodeName: '#text',
  commentPropName: '#comment',
  cdataPropName: '#cdata',
  processEntities: false,
} as const;
const parser = new XMLParser({ ...VERBATIM, trimValues: false, parseTagValue: false });
const builder = new XMLBuilder({ ...VERBATIM, suppressEmptyNode: true });

type OrderedNode = Record<string, unknown>;
type Container = 'rdf:Alt' | 'rdf:Bag' | 'rdf:Seq';

interface Property {
  description: OrderedNode;
  node: OrderedNode;
}

/** The XMP packet of a PDF, open for changing single properties. Everything else in it stays. */
export class XmpPacket {
  private constructor(
    private readonly head: string,
    private readonly rdf: OrderedNode,
    private readonly tail: string,
  ) {}

  /** Null when the packet is damaged beyond what a scan could read, or far too large. */
  static parse(packetXml: string): XmpPacket | null {
    if (packetXml.length > MAX_PACKET_LENGTH) return null;
    const start = packetXml.search(/<rdf:RDF[\s>]/);
    const end = packetXml.lastIndexOf('</rdf:RDF>') + '</rdf:RDF>'.length;
    if (start === -1 || end <= start) return null;

    // A lone ampersand is the usual fault in a hand-made packet.
    const body = packetXml.slice(start, end).replace(/&(?!#\d+;|#x[\da-f]+;|[a-z]+;)/gi, '&amp;');
    try {
      if (XMLValidator.validate(body) !== true) return null;
      const rdf = (parser.parse(body) as OrderedNode[])[0];
      if (!rdf || tagOf(rdf) !== 'rdf:RDF') return null;
      // Acrobat 5 and older call the wrapper x:xapmeta, which a scan does not know. An XML declaration
      // may only open a document, and neither the encoding nor the length it was written with still holds.
      const modernize = (xml: string) =>
        xml
          .replace(/<\?xml\s[^>]*\?>\s*/g, '')
          .replace(/(<\?xpacket[^>]*?)\s+(?:bytes|encoding)\s*=\s*(["'])[^"']*\2/g, '$1')
          .replace(/x:xapmeta/g, 'x:xmpmeta');
      return new XmpPacket(modernize(packetXml.slice(0, start)), rdf, modernize(packetXml.slice(end)));
    } catch {
      return null;
    }
  }

  static create(): XmpPacket {
    return XmpPacket.parse(EMPTY_PACKET)!;
  }

  toString(): string {
    escapeAttributeQuotes(this.rdf);
    const packet = `${this.head}${String(builder.build([this.rdf]))}${this.tail}`;
    return packet.includes('<?xpacket') ? packet : `${PACKET_START}${packet}${PACKET_END}`;
  }

  /** The text of a simple property, whether it is written as an element or as an attribute. */
  text(property: string): string | null {
    const [first] = this.find(property);
    if (first) return textOf(first.node);
    const [attribute] = this.findAttributes(property);
    return attribute ? unescapeXml(String(attribute.attrs[attribute.name])).trim() : null;
  }

  has(property: string): boolean {
    return this.find(property).length > 0;
  }

  /**
   * Gives a property one value. Of a list, only the first item is replaced: a scan takes that one, so
   * the others are not BookOrbit's. The translations of a replaced text no longer match it and go.
   */
  setText(property: string, value: string): void {
    const first = this.takeFirst(property);
    const container = first && containerOf(first.node);
    if (!first || !container) {
      this.put(property, first, [{ '#text': escapeXml(value) }]);
      return;
    }

    const [name, node] = container;
    const items = childrenOf(node).filter((child) => tagOf(child) === ITEM);
    node[name] =
      name === 'rdf:Alt'
        ? layOut([makeItem(value, { '@_xml:lang': 'x-default' })])
        : layOut([makeItem(value), ...items.slice(1).filter((item) => textOf(item) !== value)]);
  }

  /** Gives a property a list of values. `current` is what a scan reads from it: an item that stays keeps its element. */
  setList(property: string, values: string[], current: string[], defaultContainer: Container): void {
    const first = this.takeFirst(property);
    const container = first && containerOf(first.node);
    const items = container ? childrenOf(container[1]).filter((child) => tagOf(child) === ITEM && textOf(child) !== '') : [];
    const reusable = items.length === current.length ? new Map(current.map((value, index) => [value, items[index]])) : new Map<string, OrderedNode>();
    const list = layOut(values.map((value) => reusable.get(value) ?? makeItem(value)));

    if (container) container[1][container[0]] = list;
    else this.put(property, first, [{ '#text': ITEM_INDENT }, { [defaultContainer]: list }, { '#text': PROPERTY_INDENT }]);
  }

  /** Changes a simple property in the form the packet already has it in. */
  updateText(property: string, value: string): void {
    const [first] = this.find(property);
    const [attribute] = this.findAttributes(property);
    if (first) first.node[tagOf(first.node)] = [{ '#text': escapeXml(value) }];
    else if (attribute) attribute.attrs[attribute.name] = escapeXml(value);
    else this.put(property, null, [{ '#text': escapeXml(value) }]);
  }

  remove(property: string): void {
    for (const { description, node } of this.find(property)) removeChild(description, node);
  }

  private get descriptions(): OrderedNode[] {
    return childrenOf(this.rdf).filter((node) => tagOf(node) === DESCRIPTION);
  }

  // A packet may bind a namespace to another prefix: older Adobe software writes xap: for xmp:. One
  // that declares no binding at all means the usual one.
  private namespaceOf(prefix: string, ...scopes: OrderedNode[]): string | undefined {
    const declared = [...scopes, this.rdf].map((node) => attrsOf(node)[`@_xmlns:${prefix}`]).find((uri) => typeof uri === 'string');
    return declared ?? this.outerNamespaces.get(prefix) ?? NAMESPACES[prefix];
  }

  private get outerNamespaces(): Map<string, string> {
    return new Map([...this.head.matchAll(/xmlns:([\w.-]+)\s*=\s*["']([^"']*)["']/g)].map((match) => [match[1], match[2]]));
  }

  private find(property: string): Property[] {
    const [prefix, name] = property.split(':');
    return this.descriptions.flatMap((description) =>
      childrenOf(description)
        .filter((node) => {
          const [nodePrefix, nodeName] = tagOf(node).split(':');
          return nodeName === name && this.namespaceOf(nodePrefix, node, description) === NAMESPACES[prefix];
        })
        .map((node) => ({ description, node })),
    );
  }

  private findAttributes(property: string): { attrs: Record<string, unknown>; name: string }[] {
    const [prefix, name] = property.split(':');
    return this.descriptions.flatMap((description) => {
      const attrs = attrsOf(description);
      return Object.keys(attrs)
        .filter((key) => {
          const [attrPrefix, attrName] = key.slice(2).split(':');
          return attrName === name && this.namespaceOf(attrPrefix, description) === NAMESPACES[prefix];
        })
        .map((key) => ({ attrs, name: key }));
    });
  }

  /** The element of a property, after removing every other place the packet has it in. */
  private takeFirst(property: string): Property | null {
    const [first, ...others] = this.find(property);
    for (const { description, node } of others) removeChild(description, node);
    for (const { attrs, name } of this.findAttributes(property)) delete attrs[name];
    if (first && tagOf(first.node) !== property) this.rename(first, property);
    return first ?? null;
  }

  private rename({ description, node }: Property, property: string): void {
    const children = childrenOf(node);
    delete node[tagOf(node)];
    node[property] = children;
    this.bind(property, node, description);
  }

  private bind(property: string, node: OrderedNode, description: OrderedNode): void {
    const [prefix] = property.split(':');
    if (this.namespaceOf(prefix, node, description) !== NAMESPACES[prefix]) {
      node[':@'] = { ...attrsOf(node), [`@_xmlns:${prefix}`]: NAMESPACES[prefix] };
    }
  }

  private put(property: string, existing: Property | null, children: OrderedNode[]): void {
    const node: OrderedNode = { [property]: children };
    if (existing) {
      const siblings = childrenOf(existing.description);
      siblings[siblings.indexOf(existing.node)] = node;
      this.bind(property, node, existing.description);
      return;
    }
    appendChild(this.ownDescription(), node, PROPERTY_INDENT);
  }

  /** The description new properties go into. Any one that binds all the prefixes BookOrbit writes will do. */
  private ownDescription(): OrderedNode {
    const isBound = (description: OrderedNode) => (prefix: string) =>
      Object.hasOwn(attrsOf(description), `@_xmlns:${prefix}`) && attrsOf(description)[`@_xmlns:${prefix}`] === NAMESPACES[prefix];
    const existing = this.descriptions.find((description) => WRITTEN_PREFIXES.every(isBound(description)));
    if (existing) return existing;

    // All descriptions of a packet have to be about the same thing.
    const about = this.descriptions.map((description) => attrsOf(description)['@_rdf:about'] ?? attrsOf(description)['@_about']).find(Boolean) ?? '';
    const created: OrderedNode = {
      [DESCRIPTION]: [{ '#text': DESCRIPTION_INDENT }],
      ':@': { '@_rdf:about': about, ...Object.fromEntries(WRITTEN_PREFIXES.map((prefix) => [`@_xmlns:${prefix}`, NAMESPACES[prefix]])) },
    };
    appendChild(this.rdf, created, DESCRIPTION_INDENT);
    return created;
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/(?![\t\n\r])\p{Cc}/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescapeXml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name]);
}

function tagOf(node: OrderedNode): string {
  return Object.keys(node).find((key) => key !== ':@') ?? '';
}

function attrsOf(node: OrderedNode): Record<string, unknown> {
  return (node[':@'] as Record<string, unknown>) ?? {};
}

function childrenOf(node: OrderedNode): OrderedNode[] {
  const children = node[tagOf(node)];
  return Array.isArray(children) ? (children as OrderedNode[]) : [];
}

function textOf(node: OrderedNode): string {
  return childrenOf(node)
    .map((child) => ('#cdata' in child ? childrenOf(child).map(ownText).join('') : unescapeXml(ownText(child))))
    .join('')
    .trim();
}

function ownText(node: OrderedNode): string {
  return typeof node['#text'] === 'string' ? node['#text'] : '';
}

function containerOf(node: OrderedNode): [Container, OrderedNode] | null {
  for (const child of childrenOf(node)) {
    const tag = tagOf(child);
    if (tag === 'rdf:Alt' || tag === 'rdf:Bag' || tag === 'rdf:Seq') return [tag, child];
  }
  return null;
}

function makeItem(value: string, attrs: Record<string, string> = {}): OrderedNode {
  const item: OrderedNode = { [ITEM]: [{ '#text': escapeXml(value) }] };
  if (Object.keys(attrs).length > 0) item[':@'] = attrs;
  return item;
}

function layOut(items: OrderedNode[]): OrderedNode[] {
  return [...items.flatMap((item) => [{ '#text': ITEM_INDENT }, item]), { '#text': PROPERTY_INDENT }];
}

function isBlank(node: OrderedNode | undefined): boolean {
  return node !== undefined && '#text' in node && ownText(node).trim() === '';
}

function appendChild(parent: OrderedNode, node: OrderedNode, indent: string): void {
  const children = childrenOf(parent);
  const index = isBlank(children.at(-1)) ? children.length - 1 : children.length;
  children.splice(index, 0, { '#text': indent }, node);
  parent[tagOf(parent)] = children;
}

function removeChild(parent: OrderedNode, node: OrderedNode): void {
  const children = childrenOf(parent);
  const index = children.indexOf(node);
  if (index === -1) return;
  if (isBlank(children[index - 1])) children.splice(index - 1, 2);
  else children.splice(index, 1);
}

/** The builder puts every attribute in double quotes, whatever the packet used. */
function escapeAttributeQuotes(node: OrderedNode): void {
  const attrs = attrsOf(node);
  for (const [name, value] of Object.entries(attrs)) if (typeof value === 'string') attrs[name] = value.replace(/"/g, '&quot;');
  for (const child of childrenOf(node)) escapeAttributeQuotes(child);
}
