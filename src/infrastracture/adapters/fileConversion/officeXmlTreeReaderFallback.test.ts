import type { DocxImageMediaSink } from './docxImageMediaSink';
import {
  STUDY_NOTES_HTML,
  studyNotes,
} from '../../../test/fakes/studyNotesDocx';

const NAMESPACES = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
};

const figureSink: DocxImageMediaSink = { write: () => 'figure.png' };

const BILLION_LAUGHS =
  '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">' +
  '<!ENTITY lol1 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">' +
  '<!ENTITY lol2 "&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;">' +
  '<!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">' +
  ']><lolz>&lol3;</lolz>';

const EXTERNAL_ENTITY =
  '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>';

async function settle(read: () => Promise<unknown>) {
  try {
    return { resolved: await read() };
  } catch (error) {
    return { rejected: error instanceof Error ? error.message : error };
  }
}

describe('hostile DTDs', () => {
  it.each([
    ['an external entity', EXTERNAL_ENTITY],
    ['the billion laughs', BILLION_LAUGHS],
  ])(
    'leaves %s to the DOM reader, which refuses it the same way',
    async (_shape, xml) => {
      const reader = await import('./officeXmlTreeReader');

      const withoutDom = await settle(() =>
        reader.readOfficeXmlTree(xml, NAMESPACES)
      );
      const withDom = await settle(() =>
        reader.readOfficeXmlWithMammothDom(xml, NAMESPACES)
      );

      expect(reader.buildOfficeXmlTreeWithoutDom(xml, NAMESPACES)).toBeNull();
      expect(withDom).toHaveProperty('rejected');
      expect(withoutDom).toStrictEqual(withDom);
    }
  );
});

describe('when mammoth no longer has its XML reader where we look', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('node:module', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:module')>();
      const createRequire = (from: string) => {
        const real = actual.createRequire(from);
        const missing = (request: string) => {
          if (request === './xml') {
            throw new Error('Cannot find module ./xml');
          }
          return real(request);
        };
        return Object.assign(missing, { resolve: real.resolve });
      };
      return {
        ...actual,
        createRequire,
        default: { ...actual, createRequire },
      };
    });
  });

  afterEach(() => {
    vi.doUnmock('node:module');
    vi.resetModules();
  });

  it('does not install the reader', async () => {
    const reader = await import('./officeXmlTreeReader');

    expect(reader.readMammothXmlWithoutDom()).toBe(false);
  });

  it('still converts Word files to the same HTML', async () => {
    const { convertDocxToHTML } = await import('./convertDocxToHTML');

    expect(await convertDocxToHTML(studyNotes(), figureSink)).toBe(
      STUDY_NOTES_HTML
    );
  });
});
