import { createRequire } from 'node:module';

type NamespaceMap = Readonly<Record<string, string>>;

interface MammothXmlText {
  type: 'text';
  value: string;
}

interface MammothXmlElement {
  type: 'element';
  name: string;
  attributes: Record<string, string>;
  children: MammothXmlNode[];
}

type MammothXmlNode = MammothXmlElement | MammothXmlText;

type ReadXmlString = (
  xml: unknown,
  namespaceMap?: NamespaceMap
) => Promise<unknown>;

interface MammothXmlModule {
  readString: ReadXmlString;
  Element: new (
    name: string,
    attributes: Record<string, string>,
    children: MammothXmlNode[]
  ) => MammothXmlElement;
  text: (value: string) => MammothXmlText;
}

interface SaxAttributes {
  length: number;
  getQName(index: number): string;
  getURI(index: number): string | undefined;
  getValue(index: number): string;
}

interface XmlDomParser {
  parseFromString(source: string): unknown;
}

type XmlDomParserConstructor = new (options: {
  domBuilder: object;
  errorHandler: () => void;
}) => XmlDomParser;

class UnusualXml extends Error {}

function refuseUnusualXml(): never {
  throw new UnusualXml('unusual_office_xml');
}

function hasFunction(value: unknown, key: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, key) === 'function'
  );
}

function isMammothXmlModule(value: unknown): value is MammothXmlModule {
  return (
    hasFunction(value, 'readString') &&
    hasFunction(value, 'Element') &&
    hasFunction(value, 'text')
  );
}

function requireFromMammoth(request: string): unknown {
  return createRequire(createRequire(__filename).resolve('mammoth'))(request);
}

function loadMammothInternals() {
  let xml: unknown;
  let xmldom: unknown;
  try {
    xml = requireFromMammoth('./xml');
    xmldom = requireFromMammoth('@xmldom/xmldom');
  } catch {
    return null;
  }
  if (!isMammothXmlModule(xml) || !hasFunction(xmldom, 'DOMParser')) {
    return null;
  }
  const DOMParser: XmlDomParserConstructor = Reflect.get(
    xmldom as object,
    'DOMParser'
  );
  return { xml, DOMParser, readWithDom: xml.readString };
}

const mammothInternals = loadMammothInternals();

if (mammothInternals === null) {
  console.warn(
    '[convertDocxToHTML] mammoth XML internals not found, Word XML is read through the DOM'
  );
}

function localNameOf(qualifiedName: string): string {
  const parts = qualifiedName.split(':');
  return parts.length === 2 ? parts[1] : qualifiedName;
}

class MammothTreeBuilder {
  root: MammothXmlElement | null = null;
  rootQualifiedName = '';
  readonly doc = {
    createTextNode: refuseUnusualXml,
    appendChild: refuseUnusualXml,
  };
  private readonly openElements: MammothXmlElement[] = [];
  private textRunOpen = false;
  private insideCdata = false;

  constructor(
    private readonly xml: MammothXmlModule,
    private readonly namespaceMap: NamespaceMap
  ) {}

  startDocument() {}

  endDocument() {}

  startPrefixMapping() {}

  endPrefixMapping() {}

  startDTD() {
    refuseUnusualXml();
  }

  startElement(
    uri: string | undefined,
    localName: string,
    qualifiedName: string,
    attributes: SaxAttributes
  ) {
    const elementQualifiedName = qualifiedName || localName;
    const converted: Record<string, string> = Object.create(null);
    for (let index = 0; index < attributes.length; index++) {
      converted[
        this.convertName(attributes.getURI(index), attributes.getQName(index))
      ] = attributes.getValue(index);
    }
    const element = new this.xml.Element(
      this.convertName(uri, elementQualifiedName),
      converted,
      []
    );
    const parent = this.currentElement();
    if (parent) {
      parent.children.push(element);
    } else if (this.root === null) {
      this.root = element;
      this.rootQualifiedName = elementQualifiedName;
    } else {
      refuseUnusualXml();
    }
    this.openElements.push(element);
    this.textRunOpen = false;
  }

  endElement() {
    this.openElements.pop();
    this.textRunOpen = false;
  }

  characters(source: string, start: number, length: number) {
    const chars = source.substr(start, length);
    if (chars === '') {
      return;
    }
    const parent = this.currentElement();
    if (parent === undefined) {
      if (this.root === null && /^\s*$/.test(chars)) {
        return;
      }
      refuseUnusualXml();
    }
    if (this.insideCdata) {
      this.textRunOpen = false;
      return;
    }
    const children = parent.children;
    const previous = children[children.length - 1];
    if (this.textRunOpen && previous.type === 'text') {
      previous.value += chars;
    } else {
      children.push(this.xml.text(chars));
      this.textRunOpen = true;
    }
  }

  comment() {
    this.endTextRun();
  }

  processingInstruction() {
    this.endTextRun();
  }

  startCDATA() {
    this.insideCdata = true;
  }

  endCDATA() {
    this.insideCdata = false;
  }

  private currentElement(): MammothXmlElement | undefined {
    return this.openElements[this.openElements.length - 1];
  }

  private endTextRun() {
    if (this.openElements.length > 0) {
      this.textRunOpen = false;
    }
  }

  private convertName(uri: string | undefined, qualifiedName: string) {
    const localName = localNameOf(qualifiedName);
    if (!uri) {
      return localName;
    }
    if (Object.prototype.hasOwnProperty.call(this.namespaceMap, uri)) {
      const prefix = this.namespaceMap[uri];
      return prefix ? `${prefix}:${localName}` : `{${uri}}${localName}`;
    }
    if (uri in this.namespaceMap) {
      refuseUnusualXml();
    }
    return `{${uri}}${localName}`;
  }
}

export function buildOfficeXmlTreeWithoutDom(
  xml: string,
  namespaceMap: NamespaceMap
): MammothXmlElement | null {
  const internals = mammothInternals;
  if (internals === null || xml === '') {
    return null;
  }
  const builder = new MammothTreeBuilder(internals.xml, namespaceMap);
  try {
    new internals.DOMParser({
      domBuilder: builder,
      errorHandler: () => refuseUnusualXml(),
    }).parseFromString(xml);
  } catch {
    return null;
  }
  if (builder.rootQualifiedName === 'parsererror') {
    return null;
  }
  return builder.root;
}

export function readOfficeXmlTree(
  xml: unknown,
  namespaceMap: NamespaceMap = {}
): Promise<unknown> {
  if (mammothInternals === null) {
    return Promise.reject(new Error('mammoth_xml_internals_missing'));
  }
  if (typeof xml === 'string') {
    const tree = buildOfficeXmlTreeWithoutDom(xml, namespaceMap);
    if (tree !== null) {
      return Promise.resolve(tree);
    }
  }
  return mammothInternals.readWithDom(xml, namespaceMap);
}

export function readOfficeXmlWithMammothDom(
  xml: unknown,
  namespaceMap?: NamespaceMap
): Promise<unknown> {
  if (mammothInternals === null) {
    return Promise.reject(new Error('mammoth_xml_internals_missing'));
  }
  return mammothInternals.readWithDom(xml, namespaceMap);
}

export function readMammothXmlWithoutDom(): boolean {
  if (mammothInternals === null) {
    return false;
  }
  mammothInternals.xml.readString = readOfficeXmlTree;
  return true;
}
