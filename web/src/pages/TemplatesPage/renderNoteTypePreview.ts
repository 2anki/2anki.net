import { AnkiNoteType } from '../../lib/backend/templates';

type PreviewData = Record<string, string>;

const CONDITIONAL_RE = /\{\{([#^])([^}]+?)\}\}([\s\S]*?)\{\{\/\2\}\}/g;
const CLOZE_FIELD_RE = /\{\{cloze:([^}]+?)\}\}/g;
const CLOZE_TOKEN_RE = /\{\{c(\d+)::([^}:]+)(?:::[^}]+)?\}\}/g;
const FIELD_RE = /\{\{(?![#^/])([^}]+?)\}\}/g;

function renderClozeContent(
  value: string,
  side: 'front' | 'back',
  overlapping: boolean
): string {
  const first = overlapping ? /\{\{c(\d+)::/.exec(value)?.[1] : undefined;
  return value.replace(
    CLOZE_TOKEN_RE,
    (_match, ordinal: string, answer: string) => {
      if (first) {
        const active = first === ordinal;
        const content = active && side === 'front' ? '[&hellip;]' : answer;
        return `<span class="${active ? 'cloze' : 'cloze-inactive'}" data-ordinal="${ordinal}">${content}</span>`;
      }
      if (side === 'front') return '<span class="cloze">[&hellip;]</span>';
      return `<span class="cloze">${answer}</span>`;
    }
  );
}

function resolveConditionals(format: string, data: PreviewData): string {
  let previous = '';
  let next = format;
  while (next !== previous) {
    previous = next;
    next = next.replace(
      CONDITIONAL_RE,
      (_match, kind: string, fieldName: string, content: string) => {
        const value = data[fieldName.trim()] ?? '';
        const isPresent = value.length > 0;
        const shouldShow = kind === '#' ? isPresent : !isPresent;
        return shouldShow ? content : '';
      }
    );
  }
  return next;
}

function substituteFields(
  format: string,
  data: PreviewData,
  side: 'front' | 'back'
): string {
  const withoutConditionals = resolveConditionals(format, data);
  const withCloze = withoutConditionals.replace(
    CLOZE_FIELD_RE,
    (_match, fieldName: string) =>
      renderClozeContent(
        data[fieldName.trim()] ?? '',
        side,
        Boolean(data.Overlapping)
      )
  );
  return withCloze.replace(
    FIELD_RE,
    (_match, fieldName: string) => data[fieldName.trim()] ?? ''
  );
}

export function renderCardSide(
  noteType: AnkiNoteType,
  previewData: PreviewData | undefined,
  side: 'front' | 'back'
): string {
  const template = noteType.tmpls[0];
  if (!template) return '';
  const data = previewData ?? {};
  if (side === 'front') {
    return substituteFields(template.qfmt, data, 'front');
  }
  const frontHtml = substituteFields(template.qfmt, data, 'front');
  const backWithFront = template.afmt.replaceAll('{{FrontSide}}', frontHtml);
  return substituteFields(backWithFront, data, 'back');
}

export function buildPreviewDocument(
  noteType: AnkiNoteType,
  previewData: PreviewData | undefined,
  side: 'front' | 'back',
  view: 'editor' | 'gallery' | 'detail' = 'editor'
): string {
  const body = renderCardSide(noteType, previewData, side);
  return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><script>window.anki={imageOcclusion:{setup(){}}};</script><style>
html { font-size: clamp(8px, 2.5vw, 16px); }
:where(h1) { font-size: 1.4em; }
:where(h2) { font-size: 1.25em; }
html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #fff; color: #111; }
body { overflow: hidden; display: flex; }
:where(body > .card) {
  flex: 1;
  min-height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
input, button, select, textarea { pointer-events: none; }
${noteType.css ?? ''}
html, body { margin: 0 !important; padding: 0 !important; max-width: none !important; width: 100% !important; height: 100% !important; }
body { display: flex !important; }
/* The website shows the link outside the sandbox, where it can be opened. */
footer.anking-source { display: none; }
#image-occlusion-canvas, #image-occlusion-container > script { display: none !important; }
#image-occlusion-container::after {
  content: 'Image occlusion preview: install in Anki to see masks';
  display: block;
  padding: 12px;
  color: #6b7280;
  font-style: italic;
  font-size: 14px;
  text-align: center;
}
${previewStyles[view]}
</style></head><body><div class="card">${body}</div></body></html>`;
}

const previewStyles = {
  editor: '',
  gallery: `
    html { font-size: clamp(13px, 3.8vw, 16px); }
    body > .card { padding: 14px 18px; max-width: 100%; min-width: 0; overflow-wrap: anywhere; }
    .card img { max-width: 100%; max-height: 85vh; object-fit: contain; }
    .card :is(.example, .notes, .extra, .code-block, .mnemonic, .solution, .steps) { padding: 6px 10px; margin-block: 6px; }
    .card :is(.divider, .meaning, .question-small, .problem-echo, .quote-text) { margin-block: 6px; }
    .card :is(.steps, .code-block code) { line-height: 1.4; }
    .card pre code { white-space: pre-wrap; }
    /* The thumbnail is inert. Show the complete answer here and keep the
       incremental controls in the interactive preview and exported card. */
    .ak-image:has(svg) { max-width: min(100%, 140vh); }
    .ak-answer .ak-controls, .ak-answer .ak-image .ak-mask, .ak-answer .ak-covered::after { display: none; }
    .ak-answer .ak-covered { font-size: inherit; }
    .ak-answer .ak-covered > * { display: revert; }
  `,
  detail: `
    html { font-size: 16px; }
    body { overflow: auto; }
    body > .card { min-width: 0; height: auto; align-self: flex-start; justify-content: safe center; overflow-wrap: anywhere; }
    .card img { max-width: 100%; }
  `,
};
