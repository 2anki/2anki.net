export type DocStart =
  | { kind: 'upload' }
  | { kind: 'link'; href: string; labelKey: 'imageOcclusion' };

export const DOC_STARTS: ReadonlyMap<string, DocStart> = new Map<
  string,
  DocStart
>([
  ['start-here/what-is-2anki', { kind: 'upload' }],
  [
    'cards/image-occlusion',
    { kind: 'link', href: '/image-occlusion/', labelKey: 'imageOcclusion' },
  ],
]);
