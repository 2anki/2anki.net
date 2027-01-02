---
title: Glossar
description: Wörter, die 2anki und Anki nutzen, in einfacher Sprache.
---

- **Anki**: die Spaced-Repetition-App, für die du Karten machst. Kostenlos auf Desktop und Android, kostenpflichtig auf iPhone/iPad. Verfügbar unter [apps.ankiweb.net](https://apps.ankiweb.net/).
- **APKG**: die Dateiendung, die Anki nutzt (`.apkg`). Es ist ein gezipptes Bündel deines Decks. 2anki gibt dir eins davon zum Herunterladen.
- **Card options**: die Schalter, die ändern, wie 2anki deine Quelle in Karten verwandelt. Siehe die [Referenz](/documentation/cards/card-options/).
- **Cloze**: eine Karte mit einem versteckten Stück, das du abrufen musst. In Notion oder HTML umschließe den versteckten Teil mit `code`, und 2anki macht eine Cloze-Karte daraus.
- **Deck**: eine benannte Sammlung von Karten in Anki. Ein Upload macht meist ein Deck.
- **Document**: so nennen wir die Quelldatei, die du hochlädst (HTML, Markdown, ZIP, PDF usw.).
- **Data source**: eine Drittanbieter-Integration, aus der wir lesen. Die wichtigste ist Notion.
- **Favorites**: Seiten, die du im Notion-Picker markiert hast. Schnellzugriffsliste unter [2anki.net/favorites](https://2anki.net/favorites).
- **Feedback widget**: das In-App-Formular, um uns kurze Reaktionen zu schicken (great/okay/bad) plus eine Notiz. Liegt unter [2anki.net/feedback](https://2anki.net/feedback).
- **Flashcard**: ein einzelnes Vorder-/Rückseiten-Paar. 2anki macht Basic-, Reversed-, Cloze- und Input-Karten.
- **Image Quiz HTML**: eine experimentelle Kartenoption, bei der KI den Text in Quiz-Bildern liest, die du hochlädst (PNG, JPEG oder GIF), und aus jeder Frage mit Antwort eine Karte macht. Schickt alle Bilder in deinem Upload an die API von Anthropic, um die Fragen zu schreiben.
- **Input card**: eine Karte, bei der du die Antwort tippst. Ausgelöst durch fetten Text in HTML, wenn **Treat Bold Text as Input** ein ist.
- **Job**: die Hintergrundaufgabe, die deinen Upload in ein Deck verwandelt. Sie durchläuft pending → running → done (oder failed).
- **MCQ card**: eine Multiple-Choice-Karte mit 2–7 Optionen und einer richtigen Antwort. Ausgelöst durch ein Notion-Toggle, dessen untergeordnete Blöcke To-do-Blöcke mit einem abgehakten sind, oder Aufzählungen mit einem voll fettgedruckten.
- **Note type**: Ankis Begriff für die Vorlage hinter einer Karte. 2anki liefert namensraumierte Typen wie `n2a-basic`, `n2a-cloze`, `n2a-input` und `n2a-mcq`.
- **Rules**: nutzerdefinierte Transformationen, die das standardmäßige Toggle-zu-Karte-Mapping überschreiben. Fortgeschritten, optional.
- **Settings**: deine Standardwerte auf Kontoebene. Optionen pro Upload überschreiben Settings.
- **Sync**: hält eine Notion-Seite und ein Anki-Deck im Gleichschritt. Siehe [Wie Sync funktioniert](/documentation/sync/how-it-works/).
- **Theme**: der visuelle Stil der App. Wähle in der oberen Navigation aus light, dark, gold oder purple. Die Wahl wird pro Browser gemerkt.
- **Toggle**: ein Notion- (oder HTML-`<details>`-)Block, der sich ausklappt und einklappt. Standardmäßig verwandelt 2anki jedes Toggle auf oberster Ebene in eine Karteikarte.
- **Tour**: der vierstufige Rundgang, der beim ersten Besuch der Upload-Seite läuft. Überspringbar. Läuft nicht erneut.
- **Upload**: ein Dokument, das du an 2anki geschickt hast. Der Job, der gegen den Upload läuft, erzeugt das Deck.
- **User**: dein Konto. Besitzt Uploads, Decks und Einstellungen.
