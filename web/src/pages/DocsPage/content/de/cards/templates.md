---
title: Notiztypen und Vorlagen
description: Durchstöbere Anki-Notiztypen zum Loslegen, sieh sie in der Vorschau, passe sie an und lade sie herunter.
---

Ein Notiztyp ist Ankis Name für die Kartenvorlage: das Layout der Vorderseite, das Layout der Rückseite, das CSS, die Feldliste. 2anki liefert eine Handvoll Notiztypen zum Loslegen, die du unverändert in Anki einfügen oder im Browser abwandeln und bearbeiten kannst. Die Bibliothek liegt unter [2anki.net/templates](https://2anki.net/templates/).

**Plan:** Kostenlos zum Durchstöbern, Ansehen und Herunterladen. Das Erstellen und Speichern eigener Vorlagen braucht ein Konto.

## Wann du das nutzt

- Du willst ein schöner aussehendes Deck als Ankis Standard-Karte in Weiß auf Weiß.
- Du willst einen Startpunkt für eine eigene Vorlage, wandle eine von unseren ab und bearbeite sie im Browser, statt das HTML/CSS von Grund auf zu schreiben.
- Du willst untersuchen, welche Felder und Stile die Notiztypen n2a-basic, n2a-cloze, n2a-input oder n2a-mcq nutzen.

Wenn du nur Karten aus deinen Notizen willst, musst du diese Seite nicht anfassen. 2anki wählt für jeden Upload eine vernünftige Standardvorlage. Vorlagen sind wichtig, sobald dir wichtig ist, wie die Karten aussehen.

## Die Bibliothek durchstöbern

Öffne [Notiztypen](https://2anki.net/templates/). Mit **Alle anzeigen** öffnest du eine ganze Sammlung. Die Suche nach Name, Thema oder Feld findet auch eingeklappte Vorlagen. Wähle eine Kategorie, um die Ergebnisse einzugrenzen. Unter **Mehr** findest du Code, Mathe und Naturwissenschaften, den Notion-Stil, Karten zum Eintippen und Bildverdeckung.

- **Community-Vorlagen** enthalten Kartenlayouts von anderen Anki-Nutzern. Ergänze fehlenden Code, übe Gleichungen oder wähle eine Antwort aus und dreh die Karte zur Kontrolle um.
- **Deine Notiztypen** zeigt zuerst deine zuletzt gespeicherten Vorlagen. Der Link mit dem Lesezeichen neben den Filtern führt direkt dorthin.
- **Starter-Notiztypen** enthalten Layouts für Vokabeln, medizinische Begriffe, Code und weitere Lerninhalte.
- **Offizielle 2anki-Vorlagen** enthalten die Standardvorlagen für die Konvertierung und weitere Designs wie Material und Only Notion.

Klick auf eine Beispielkarte, um die Antwort zu sehen. Klick erneut darauf, um die Vorderseite zu sehen. Über das Symbol zum Vergrößern oder den Namen der Vorlage siehst du beide Seiten und die Feldliste. Du kannst die Vorlage direkt in der Vorschau anpassen oder herunterladen.

## AnKing-Vorlagen

Suche nach **AnKing**, um alle 14 angepassten Vorlagen zu finden. Jede enthält ein eigenes Beispiel. In die optionalen Ressourcenfelder kannst du dein eigenes Material eintragen.

- **One by one** deckt mehrere Lücken mit derselben Nummer nacheinander auf. Gib `yes` ein, um die Funktion einzuschalten. Lass das Feld leer, um alle Antworten zusammen zu sehen.
- **Overlapping** bestimmt, wie viele benachbarte Begriffe sichtbar bleiben. Mit `1 1 true` siehst du auf jeder Seite einen Begriff und für jeden verdeckten Begriff einen Platzhalter.
- **IO One by One** verwendet dein Bild und eine Liste von Masken im Feld **I0**. Jedes Rechteck hat vier Prozentwerte für den Abstand von links, den Abstand von oben, die Breite und die Höhe. Mit `5,10,25,12; 65,70,20,15` erstellst du zwei Masken. Öffne die große Vorschau und wähle auf der Rückseite **Reveal next**. Diese Version verwendet Prozentwerte anstelle des Formats des ursprünglichen Zeichen-Add-ons.

Wähle das Quellensymbol neben dem Namen oder **Quellcode und Lizenz (AGPLv3)** in der großen Vorschau, um die bearbeitbaren Dateien und Änderungen anzusehen. Die heruntergeladene Karte enthält denselben Link auf beiden Seiten und eine Kopie der Lizenz im CSS. Behalte diese Hinweise bei, wenn du die Vorlage weitergibst.

## Eine Vorlage in Anki verwenden

1. Wähle das Downloadsymbol an der Vorlage oder **Herunterladen** in der großen Vorschau.
2. Der Browser lädt eine `.apkg`-Datei mit dem Notiztyp herunter.
3. Öffne die `.apkg` in Anki zum Importieren. Der Notiztyp wird für jedes neue Deck verfügbar.
4. In Anki: **Hinzufügen** einer Karte → wähle diesen Notiztyp aus dem **Typ**-Dropdown.

Auf diese Weise heruntergeladene Vorlagen funktionieren mit Anki auf Desktop, Mobil und AnkiWeb. Du bist nicht an 2anki gebunden, um sie zu nutzen.

## Eine Vorlage anpassen

1. Wähle bei einer Starter-Vorlage, einer offiziellen Vorlage oder einer Community-Vorlage **Anpassen**. Wähle bei einer eigenen Vorlage **Bearbeiten**.
2. Bearbeite das HTML für die Vorder- und Rückseite und passe das CSS an. Die Vorschau aktualisiert sich beim Tippen.
3. Speichere die Vorlage. Sie erscheint unter **Deine Notiztypen**.
4. Für Konvertierungen wähle **Kartenoptionen öffnen** und dann **Meine Notiztypen** als Stil. Wähle deine Vorlage für den passenden Kartentyp. Das Speichern allein ändert deine Einstellungen nicht.
5. Um die Vorlage direkt in Anki zu verwenden, lade die `.apkg`-Datei herunter und importiere sie.

Wenn du eine Vorlage anpasst, speicherst du deine Änderungen als Kopie. Das Original bleibt in seiner Sammlung.

Unter [Neuer Notiztyp](https://2anki.net/templates/new) beginnst du mit **Leere Basic-Vorlage** oder **Leere Cloze-Vorlage**. Du kannst auch ein Design als Kopie öffnen. **Claude fragen** erstellt mit einem kostenpflichtigen Abo einen Entwurf.

Ändere die Beispielwerte neben den Feldnamen. Mit **Antwort zeigen** und **Vorderseite zeigen** prüfst du beide Seiten, ohne den Code-Tab zu wechseln. Die Anmeldung zum Speichern öffnet sich bei Bedarf in einem anderen Tab. Kehre danach zum Editor zurück und speichere deinen Entwurf.

## Häufige Fehler

- **Das Bearbeiten der Vorlage ändert bestehende Decks nicht.** Anki importiert Notiztypen nach Namen. Wenn du bereits ein Deck importiert hast, das `n2a-basic` nutzt, überträgt das Anpassen deiner lokalen `n2a-basic`-Vorlage auf 2anki nichts nach Anki zurück. Exportiere erneut aus 2anki oder bearbeite den Notiztyp für bestehende Decks direkt in Anki.
- **Eine offizielle Vorlage löschen.** Du kannst sie aus deiner Ansicht ausblenden, aber das Original bleibt verfügbar. Lad jederzeit einen weiteren Download.
- **Vergessen, die .apkg zuerst zu importieren.** Die Browser-Vorschau ist gerendertes HTML. Es ist keine `.apkg`, bis du auf Download klickst.

## Verwandt

- [Kartentypen](/documentation/cards/card-types/): welche Art von Karte jede Vorlage erzeugt
- [Kartenoptionen](/documentation/cards/card-options/): die Konvertierungseinstellungen pro Upload
- [Glossar: Notiztyp](/documentation/reference/glossary/): der Begriff, wie Anki ihn nutzt
