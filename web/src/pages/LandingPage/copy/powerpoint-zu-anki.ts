import type { LandingCopy } from '../types';

const powerpointZuAnkiCopy: LandingCopy = {
  pathname: '/powerpoint-zu-anki',
  htmlLang: 'de',
  alternates: [
    { hreflang: 'en', href: 'https://2anki.net/powerpoint-to-anki/' },
    { hreflang: 'de', href: 'https://2anki.net/powerpoint-zu-anki/' },
    { hreflang: 'x-default', href: 'https://2anki.net/powerpoint-to-anki/' },
  ],
  title: 'PowerPoint zu Anki: Vorlesungsfolien als Karteikarten | 2anki',
  description:
    'Lade eine .pptx hoch und 2anki macht aus dem Text deiner Folien einen Anki-Stapel. Funktioniert auch mit Google-Slides-Exporten.',
  h1: 'Aus PowerPoint-Folien Anki-Karteikarten machen',
  subhead:
    'Lade eine .pptx mit deinen Vorlesungsfolien hoch, und 2anki liest den Text auf den Folien und baut einen Anki-Stapel, den du bearbeiten kannst.',
  steps: [
    {
      title: 'Folien hochladen',
      body: 'Zieh deine .pptx hierher, ob eine native PowerPoint-Datei oder ein Google-Slides-Export.',
    },
    {
      title: '2anki liest deine Folien',
      body: 'Titel, Aufzählungen und Fließtext werden zu Karten. Meist ein paar Sekunden.',
    },
    {
      title: 'In Anki öffnen',
      body: 'Lade die .apkg-Datei herunter und öffne sie per Doppelklick. Deine Karten sind sofort lernbereit.',
    },
  ],
  formats: [
    'PowerPoint',
    'PDF',
    'Notion',
    'Word',
    'Markdown',
    'Quizlet',
    'CSV',
  ],
  whatComesAcross: [
    {
      title: 'Folientext wird zu Karten',
      body: 'Titel, Aufzählungspunkte und Fließtext jeder Folie werden zu Karten, die du in Anki bearbeiten und umsortieren kannst.',
    },
    {
      title: 'Bilder bleiben erhalten',
      body: 'Eingebettete Abbildungen und Diagramme von deinen Folien werden in die Karte übernommen.',
    },
    {
      title: 'Richtige Notiztypen',
      body: 'Basic und Vorder-/Rückseite landen im passenden Anki-Notiztyp, damit der Import sauber ist.',
    },
    {
      title: 'Referentennotizen kommen mit',
      body: 'Was im Notizenbereich einer Folie steht, landet auf der Rückseite ihrer Karte.',
    },
    {
      title: 'Für Medizin, Pflege und Examen gebaut',
      body: 'Ob Physikum, Hammerexamen oder Pflegeexamen: Lade deine Vorlesungsfolien hoch und lerne aus dem Material deiner eigenen Dozenten statt aus einem Stapel von der Stange.',
    },
  ],
  faqs: [
    {
      q: 'Welcher Folieninhalt wird zur Karte?',
      a: 'Jede Folie wird zu einer Karte. Der Folientitel steht auf der Vorderseite, die Aufzählungen, ein Bild der Folie und deine Referentennotizen auf der Rückseite. Eine Folie ohne Titel nimmt ihre erste Textzeile als Vorderseite. Hat keine Folie im Deck Text, werden die Folien stattdessen paarweise kombiniert: eine Folie auf der Vorderseite, die nächste auf der Rückseite.',
    },
    {
      q: 'Werden meine Referentennotizen übernommen?',
      a: 'Ja. Deine Referentennotizen landen auf der Rückseite der Folienkarte, unter den Aufzählungen und dem Bild der Folie. Du musst sie vorher nicht auf die Folie kopieren.',
    },
    {
      q: 'Funktioniert das mit Folien aus Google Slides?',
      a: 'Ja. Wähle in Google Slides Datei, dann Herunterladen, dann Microsoft PowerPoint (.pptx). Lade diese Datei hier hoch, und sie wird genauso konvertiert wie eine native PowerPoint-Datei.',
    },
    {
      q: 'Was passiert mit Folien, die nur aus einem Bild bestehen?',
      a: 'Hat das Deck auf anderen Folien Text, wird eine Folie, die nur aus einem Bild besteht, trotzdem zu einer eigenen Karte mit diesem Bild auf der Vorderseite. Füge ihr Referentennotizen hinzu, wenn auf der Rückseite eine Antwort stehen soll. Besteht jede Folie nur aus Bildern, werden die Folien paarweise kombiniert: eine auf der Vorderseite, die nächste auf der Rückseite. Wird etwas nicht so übernommen, wie du es dir wünschst, schick uns die Datei an support@2anki.net.',
    },
  ],
  relatedLinks: [
    { label: 'Aus einem PDF Karten machen', href: '/pdf-zu-anki/' },
    { label: 'Notion-Seiten zu Anki', href: '/notion-zu-anki/' },
    { label: 'Alle Konverter ansehen', href: '/convert/' },
  ],
};

export default powerpointZuAnkiCopy;
