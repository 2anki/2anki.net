import {
  buildOfficeXmlTreeWithoutDom,
  readOfficeXmlTree,
  readOfficeXmlWithMammothDom,
} from './officeXmlTreeReader';

const NAMESPACES = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
};

const DOCTYPES_WITH_NO_ENTITY_IN_USE = [
  ['an external DTD', '<!DOCTYPE a SYSTEM "file:///etc/passwd"><a>hi</a>'],
  [
    'an unused external entity',
    '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>hi</a>',
  ],
];

describe('a DOCTYPE whose entities are never used', () => {
  it.each(DOCTYPES_WITH_NO_ENTITY_IN_USE)(
    'is refused by the reader without a DOM: %s',
    (_shape, xml) => {
      expect(buildOfficeXmlTreeWithoutDom(xml, NAMESPACES)).toBeNull();
    }
  );

  it.each(DOCTYPES_WITH_NO_ENTITY_IN_USE)(
    'is read by the DOM reader, to the same tree: %s',
    async (_shape, xml) => {
      const withDom = await readOfficeXmlWithMammothDom(xml, NAMESPACES);

      expect(await readOfficeXmlTree(xml, NAMESPACES)).toStrictEqual(withDom);
    }
  );
});
