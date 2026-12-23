"""Small made-up Standard rules for tests, so an update to the committed standard.toml can't break them. Never copy such an
update here: the names and set ids are only examples, and set 24832 stays unlisted.
"""
from app.games.riftbound.formats.format_rules import load_rules

SAMPLE = '''format = "standard"
name = "Standard"
revision = 1
published = 2026-12-22
covers_from = 2026-11-23

[sizes]
legends = 1
main_deck = 40
sideboard = 10
runes = 12
battlefields = 3

[limits]
copies = 3
unique_copies = 1
signature_cards = 3

[extra_legends]
name = "Neeko, Blending In"
identity_key = "neeko, blending in"
up_to = 3

[[sets]]
id = "24344"
code = "OGN"
name = "Origins"
legal_from = 2026-11-23

[[sets]]
id = "24819"
code = "RAD"
name = "Radiance"
legal_from = 2026-11-23

[[bans]]
name = "Called Shot"
identity_key = "called shot"
banned_from = 2026-03-31
source = "https://example.com/first-bans"

[[bans]]
name = "Scrapheap"
identity_key = "scrapheap"
banned_from = 2026-03-31
source = "https://example.com/first-bans"

[[bans]]
name = "Dreaming Tree"
identity_key = "the dreaming tree"
banned_from = 2026-07-24
source = "https://example.com/july-bans"
'''
RULES = load_rules(SAMPLE.encode())
