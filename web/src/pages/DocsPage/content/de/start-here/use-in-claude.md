---
title: 2anki in Claude oder ChatGPT nutzen
description: Den 2anki-MCP-Server verbinden und Anki-Decks direkt aus einem Gespräch bauen.
---

2anki läuft als MCP-Connector, sodass ein KI-Assistent deine Anki-Decks für dich bauen kann. Füge Vorlesungsnotizen in ein Gespräch ein, frag nach Karteikarten, und bekomm einen Download-Link für eine fertige `.apkg`, ohne den Chat zu verlassen.

**Der Connector steht jedem angemeldeten Konto offen.** Melde dich auf [2anki.net](https://2anki.net/) an, füge den Connector hinzu und bestätige die Zustimmungsseite einmal. Kostenlose Konten behalten ihr monatliches Kartenlimit; bezahlte Pläne haben kein monatliches Kartenlimit, und Fotos nutzen KI-Credits.

## Mit Claude verbinden

2anki steht im Connector-Verzeichnis von Claude, du musst also keine Serveradresse kopieren.

<figure>
  <iframe
    srcdoc="<style>html,body{margin:0;height:100%;overflow:hidden}a,img{display:block;width:100%;height:100%}img{object-fit:cover}a:focus-visible{outline:3px solid #fff;outline-offset:-3px}</style><a href='https://www.youtube.com/embed/XKSDJBa8zas?autoplay=1'><img src='/docs-assets/claude-video-thumbnail.jpg' alt='Video abspielen'></a>"
    title="2anki: so bringst du claude.ai bei, Anki-Karteikarten zu erstellen (Video auf Englisch)"
    allow="autoplay *; fullscreen *; encrypted-media *; picture-in-picture *; clipboard-write *"
    allowfullscreen
    width="100%"
    style="aspect-ratio: 16 / 9; border: 0; border-radius: var(--radius-md);"
  ></iframe>
</figure>

<ol class="steps">
<li>

**2anki finden.** Öffne [2anki im Connector-Verzeichnis von Claude](https://claude.ai/directory/ea082a6a-58ae-49d8-a8f2-c3d72fa8af35) oder such im Verzeichnis nach „Anki".

</li>
<li>

**Verbinden.** Verbinde 2anki über seinen Eintrag im Verzeichnis.

</li>
<li>

**Anmelden.** Claude öffnet eine 2anki-Anmelde- und Zustimmungsseite. Einmal bestätigen; die Verbindung bleibt über Gespräche hinweg bestehen.

</li>
<li>

**Nutzen.** Bitte Claude in einem beliebigen Gespräch um Karteikarten, etwa „mach aus diesen Notizen ein Anki-Deck". Claude ruft 2anki auf und antwortet mit einem Download-Link für die `.apkg`.

</li>
</ol>

**Du nutzt einen anderen MCP-Client als Claude oder ChatGPT?** Füge `https://2anki.net/mcp` als Custom Connector oder Remote-MCP-Server hinzu; die Anmeldung läuft über OAuth. Die [MCP-Connector-Referenz](/documentation/reference/mcp/) listet Tools und Limits auf.

## Mit ChatGPT verbinden

2anki steht im Plugin-Verzeichnis von ChatGPT, du musst also keine Serveradresse kopieren.

<ol class="steps">
<li>

**2anki finden.** Öffne [2anki im Plugin-Verzeichnis von ChatGPT](https://chatgpt.com/plugins/plugin_asdk_app_6ade511a47408191aa79055227166afe) oder such im Plugin-Verzeichnis nach „2anki".

</li>
<li>

**Verbinden.** Verbinde 2anki über seinen Eintrag im Verzeichnis.

</li>
<li>

**Anmelden.** ChatGPT öffnet die 2anki-Anmelde- und Zustimmungsseite. Einmal bestätigen.

</li>
<li>

**Nutzen.** Bitte ChatGPT in einem Chat, 2anki zu verwenden, etwa „mach mit 2anki aus diesen Notizen ein Anki-Deck". Die Antwort enthält einen Download-Link für die `.apkg`.

</li>
</ol>

## Was der Assistent kann

- Eingefügten Text, Notizen oder eine Dokument-Zusammenfassung in ein fertiges Deck mit Download-Link verwandeln
- Ein Foto handschriftlicher Notizen, einer Buchseite oder einer Folie in Karten konvertieren
- Notiztypen (Basic, umgekehrt, Lückentext) und Karten-Optionen wählen, inklusive Subdecks
- Die Karten eines Decks vor dem Download anzeigen
- Deine bereits erstellten Decks auflisten

Kostenlose Konten behalten ihr normales monatliches Kartenlimit; bezahlte Pläne haben kein monatliches Kartenlimit, und Fotos nutzen KI-Credits, mit denselben [Plänen und Limits](/documentation/reference/plans/) wie in der Web-App.

## Wenn etwas fehlschlägt

- Wenn die Anmeldung in einer Schleife hängt oder der Assistent meldet, dass er sich nicht anmelden kann: Stell sicher, dass du auf [2anki.net](https://2anki.net/) angemeldet bist, und verbinde 2anki dann erneut: in Claude über [seinen Eintrag im Verzeichnis](https://claude.ai/directory/ea082a6a-58ae-49d8-a8f2-c3d72fa8af35), in ChatGPT über [seinen Eintrag im Plugin-Verzeichnis](https://chatgpt.com/plugins/plugin_asdk_app_6ade511a47408191aa79055227166afe), in anderen Clients, indem du den Connector erneut hinzufügst.
- Wenn die Verbindung nicht mehr funktioniert: Trenne 2anki in den Connector-Einstellungen deines Assistenten und verbinde es dann erneut, um die Anmeldung neu zu starten.
- Alles andere: Schreib an [support@2anki.net](mailto:support@2anki.net).
