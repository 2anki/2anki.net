"""The deck description written into exported decks."""

FREE_EXPORT_DESCRIPTION = 'Created with <a href="https://2anki.net/?ref=deck">2anki.net</a>'


def deck_description(payload):
    return FREE_EXPORT_DESCRIPTION if payload.get("freeExport") else ""
