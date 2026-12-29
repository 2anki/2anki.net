import type { LandingCopy } from '../types';

const notionZuAnkiCopy: LandingCopy = {
  galleryBadge: true,
  pathname: '/notion-zu-anki',
  htmlLang: 'de',
  alternates: [
    { hreflang: 'en', href: 'https://2anki.net/notion-to-anki/' },
    { hreflang: 'de', href: 'https://2anki.net/notion-zu-anki/' },
    { hreflang: 'x-default', href: 'https://2anki.net/notion-to-anki/' },
  ],
  title: 'Notion zu Anki: Karteikarten in Sekunden | 2anki',
  description:
    'Verbinde Notion einmal und mach aus jeder Seite einen Anki-Stapel: Toggles werden zu Karten, Bilder und Formeln bleiben erhalten. Kostenlos, ohne Add-on.',
  h1: 'Notion zu Anki: deine Notizen werden zu Karteikarten fürs Studium',
  subhead:
    'Verbinde Notion einmal, wähle eine Seite und lade einen fertigen Anki-Stapel herunter. Deine Toggles werden zu Vorder- und Rückseite, ohne Add-on und ohne Copy-and-paste.',
  steps: [
    {
      title: 'Notion verbinden',
      body: 'Melde dich an und verbinde deinen Notion-Workspace einmalig. 2anki liest nur die Seiten, die du auswählst.',
    },
    {
      title: 'Seite auswählen',
      body: 'Such deine Lernseite in 2anki und wähle sie aus: Anatomie, Pharmakologie, Mikrobiologie, egal welches Fach.',
    },
    {
      title: 'In Anki öffnen',
      body: 'Lade die .apkg-Datei herunter und öffne sie per Doppelklick. Deine Karten sind sofort lernbereit.',
    },
  ],
  formats: [
    'Notion',
    'PDF',
    'Word',
    'Markdown',
    'PowerPoint',
    'Quizlet',
    'CSV',
  ],
  whatComesAcross: [
    {
      title: 'Toggles werden zu Karten',
      body: 'Jede Umschaltliste (Toggle) wird eine Karte: die Überschrift ist die Frage, der aufgeklappte Inhalt die Antwort.',
    },
    {
      title: 'Bilder und Diagramme bleiben',
      body: 'Anatomie-Schemata, EKG-Streifen und beschriftete Abbildungen werden in die Karte eingebettet.',
    },
    {
      title: 'Formeln und Codeblöcke',
      body: 'LaTeX-Formeln und Codeblöcke behalten ihre Formatierung. Das ist wichtig für Biochemie und Statistik.',
    },
    {
      title: 'Cloze bleibt anklickbar',
      body: 'Lückentext aus Notion wird zu klickbaren Cloze-Karten in Anki.',
    },
    {
      title: 'Für Medizin, Pflege und Examen gebaut',
      body: 'Ob Physikum, Hammerexamen oder Pflegeexamen: Die stärksten Karten baust du aus deinem eigenen Material. Leg deine Anatomie-, Pharmakologie- und Mikrobiologie-Notizen in Notion an, strukturiere sie mit Toggles, und 2anki macht daraus einen lernbereiten Anki-Stapel. So paukst du genau das, was in deinen Vorlesungen und Skripten steht, statt einen fertigen Stapel von der Stange.',
    },
  ],
  faqs: [
    {
      q: 'Funktioniert das mit Toggles und Callouts?',
      a: 'Ja. Toggles werden zu Vorder- und Rückseite, auch Toggles in einem Callout. Ein Callout in einem Toggle erscheint auf der Rückseite. Wenn ein Blocktyp nicht so übernommen wird, wie du es dir wünschst, schick uns die Seite an support@2anki.net und wir schauen es uns an.',
    },
    {
      q: 'Brauche ich einen Notion-Integrations-Token?',
      a: 'Du musst keinen Token kopieren. Melde dich bei 2anki an, öffne den Notion-Bereich und klick auf „Mit Notion verbinden“. Du wählst, welche Seiten du mit 2anki teilst, wir lesen nur diese, und du kannst den Zugriff jederzeit in deinen Notion-Einstellungen widerrufen.',
    },
    {
      q: 'Was passiert mit Bildern und Formeln?',
      a: 'Beides bleibt erhalten. Bilder werden in die Karte eingebettet, LaTeX-Formeln und Codeblöcke behalten ihre Formatierung. Wenn ein Bild nicht heruntergeladen werden kann, kommt die Karte trotzdem an, nur ohne das Bild, und die Download-Seite zeigt dir, wie viele fehlen.',
    },
    {
      q: 'Aktualisiert sich der Stapel, wenn ich die Notion-Seite später ändere?',
      a: 'Eine einmalige Konvertierung ist eine Momentaufnahme. Wandle die Seite in 2anki noch einmal um, und du erhältst einen frischen Stapel mit deinen Änderungen.',
    },
    {
      q: 'Gibt es fertige Medizin-Decks zum Herunterladen?',
      a: 'Nein, und das ist Absicht. Am besten lernst du mit Karten aus deinem eigenen Material: deinen Vorlesungen, deinen Skripten, deiner Struktur. 2anki macht aus deinen Notion-Seiten Karten; einen fertigen Stapel von der Stange bekommst du hier bewusst nicht.',
    },
  ],
  relatedLinks: [
    { label: 'Karten aus einem PDF', href: '/pdf-zu-anki/' },
    { label: 'Alle Konverter ansehen', href: '/convert/' },
  ],
};

export default notionZuAnkiCopy;
