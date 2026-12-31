---
title: Stattdessen eine Datei hochladen
description: Für PDFs, Folien, Tabellen oder einen Notion-HTML-Export.
---

<figure>
  <iframe
    srcdoc="<style>html,body{margin:0;height:100%;overflow:hidden}a,img{display:block;width:100%;height:100%}a{position:relative}img{object-fit:cover}a::before,a::after{content:'';position:absolute;left:50%;top:50%}a::before{width:68px;height:48px;margin:-24px 0 0 -34px;border-radius:12px;background:#2563eb}a::after{margin:-11px 0 0 -7px;border-style:solid;border-width:11px 0 11px 19px;border-color:transparent transparent transparent #fff}a:focus-visible{outline:3px solid #2563eb;outline-offset:-3px}</style><a href='https://www.youtube.com/embed/y3Fcx-WGWnA?autoplay=1'><img src='/docs-assets/upload-a-file-video-thumbnail.jpg' alt='Video abspielen'></a>"
    title="2anki: make Anki cards from your Notion toggles in 30 seconds"
    allow="autoplay *; fullscreen *; encrypted-media *; picture-in-picture *; clipboard-write *"
    allowfullscreen
    width="100%"
    style="aspect-ratio: 16 / 9; border: 0; border-radius: var(--radius-md);"
  ></iframe>
</figure>

Der Upload funktioniert ohne Konto. Du wirfst eine Datei hinein, 2anki baut das Deck, und du lädst eine `.apkg` herunter. Gut für einmalige Konvertierungen oder Quellen, die nicht in Notion liegen.

Ohne Konto ist jede Konvertierung auf 21 Karten begrenzt. Registriere ein kostenloses Konto, um 100 Karten pro Monat über alle Konvertierungswege zu bekommen. Siehe [Grenzen und Kontingente](/documentation/help/limits/).

**Plan:** Kostenlos (anonym, keine Anmeldung nötig)

## Wann Upload statt Notion verbinden

Lade hoch, wenn:

- Die Quelle ein PDF, eine Foliensammlung, eine Tabelle, eine CSV oder eine Markdown-Datei ist.
- Du keinen Notion-Workspace hast oder die Seite nicht in Notion liegt.
- Du eine schnelle Einmal-Konvertierung willst und keine künftigen Änderungen ins Deck fließen sollen.

Nutze [Notion verbinden](/documentation/start-here/connect-notion/), wenn die Quelle eine Notion-Seite ist und das Deck sich beim Bearbeiten aktualisieren soll.

## Eine Datei hineinwerfen

1. Geh zu [2anki.net/upload](https://2anki.net/upload/).
2. Wenn du Kartenoptionen ändern möchtest, klick auf **Kartenoptionen**, bevor du die Datei hinzufügst. Die Standardwerte sind für die erste Nutzung abgestimmt: siehe [Kartenoptionen](/documentation/cards/card-options/) für die Bedeutung jeder Option.
3. Zieh deine Datei auf den Ablagebereich, oder klick auf **Dateien auswählen**, um eine auszuwählen. 2anki beginnt sofort mit dem Deck. Du musst keine Schaltfläche drücken.
4. Wenn das Deck fertig ist, wird die `.apkg` von selbst heruntergeladen. Falls nicht, klick auf **Stapel herunterladen**.
5. Öffne die Datei in Anki. Siehe [Öffne dein Deck in Anki](/documentation/start-here/open-in-anki/).

## Von Dropbox oder Google Drive hochladen

Wenn deine Datei in einem Cloud-Speicher liegt, musst du sie nicht erst herunterladen.

- **Dropbox**: klick auf **Choose from Dropbox** im Upload-Bildschirm, melde dich einmal an, und wähle die Datei. Die Auswahl unterstützt dieselben Formate wie der reguläre Upload.
- **Google Drive**: klick auf **Choose from Google Drive**. Du kannst jede Datei wählen, die 2anki akzeptiert, plus native Google Docs, Sheets und Slides. Native Google-Dateien werden zuerst in eine Aufzählungs-Gliederung umgewandelt. Siehe [Häufige Probleme](/documentation/help/common-problems/#my-google-doc-converted-to-0-cards) für die Struktur, die Karten erzeugt.

Beide Schaltflächen sind nur sichtbar, wenn die Integration für die Seite, auf der du bist, konfiguriert ist. Wenn du sie nicht siehst, zieh die Datei stattdessen von deinem Computer hinein.

:::tip
Toggle-Listen ergeben die saubersten Karten. Wenn deine Quelle einfacher Fließtext ist, funktioniert die Konvertierung trotzdem, aber du bekommst bessere Ergebnisse aus einer Struktur, in der jede Karte ein Toggle, ein Aufzählungspaar oder eine Zeile ist.
:::

## Unterstützte Typen

Die vollständige Tabelle der Formate und Grenzen findest du unter [Dateiformate](/documentation/reference/file-formats/). Kurzfassung:

- **Notion-HTML-Export** (`.zip`): das `.zip`, das Notion dir gibt, wenn du mit „HTML“ + „Include subpages“ exportierst.
- **HTML**: eine einzelne `.html`-Datei oder ein Ordner davon.
- **Markdown**: `.md`, einschließlich Obsidian-Vaults.
- **CSV / XLSX**: eine Zeile pro Karte.
- **PDF**: eine Karte pro Überschrift, wenn das PDF vor allem aus Text besteht. Kann 2anki so keine Karten machen (bei einem Scan, Folien mit wenig Text oder einem Bild auf jeder Seite oder Text, der in sehr viele winzige Karten zerfällt), lässt dich die Upload-Seite wählen: **Zwei Seiten pro Karte**, **Eine Karte pro Seite** oder, für eine einzelne Datei im kostenpflichtigen Plan, **Karten mit KI erstellen**. Schalte **Text aus PDFs extrahieren** ein, damit auch Folien mit Text eine Karte pro Überschrift ergeben.
- **PPT / PPTX**: eine `.pptx` ergibt eine Karte pro Folie: Der Folientitel ist die Vorderseite; Stichpunkte, Folienbild und Notizen die Rückseite. Eine Präsentation ganz ohne Text oder eine ältere `.ppt`-Datei wird zu Bildkarten: Folie 1 ist die Vorderseite, Folie 2 die Rückseite und so weiter.

Wirf das falsche Format hinein, und 2anki sagt es dir. Die Fehlermeldung nennt die unterstützten Typen, damit du nicht raten musst.

## Was mit deiner Datei passiert

Wir brauchen die Datei nur so lange, um sie zu konvertieren. Danach:

- **Anonyme und kostenlose Konto-Uploads**: die temporären Arbeitsdateien werden innerhalb von zwei Stunden gelöscht. Die `.apkg` wird direkt als Antwort zurückgeschickt, wir behalten also keine Kopie.
- **Claude-KI-Uploads und Notion-Konvertierungen** werden in deinem Konto gespeichert, damit du sie unter **Meine Stapel** erneut herunterladen kannst. Kostenlose Konten: innerhalb von 24 Stunden entfernt. Abo: behalten, solange dein Abo aktiv ist. Lifetime: unbegrenzt behalten.
- Wir lesen deine Inhalte aus keinem anderen Grund als dem Bau deines Decks. Wir trainieren keine Modelle damit.

Die ganze Geschichte findest du in der [Datenschutzerklärung](/documentation/reference/privacy). Die harten Zahlen stehen unter [Grenzen und Kontingente](/documentation/help/limits/).
