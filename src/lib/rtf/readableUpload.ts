import { isRtfFile } from '../storage/checks';
import { nameFromContent } from '../storage/sniffUpload';
import type { UploadedFile } from '../storage/types';
import { rtfToText } from './rtfToText';

const UTF16_TEXT_NAME = /\.(txt|csv|tsv|md|html)$/i;
const UTF16_DECODE_MAX_BYTES = 16 * 1024 * 1024;
const HAS_ASCII_CHARACTER = /[\u0001-\u007f]/;

function utf16ByteOrder(contents: Buffer): 'utf-16le' | 'utf-16be' | null {
  if (contents[0] === 0xff && contents[1] === 0xfe) return 'utf-16le';
  if (contents[0] === 0xfe && contents[1] === 0xff) return 'utf-16be';
  return null;
}

function utf16TextAsUtf8(contents: Buffer): Buffer | null {
  const byteOrder = utf16ByteOrder(contents);
  if (byteOrder == null || contents.byteLength > UTF16_DECODE_MAX_BYTES) {
    return null;
  }
  let text: string;
  try {
    text = new TextDecoder(byteOrder, { fatal: true }).decode(contents);
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
  if (text.includes('\u0000') || !HAS_ASCII_CHARACTER.test(text)) return null;
  return Buffer.from(text, 'utf8');
}

export function readableTextBytes(filename: string, bytes: Buffer): Buffer {
  if (!UTF16_TEXT_NAME.test(filename)) return bytes;
  return utf16TextAsUtf8(bytes) ?? bytes;
}

// RTF (TextEdit's default, WordPad) is read in-process into plain text and
// then converts like a .txt. It never reaches a document converter: RTF can
// link pictures and fields to local paths and URLs, and following those would
// read files or hosts on the server.
export function asReadableUpload(
  uploaded: UploadedFile,
  contents: Buffer
): { file: UploadedFile; contents: Buffer } {
  const namedByContent = nameFromContent(uploaded.originalname, contents);
  const file =
    namedByContent === uploaded.originalname
      ? uploaded
      : { ...uploaded, originalname: namedByContent };
  if (!isRtfFile(file.originalname)) {
    const readable = readableTextBytes(file.originalname, contents);
    if (readable !== contents) {
      console.info('[upload] read a UTF-16 text file as UTF-8', {
        byteOrder: utf16ByteOrder(contents),
        bytes: contents.byteLength,
      });
    }
    return { file, contents: readable };
  }
  return {
    file: {
      ...file,
      originalname: file.originalname.replace(/\.rtf$/i, '.txt'),
    },
    contents: Buffer.from(rtfToText(contents.toString('latin1'))),
  };
}

export function rtfEntryAsText(
  name: string,
  contents: Uint8Array
): { name: string; contents: string } {
  return {
    name: name.replace(/\.rtf$/i, '.txt'),
    contents: rtfToText(Buffer.from(contents).toString('latin1')),
  };
}
