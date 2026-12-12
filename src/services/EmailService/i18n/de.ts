import { DeepPartial, EmailStrings } from './types';

export const de: DeepPartial<EmailStrings> = {
  magicLinkLogin: {
    subject: 'Dein 2anki-Anmeldelink',
    heading: 'Bei 2anki.net anmelden',
    description:
      'Klicke auf die Schaltfläche unten, um dich bei deinem Konto anzumelden.',
    cta: 'Anmelden',
    text: 'Melde dich mit diesem Link bei deinem 2anki-Konto an: {{link}}',
  },
  magicLinkReset: {
    subject: 'Setze dein 2anki-Passwort zurück',
    heading: 'Setze dein 2anki.net-Passwort zurück',
    description:
      'Klicke auf die Schaltfläche unten, um dein Passwort zurückzusetzen.',
    cta: 'Passwort zurücksetzen',
    text: 'Setze dein 2anki-Passwort mit diesem Link zurück: {{link}}',
  },
  magicLinkShared: {
    expiry: 'Dieser Link läuft in 15 Minuten ab.',
    disclaimer:
      'Nicht angefordert? Ignoriere diese Nachricht. An deinem Konto wird nichts geändert.',
  },
  deckReady: {
    subject: 'Dein Stapel «{{filename}}» ist fertig',
    subjectUntitled: 'Dein Stapel ist fertig',
    untitledDeck: 'Unbenannter Stapel',
    heading: 'Dein Stapel ist fertig',
    bodyAttached:
      'Dein umgewandelter Stapel hängt an dieser E-Mail. Importiere ihn in Anki, um mit dem Lernen zu beginnen.',
    bodyTrouble: 'Probleme? Antworte auf diese E-Mail.',
    disclaimerPrefix:
      'Diese Konvertierung nicht angefordert? Kontaktiere uns unter ',
    disclaimerSuffix: '.',
    cardSingular: 'Karte',
    cardPlural: 'Karten',
    textReadyPrefix: 'Dein Stapel ist fertig: ',
    textAttached: '. Er hängt an dieser E-Mail.',
    bodyLink: 'Dein Stapel ist bereit zum Herunterladen.',
    linkAvailability:
      'Im kostenlosen Plan werden Stapel bei der täglichen Bereinigung um {{cleanupTime}} entfernt. Lade ihn also vorher herunter. Solange ein bezahlter Plan aktiv ist, bleibt er in deinem Konto.',
    cta: 'Stapel herunterladen',
    textLinkPrefix: '. Hier herunterladen: ',
  },
  reEngagement: {
    subject: 'Machst du Karten noch von Hand?',
    title: 'Machst du Karten noch von Hand?',
    heading: 'Machst du Karten noch von Hand?',
    body: 'Hallo {{name}}, du hast dich vor ein paar Tagen bei 2anki angemeldet, aber noch keinen Stapel erstellt. Karten abzutippen ist der langsame Teil. 2anki verwandelt eine Notion-Seite oder eine hochgeladene Datei in unter einer Minute in einen Anki-Stapel.',
    videoCaption: 'Sieh dir an, wie es funktioniert (60 Sek.)',
    bodyPaste:
      'Füge eine Notion-Seiten-URL ein oder lade eine Datei auf 2anki.net hoch, um es auszuprobieren.',
    bodyReply:
      'Irgendwo hängen geblieben? Antworte auf diese E-Mail. Alexander liest jede einzelne.',
    cta: 'Ersten Stapel erstellen',
    text: 'Hallo {{name}},\n\nDu hast dich vor ein paar Tagen bei 2anki angemeldet, aber noch keinen Stapel erstellt. Karten abzutippen ist der langsame Teil. 2anki verwandelt eine Notion-Seite oder eine hochgeladene Datei in unter einer Minute in einen Anki-Stapel.\n\nFüge eine Notion-Seiten-URL ein oder lade eine Datei auf https://2anki.net hoch, um es auszuprobieren.\n\nIrgendwo hängen geblieben? Antworte auf diese E-Mail. Alexander liest jede einzelne.\n\nErsten Stapel erstellen: {{ctaUrl}}\n\nDas 2anki-Team',
    namelessRecipient: 'du',
  },
  inactivityWarning: {
    subjectWithConversion: 'Deine Stapel auf 2anki sind noch da',
    subjectNoConversion: 'Dein 2anki-Konto ist noch da',
    bodyWithConversion:
      'Dein letzter Stapel auf 2anki war {{deckName}}. Dein Konto ist bereit für die nächste Prüfung oder das nächste Kapitel. Füge einen Notion-Link ein oder lade eine Datei hoch, und du hast in unter einer Minute einen Stapel.',
    bodyNoConversion:
      'Du hast dich bei 2anki angemeldet, aber noch keinen Stapel erstellt. Wenn du so weit bist, füge einen Notion-Link ein oder lade eine Datei auf 2anki.net hoch. In unter einer Minute hast du einen Anki-Stapel.',
    passLine:
      'Brauchst du es nur für einen Endspurt? Ein Tagespass deckt einen ganzen Tag Konvertieren ab, ein Wochenpass eine ganze Woche. Einmal zahlen, kein Abo.',
    cta: '2anki öffnen',
    housekeepingWithConversion:
      'Wir löschen Konten, die 6 Monate inaktiv waren. Wenn du dich nicht innerhalb von 14 Tagen anmeldest, löschen wir dein Konto mit allem, was darin ist, auch deine Stapel auf 2anki. Stapel, die du schon in Anki heruntergeladen hast, bleiben in Anki. Eine Anmeldung genügt, und dein Konto bleibt erhalten.',
    housekeepingNoConversion:
      'Wir löschen Konten, die 6 Monate inaktiv waren. Wenn du dich nicht innerhalb von 14 Tagen anmeldest, löschen wir dein Konto. Eine Anmeldung genügt, und es bleibt erhalten.',
    signoff: 'Das 2anki-Team',
  },
  abandonedCheckout: {
    subject: 'Dein Bezahlvorgang bei 2anki ist nicht abgeschlossen',
    title: 'Dein Bezahlvorgang ist nicht abgeschlossen',
    bodyStarted:
      'Du hast den Bezahlvorgang bei 2anki begonnen, aber nicht abgeschlossen. Dafür wurde dir nichts berechnet, und es wurde weder ein Abo noch ein Pass gestartet.',
    bodySnag:
      'Die meisten, die hier aufhören, sind beim Bezahlen auf ein Problem gestoßen, nicht auf einen Sinneswandel. Wenn etwas nicht funktioniert hat oder du eine Frage hast, antworte auf diese E-Mail. Alexander liest jede einzelne.',
    cta: 'Zurück zum Bezahlvorgang',
    signoff: 'Das 2anki-Team',
  },
  passEnding: {
    subject: 'Dein {{passLabel}} endet morgen',
    title: 'Dein {{passLabel}} endet morgen',
    intro:
      'Dein {{passLabel}} endet in etwa einem Tag. Hier ist, was als Nächstes mit deinem Konto passiert, in zwei Varianten.',
    withoutPlanHeading: 'Ohne Plan',
    withoutPlan1:
      'Morgen: Das kostenlose Limit ist zurück. 100 Karten pro Monat.',
    withoutPlan2:
      'Nächste Woche: Eine Vorlesung, die 140 Karten ergibt, wird nicht umgewandelt. Sie wartet auf den nächsten Monat oder auf einen weiteren Pass.',
    withoutPlan3: 'Prüfungswoche: ein weiterer Pass, am Abend zuvor gekauft.',
    withPlanHeading: 'Mit Pro',
    withPlan1:
      'Morgen: gleicher Login, gleiche Stapel, keine Lücke. Kein Kartenlimit.',
    withPlan2: 'Nächste Woche: Jede Umwandlung kommt vollständig heraus.',
    withPlan3: 'Prüfungswoche: nichts zu kaufen.',
    ctaIntro:
      'Um die zweite Variante zu bekommen, starte Pro, bevor dein Pass endet. Jederzeit kündbar.',
    cta: 'Pro starten',
    otherPasses:
      'Lieber wieder ein Pass? Auf der Preisseite gibt es den Day Pass, den Week Pass und den Semester Pass. Einmal zahlen, nichts Wiederkehrendes.',
    replyLine:
      'Eine Umwandlung sieht nicht richtig aus? Antworte auf diese E-Mail. Alexander liest jede einzelne.',
    signoff: 'Das 2anki-Team',
  },
  semesterPassEnding: {
    subject: 'Verlängere deinen Semester Pass, bevor er am {{endDate}} endet',
    title: 'Verlängere deinen Semester Pass, bevor er am {{endDate}} endet',
    intro:
      'Dein Semester Pass endet am {{endDate}}. Hier ist, was als Nächstes mit deinem Konto passiert, in zwei Varianten.',
    withoutPlanHeading: 'Ohne Verlängerung',
    withoutPlan1:
      'Nach dem Ende: Das kostenlose Limit ist zurück. 100 Karten pro Monat.',
    withoutPlan2:
      'Nächste Woche: Eine Vorlesung, die 140 Karten ergibt, wird nicht umgewandelt. Sie wartet auf den nächsten Monat.',
    withoutPlan3: 'Prüfungswoche: ein neuer Pass, am Abend zuvor gekauft.',
    withPlanHeading: 'Mit Verlängerung',
    withPlan1:
      'Nach dem Ende: Die nächsten 120 Tage beginnen. Gleicher Login, gleiche Stapel, keine Lücke.',
    withPlan2: 'Nächste Woche: Jede Umwandlung kommt vollständig heraus.',
    withPlan3: 'Prüfungswoche: nichts zu kaufen.',
    ctaIntro:
      'Verlängere, bevor dein Pass endet. Der Button öffnet deine Kontoseite. Dort startest du die Verlängerung. Eine Verlängerung ist eine einmalige Zahlung. Nichts verlängert sich von selbst.',
    cta: 'Semester Pass verlängern',
    otherPasses:
      'Lieber ein Plan ohne Enddatum? Pro hat kein Kartenlimit und ist jederzeit kündbar. Du startest es auf der Preisseite.',
    replyLine:
      'Eine Umwandlung sieht nicht richtig aus? Antworte auf diese E-Mail. Alexander liest jede einzelne.',
    signoff: 'Das 2anki-Team',
  },
  semesterRenewal: {
    subject: 'Dein Semester Pass endet am {{endDate}}',
    title: 'Dein Semester Pass endet am {{endDate}}',
    intro: 'Dein Semester Pass endet am {{endDate}}.',
    renewBody:
      'Verlängere ihn jetzt, und die nächsten 120 Tage beginnen, sobald dein aktueller Pass endet. Du verlierst keinen Tag. Login und Stapel bleiben, wie sie sind.',
    oneTime:
      'Eine Verlängerung ist eine einmalige Zahlung. Nichts verlängert sich von selbst.',
    cta: 'Semester Pass verlängern',
    ctaNote:
      'Der Button öffnet deine Kontoseite. Dort startest du die Verlängerung.',
    replyLine: 'Fragen zu deinem Pass? Antworte auf diese E-Mail.',
    signoff: 'Das 2anki-Team',
  },
  aiGiftReminder: {
    subject: 'Deine {{credits}} kostenlosen KI-Credits enden am {{endDay}}',
    title: 'Deine {{credits}} kostenlosen KI-Credits enden am {{endDay}}',
    intro:
      'Du hast noch {{credits}} kostenlose KI-Credits bei 2anki. Sie enden am {{endDate}}.',
    whatFor:
      'Lade Notizen, eine PDF oder Folien hoch, und Claude schreibt die Karteikarten.',
    cta: 'Datei hochladen',
    replyLine: 'Fragen? Antworte auf diese E-Mail.',
    signoff: 'Das 2anki-Team',
  },
  subscriptionResumingSoon: {
    subject: 'Dein 2anki-Abo läuft ab dem {{resumeDate}} weiter',
    heading: 'Dein Abo läuft ab dem {{resumeDate}} weiter',
    body: 'Die Pause deines 2anki.net-Abos endet am {{resumeDate}}. Ab dann werden automatisch wieder {{amount}} pro Monat abgebucht.',
    bodyAtRegularPrice:
      'Die Pause deines 2anki.net-Abos endet am {{resumeDate}}. Ab dann wird automatisch wieder dein regulärer Preis abgebucht.',
    nothingToDo:
      'Wenn du weitermachen willst, musst du nichts tun. Deine Stapel und Einstellungen sind genau so, wie du sie verlassen hast.',
    cancelPrefix:
      'Wenn du stattdessen kündigen willst, geh vor dem {{resumeDate}} auf deine',
    cancelLink: 'Kontoseite',
    cancelSuffix:
      '. Eine Kündigung während der Pause beendet dein Abo sofort, und dir wird nichts mehr berechnet.',
    replyLine: 'Fragen? Antworte auf diese E-Mail.',
  },
  commercialShared: {
    unsubscribe: 'Keine E-Mails wie diese? Abmelden',
  },
};
