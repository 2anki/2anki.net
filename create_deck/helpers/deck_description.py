FREE_EXPORT_DESCRIPTION = "Created with 2anki.net"


def deck_description(payload):
    return FREE_EXPORT_DESCRIPTION if payload.get("freeExport") else ""
