import { describe, expect, it, vi } from 'vitest';

import {
  PREVIEW_MESSAGE_TYPE,
  PREVIEW_READY_TYPE,
  PREVIEW_SHELL,
} from './PreviewFrame';

type MessageListener = (event: { source: unknown; data: unknown }) => void;

const shellScript = () => {
  const match = /<script>([\s\S]*)<\/script>/.exec(PREVIEW_SHELL);
  if (match == null) throw new Error('shell has no script');
  return match[1];
};

const runShell = () => {
  const listeners: MessageListener[] = [];
  const parent = { postMessage: vi.fn() };
  const document = { open: vi.fn(), write: vi.fn(), close: vi.fn() };
  const addEventListener = (type: string, listener: MessageListener) => {
    if (type === 'message') listeners.push(listener);
  };
  new Function('addEventListener', 'parent', 'document', shellScript())(
    addEventListener,
    parent,
    document
  );
  const receive = (source: unknown, data: unknown) => {
    for (const listener of listeners) listener({ source, data });
  };
  return { parent, document, receive };
};

describe('PREVIEW_SHELL', () => {
  it('tells its parent it is ready once it listens', () => {
    const { parent } = runShell();

    expect(parent.postMessage.mock.calls).toEqual([
      [{ type: PREVIEW_READY_TYPE }, '*'],
    ]);
  });

  it('writes the html of a well-formed message from its parent', () => {
    const { parent, document, receive } = runShell();

    receive(parent, { type: PREVIEW_MESSAGE_TYPE, html: '<p>Qzx card</p>' });

    expect(document.write.mock.calls).toEqual([['<p>Qzx card</p>']]);
    expect(document.open).toHaveBeenCalledTimes(1);
    expect(document.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'another source',
      { other: true },
      { type: PREVIEW_MESSAGE_TYPE, html: '<p>Qzx</p>' },
    ],
    ['a wrong type', 'parent', { type: 'something-else', html: '<p>Qzx</p>' }],
    ['a non-string html', 'parent', { type: PREVIEW_MESSAGE_TYPE, html: 42 }],
    ['a null payload', 'parent', null],
  ])('writes nothing for %s', (_case, sourceKind, data) => {
    const { parent, document, receive } = runShell();

    receive(sourceKind === 'parent' ? parent : sourceKind, data);

    expect(document.open).not.toHaveBeenCalled();
    expect(document.write).not.toHaveBeenCalled();
  });
});
