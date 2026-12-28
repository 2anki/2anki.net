import Deck from '../../lib/parser/Deck';
import CardOption from '../../lib/parser/Settings';
import { guessMarkdownCards } from '../../lib/parser/guessMarkdownCards';
import get16DigitRandomId from '../../shared/helpers/get16DigitRandomId';
import { serializeCardsToMarkdown } from './serializeCardsToMarkdown';
import { SubdeckGroup } from './composeSubdecks';
import { buildDeckStyle } from '../../lib/parser/buildDeckStyle';
import Workspace from '../../lib/parser/WorkSpace';
import CustomExporter from '../../lib/parser/exporters/CustomExporter';

function buildDeck(group: SubdeckGroup): Deck {
  const markdown = serializeCardsToMarkdown(group.cards);
  const heuristic = guessMarkdownCards(markdown);
  const notes = heuristic?.notes ?? [];
  for (const note of notes) {
    note.media = [];
  }
  const settings = new CardOption({ deckName: group.deck });
  return new Deck(
    group.deck,
    notes,
    '',
    buildDeckStyle(settings),
    get16DigitRandomId(),
    settings
  );
}

export function buildSubdeckDecks(groups: SubdeckGroup[]): Deck[] {
  return groups.map(buildDeck);
}

// Reads the cards the way a build would, so content the parser refuses is
// refused before the cards are held or part of them is delivered.
export function refuseUnreadableCards(groups: SubdeckGroup[]): void {
  buildSubdeckDecks(groups);
}

export function exportSubdeckApkg(
  title: string,
  groups: SubdeckGroup[],
  exportAs: { isFree: boolean }
): Promise<Buffer> {
  const workspace = new Workspace(true, 'fs');
  const exporter = new CustomExporter(title, workspace.location);
  exporter.configure(buildSubdeckDecks(groups), exportAs);
  return exporter.save();
}
