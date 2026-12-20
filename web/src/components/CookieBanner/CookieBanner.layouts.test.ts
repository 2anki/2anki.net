import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = resolve(__dirname, '../..');

describe('layouts that stop at the bottom of the window', () => {
  it.each([
    ['components/AppShell/AppShell.module.css', 1],
    ['components/CardOptionsForm/CardOptionsForm.module.css', 1],
    ['pages/Chat/ChatPage.module.css', 1],
    ['pages/Chat/ConversationsSidebar.module.css', 1],
    ['pages/DocsPage/DocsPage.module.css', 1],
    ['pages/ImageOcclusionPage/ImageOcclusionPage.module.css', 2],
    ['pages/MindmapsPage/MindmapEditor.module.css', 2],
    ['pages/PreviewApkgPage/SharePopover.module.css', 1],
    ['pages/RulesPage/RulesPage.module.css', 1],
    ['pages/SharedDeckPage/SharedDeckPage.module.css', 1],
  ])('%s leaves room for the cookie bar', (file, uses) => {
    const css = readFileSync(resolve(SOURCE_ROOT, file), 'utf8');

    expect(css.split('var(--cookie-banner-reserve, 0px)')).toHaveLength(
      uses + 1
    );
  });
});
