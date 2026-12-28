import mammoth from 'mammoth';

import {
  preprocessDocxHTML,
  PreprocessDocxOptions,
} from './preprocessDocxHTML';
import { DocxImageMediaSink } from './docxImageMediaSink';
import { readMammothXmlWithoutDom } from './officeXmlTreeReader';
import {
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
  refuseHtmlTooLargeToParse,
} from '../../../lib/parser/htmlTooLargeToParse';
import { refuseOversizedDocx } from './docxArchiveLimits';

const STRIKETHROUGH_TO_TAG_STYLE_MAP = ['strike => del'];

function buildImgElementConverter(mediaSink: DocxImageMediaSink) {
  return mammoth.images.imgElement(async (image) => {
    const bytes = await image.readAsBuffer();
    const fileName = mediaSink.write(bytes, image.contentType);
    return { src: fileName };
  });
}

type MammothOptions = Parameters<typeof mammoth.convertToHtml>[1];

async function convertWithMammoth(
  contents: Buffer,
  options: MammothOptions,
  preprocessOptions: PreprocessDocxOptions
): Promise<string> {
  let result;
  readMammothXmlWithoutDom();
  try {
    result = await mammoth.convertToHtml({ buffer: contents }, options);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`docx_parse_failed: ${msg}`);
  }
  refuseHtmlTooLargeToParse(result.value);
  try {
    return preprocessDocxHTML(result.value, preprocessOptions);
  } catch (err) {
    if (isHtmlNestedTooDeeplyError(err) || isHtmlTooLargeToParseError(err)) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`docx_parse_failed: ${msg}`);
  }
}

export async function convertDocxToHTML(
  contents: Buffer,
  mediaSink?: DocxImageMediaSink,
  preprocessOptions: PreprocessDocxOptions = {}
): Promise<string> {
  const options = mediaSink
    ? {
        styleMap: STRIKETHROUGH_TO_TAG_STYLE_MAP,
        convertImage: buildImgElementConverter(mediaSink),
      }
    : { styleMap: STRIKETHROUGH_TO_TAG_STYLE_MAP };
  return convertWithMammoth(contents, options, preprocessOptions);
}

function buildUnreadImageDiscarder() {
  return mammoth.images.imgElement(() => Promise.resolve({ src: '' }));
}

export async function convertDocxToHTMLWithoutImages(
  contents: Buffer
): Promise<string> {
  refuseOversizedDocx(contents);
  return convertWithMammoth(
    contents,
    {
      styleMap: STRIKETHROUGH_TO_TAG_STYLE_MAP,
      convertImage: buildUnreadImageDiscarder(),
    },
    {}
  );
}
