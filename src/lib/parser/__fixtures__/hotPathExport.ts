export interface HotPathExportShape {
  cardCount: number;
  imageCount: number;
  missingImageCount: number;
  idlessToggleCount: number;
  fillerFileCount: number;
  imagePaddingBytes: number;
}

export const SMALL_HOT_PATH_EXPORT: HotPathExportShape = {
  cardCount: 24,
  imageCount: 5,
  missingImageCount: 3,
  idlessToggleCount: 4,
  fillerFileCount: 40,
  imagePaddingBytes: 512,
};

export const HOT_PATH_PAGE = 'Hot Path 0a1b2c3d.html';
const PAGE_DIR = 'Hot Path 0a1b2c3d';
const PAGE_DIR_URL = 'Hot%20Path%200a1b2c3d';
const SUB_PAGE = `${PAGE_DIR}/Sub Page 4e5f6a7b.html`;
const SUB_PAGE_URL = `${PAGE_DIR_URL}/Sub%20Page%204e5f6a7b.html`;

const blockId = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export const hotPathImageBytes = (k: number, paddingBytes: number): Buffer =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(paddingBytes + k, (k * 37) % 251),
  ]);

const imageFigure = (src: string) =>
  `<figure class="image"><a href="${src}"><img src="${src}"/></a></figure>`;

const toggle = (id: string | null, front: string, back: string) =>
  `<ul${id == null ? '' : ` id="${id}"`} class="toggle"><li><details open=""><summary>${front}</summary>${back}</details></li></ul>`;

const page = (title: string, body: string) =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${title}</title></head><body><article class="page sans"><header><h1 class="page-title">${title}</h1></header><div class="page-body">${body}</div></article></body></html>`;

function imageSrcFor(i: number, shape: HotPathExportShape): string {
  const k = i % shape.imageCount;
  if (i % 11 === 5) return `deep/nested/image-${k}.png`;
  if (i % 13 === 7) return `elsewhere/image-${k}.png`;
  return `${PAGE_DIR_URL}/image-${k}.png`;
}

function mainPageBody(shape: HotPathExportShape): string {
  const parts: string[] = [];
  for (let i = 0; i < shape.cardCount; i++) {
    parts.push(
      toggle(
        blockId(i),
        `Question ${i}`,
        `${imageFigure(imageSrcFor(i, shape))}<p>Answer ${i}</p>`
      )
    );
  }
  parts.push(
    toggle(
      blockId(0),
      'Duplicate id front',
      '<p>Dropped because the id repeats</p>'
    )
  );
  for (let i = 0; i < shape.missingImageCount; i++) {
    parts.push(
      toggle(
        blockId(10_000 + i),
        `Missing ${i}`,
        `${imageFigure(`${PAGE_DIR_URL}/missing-${i}.png`)}<p>Lost image ${i}</p>`
      )
    );
  }
  for (let i = 0; i < shape.idlessToggleCount; i++) {
    const front = `Plain ${i % 2}`;
    parts.push(toggle(null, front, `<p>Same back ${i % 2}</p>`));
  }
  parts.push(
    toggle(
      blockId(20_000),
      'Listen',
      `<p><a href="${PAGE_DIR_URL}/clip.mp3">clip.mp3</a></p><p>Audio back</p>`
    )
  );
  parts.push(
    `<figure class="link-to-page"><a href="${SUB_PAGE_URL}">Sub Page</a></figure>`
  );
  return parts.join('');
}

function subPageBody(shape: HotPathExportShape): string {
  const parts: string[] = [];
  for (let i = 0; i < Math.max(2, shape.cardCount / 4); i++) {
    parts.push(
      toggle(
        blockId(30_000 + i),
        `Sub question ${i}`,
        `${imageFigure(`Sub%20Page%204e5f6a7b/image-${i % shape.imageCount}.png`)}<p>Sub answer ${i}</p>`
      )
    );
  }
  return parts.join('');
}

export function buildHotPathEntries(
  shape: HotPathExportShape
): Record<string, Uint8Array> {
  const entries: Record<string, Uint8Array> = {};
  entries[HOT_PATH_PAGE] = Buffer.from(page('Hot Path', mainPageBody(shape)));
  entries[SUB_PAGE] = Buffer.from(page('Sub Page', subPageBody(shape)));
  for (let k = 0; k < shape.imageCount; k++) {
    entries[`${PAGE_DIR}/image-${k}.png`] = hotPathImageBytes(
      k,
      shape.imagePaddingBytes
    );
    entries[`${PAGE_DIR}/Sub Page 4e5f6a7b/image-${k}.png`] = hotPathImageBytes(
      k + 1000,
      shape.imagePaddingBytes
    );
    entries[`${PAGE_DIR}/archive/deep/nested/image-${k}.png`] =
      hotPathImageBytes(k + 2000, shape.imagePaddingBytes);
    entries[`${PAGE_DIR}/other/image-${k}.png`] = hotPathImageBytes(
      k + 3000,
      shape.imagePaddingBytes
    );
  }
  entries[`${PAGE_DIR}/clip.mp3`] = Buffer.from('ID3-synthetic-audio-bytes');
  for (let i = 0; i < shape.fillerFileCount; i++) {
    entries[`${PAGE_DIR}/filler/attachment-${i}.bin`] = Buffer.from(
      `filler ${i}`
    );
  }
  return entries;
}
