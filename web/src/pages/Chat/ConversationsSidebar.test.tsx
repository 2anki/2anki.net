import { track } from '../../lib/analytics/track';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import ConversationsSidebar, {
  ConversationSummary,
} from './ConversationsSidebar';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

const conversations: ConversationSummary[] = [
  { id: 1, title: 'Photosynthesis', updatedAt: '2026-06-10T00:00:00.000Z' },
  { id: 2, title: 'French verbs', updatedAt: '2026-06-09T00:00:00.000Z' },
];

function renderSidebar(
  overrides: Partial<Parameters<typeof ConversationsSidebar>[0]> = {}
) {
  const props = {
    conversations,
    activeId: null,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    onDeleteAll: vi.fn(),
    isOpen: false,
    onClose: vi.fn(),
    ...overrides,
  };
  render(<ConversationsSidebar {...props} />);
  return props;
}

function queryScrim() {
  return screen.queryByLabelText('Close conversations', { selector: 'button' });
}

describe('ConversationsSidebar', () => {
  it('renders the conversation list', () => {
    renderSidebar();
    expect(screen.getByText('Photosynthesis')).toBeInTheDocument();
    expect(screen.getByText('French verbs')).toBeInTheDocument();
  });

  it('records a search result click without a title, search text or id', () => {
    renderSidebar();
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'photosyn' },
    });
    fireEvent.click(screen.getByText('Photosynthesis'));
    expect(track).toHaveBeenCalledWith('chat_search_result_opened');
  });

  it('filters titles locally, with a clear no-results state and no bulk deletion while filtered', () => {
    const props = renderSidebar({ activeId: 2 });
    const input = screen.getByRole('searchbox');
    expect(input.closest('[data-hj-suppress]')).not.toBeNull();
    fireEvent.change(input, { target: { value: '  VERB ' } });
    expect(screen.getByRole('button', { current: true })).toHaveTextContent(
      'French verbs'
    );
    expect(screen.queryByText('Photosynthesis')).not.toBeInTheDocument();
    expect(screen.queryByText('Delete all chats')).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'organic chemistry' } });
    expect(screen.getByText(/No chats found/)).toBeInTheDocument();
    expect(props.onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByText('Photosynthesis')).toBeInTheDocument();
  });

  it('dismisses the action menu before the drawer and returns focus to its button', () => {
    const props = renderSidebar({ isOpen: true });
    const actions = screen.getByRole('button', {
      name: 'Conversation actions',
      description: 'French verbs',
    });
    fireEvent.click(actions);
    const rename = screen.getByRole('menuitem', { name: 'Rename' });
    expect(rename).toHaveFocus();
    fireEvent.keyDown(rename, { key: 'ArrowDown' });
    const remove = screen.getByRole('menuitem', { name: 'Delete' });
    expect(remove).toHaveFocus();
    fireEvent.keyDown(remove, { key: 'Escape' });
    expect(actions).toHaveFocus();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('does not render the scrim when closed', () => {
    renderSidebar({ isOpen: false });
    expect(queryScrim()).not.toBeInTheDocument();
  });

  it('renders the scrim when open', () => {
    renderSidebar({ isOpen: true });
    expect(queryScrim()).toBeInTheDocument();
  });

  it('keeps the open scrim hidden at desktop width, where the list sits beside the chat', () => {
    renderSidebar({ isOpen: true });
    expect(queryScrim()).not.toBeVisible();
    expect(screen.getByText('Photosynthesis')).toBeVisible();
  });

  it('calls onClose when the scrim is clicked', () => {
    const props = renderSidebar({ isOpen: true });
    fireEvent.click(
      screen.getByLabelText('Close conversations', { selector: 'button' })
    );
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when Escape is pressed while open', () => {
    const props = renderSidebar({ isOpen: true });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('does not react to Escape when closed', () => {
    const props = renderSidebar({ isOpen: false });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('calls onSelect with the conversation id', () => {
    const props = renderSidebar();
    fireEvent.click(screen.getByText('Photosynthesis'));
    expect(props.onSelect).toHaveBeenCalledWith(1);
  });
});

describe('ConversationsSidebar keeps chat titles out of Hotjar-recorded attributes', () => {
  const syntheticChats: ConversationSummary[] = [
    { id: 7, title: 'Qzx synthetic chat one', updatedAt: '2026-06-10' },
    { id: 8, title: 'Qzx synthetic chat two', updatedAt: '2026-06-09' },
  ];

  it('puts no chat title in an aria-label, title, alt or placeholder', () => {
    renderSidebar({ conversations: syntheticChats });

    expect(
      document.querySelectorAll(
        ['aria-label', 'title', 'alt', 'placeholder']
          .map((attribute) => `[${attribute}*="Qzx synthetic"]`)
          .join(', ')
      )
    ).toHaveLength(0);
  });

  it.each(['Qzx synthetic chat one', 'Qzx synthetic chat two'])(
    'describes the Conversation actions button with its chat title, %s',
    (title) => {
      renderSidebar({ conversations: syntheticChats });

      expect(
        screen.getByRole('button', {
          name: 'Conversation actions',
          description: title,
        })
      ).toBeInTheDocument();
    }
  );

  it.each(['Qzx synthetic chat one', 'Qzx synthetic chat two'])(
    'keeps the visible chat title %s inside a Hotjar-suppressed element',
    (title) => {
      renderSidebar({ conversations: syntheticChats });

      expect(
        screen.getByText(title).closest('[data-hj-suppress]')
      ).not.toBeNull();
    }
  );

  it('builds the description id from the chat id, never the title', () => {
    renderSidebar({ conversations: syntheticChats });

    const descriptionIds = screen
      .getAllByRole('button', { name: 'Conversation actions' })
      .map((button) => button.getAttribute('aria-describedby'));
    expect(descriptionIds).toEqual([
      'chat-conversation-title-7',
      'chat-conversation-title-8',
    ]);
  });
});

describe('delete all chats', () => {
  it('hides the footer button with fewer than 2 conversations', () => {
    renderSidebar({ conversations: [conversations[0]] });
    expect(screen.queryByText('Delete all chats')).not.toBeInTheDocument();
  });

  it('shows the footer button with 2 or more conversations', () => {
    renderSidebar();
    expect(screen.getByText('Delete all chats')).toBeInTheDocument();
  });

  it('opens the confirm dialog and only fires onDeleteAll on confirm', () => {
    const props = renderSidebar();
    fireEvent.click(screen.getByText('Delete all chats'));
    expect(
      screen.getByText(
        "Your 2 saved chats will be permanently deleted. This can't be undone."
      )
    ).toBeInTheDocument();
    expect(props.onDeleteAll).not.toHaveBeenCalled();

    const dialogButtons = screen.getAllByText('Delete all chats');
    fireEvent.click(dialogButtons[dialogButtons.length - 1]);
    expect(props.onDeleteAll).toHaveBeenCalledTimes(1);
  });

  it('does not fire onDeleteAll when cancelled', () => {
    const props = renderSidebar();
    fireEvent.click(screen.getByText('Delete all chats'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(props.onDeleteAll).not.toHaveBeenCalled();
  });

  it('keeps the rename open on Enter that confirms an IME candidate', () => {
    const props = renderSidebar();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Conversation actions',
        description: 'Photosynthesis',
      })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Conversation title' });
    fireEvent.change(input, { target: { value: 'こうごうせい' } });

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(props.onRename).not.toHaveBeenCalled();
    expect(
      screen.getByRole('textbox', { name: 'Conversation title' })
    ).toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onRename).toHaveBeenCalledWith(1, 'こうごうせい');
  });
});
