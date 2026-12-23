"""The owner's command for held cards (#945): scripts/riftbound_held_cards.py lists, shows, accepts and rejects them.

Most tests load a synthetic TCGCSV into a disposable database with the real job, run the command and read what it prints,
what it records and what the next load does. The ones on wording and codes need no database.
"""
import re
import shlex
import subprocess
import sys
from dataclasses import replace

import pytest

from app.games.riftbound.catalog import job, settle
from test_core_baseline import admin, databases  # noqa: F401
from test_riftbound_catalog_job import FIRST, source  # noqa: F401
from test_riftbound_catalog_plan import price, product, pull, run as plan_of
from test_riftbound_catalog_read_api import entry  # noqa: F401
from test_riftbound_ingest_to_catalog import api, migrated, writer_conn  # noqa: F401
from test_riftbound_migrate import ROOT

THETA, IOTA = 'Synthetic Theta (Mystery Art)', 'Synthetic Iota (Mystery Art)'
LOADED_THETA = (THETA, '901', '009', 'unspecified')


@pytest.fixture
def command(capsys):
    """Run the command and return what it printed. It must end with the exit code `code`."""
    def run(*argv, code=0):
        capsys.readouterr()
        assert settle.main(list(argv)) == code
        printed = capsys.readouterr()
        assert not printed.err
        return printed.out
    return run


@pytest.fixture
def load(api, source, command):  # noqa: F811
    """Load set 901 with these cards next to its Synthetic Zeta, as a new release would: with --force."""
    def run(*cards):
        source.group(901, [product(9000011, '001', 901, 'Synthetic Zeta'), *cards], [price(9000011, 'Foil')])
        assert job.main(['--force']) == 0
    return run


def theta(**fields):
    return product(9000013, '009', 901, THETA, **fields)


def iota(**fields):
    return product(9000014, '010', 901, IOTA, **fields)


def codes(shown):
    return re.findall(r'Code for the card as shown here: (\w{8})\n', shown)


def decisions(conn):
    with conn.transaction():
        return conn.execute('SELECT source_id,group_id,decision,note FROM riftbound_card_decision ORDER BY 1,2').fetchall()


def test_list_names_every_held_card_with_its_reasons(api, load, source, command):  # noqa: F811
    load(theta(), iota())
    assert command('list').splitlines()[:-1] == [
        'Held for review: 2',
        f'9000013 | {THETA} | number 009 | Synthetic Set 901 | version label not approved | not in the Catalog',
        f'9000014 | {IOTA} | number 010 | Synthetic Set 901 | version label not approved | not in the Catalog']
    # A loaded card whose text changes is held too, and sorts after the labels.
    source.answers['/tcgplayer/89/900/products']['results'][0] = product(
        9000001, '001', 900, 'Synthetic Alpha', Description='New.')
    load(theta())
    assert command('list').splitlines()[1:-1] == [
        f'9000013 | {THETA} | number 009 | Synthetic Set 901 | version label not approved | not in the Catalog',
        '9000001 | Synthetic Alpha | number 001 | Synthetic Set 900 | rules text differs | in the Catalog']
    assert api.shown() == FIRST


def test_nothing_held_and_nothing_decided(load, command):
    load()
    assert command('list') == 'Held for review: 0\n'
    assert command('list', '--decided') == 'Your decisions, newest first: 0\n'


def test_without_apply_nothing_is_recorded_and_the_printed_command_records_it(load, command, writer_conn):  # noqa: F811
    load(theta())
    shown = command('show', '9000013')
    [code] = codes(shown)
    assert f'accept 9000013 {code} --note "WHY"' in shown and f'reject 9000013 {code} --note "WHY"' in shown
    preview = command('accept', '9000013', code, '--note', " It's  a version of $Theta. ")
    assert 'This would record:' in preview and "note: It's a version of $Theta." in preview
    assert 'adds it to the Catalog as a version of "Synthetic Theta"' in preview
    assert 'does not need --force' in preview and 'Nothing changes on the site before that' in preview
    assert decisions(writer_conn) == [] and 'none yet' in command('show', '9000013')
    argv = shlex.split(preview.splitlines()[-1].partition('riftbound_held_cards.py ')[2])
    assert argv[-1] == '--apply'
    assert 'Recorded: 9000013 in Synthetic Set 901, accepted on ' in command(*argv)
    assert decisions(writer_conn) == [('9000013', 901, 'accept', "It's a version of $Theta.")]


def test_a_decision_waits_for_a_load_and_then_stays_settled(api, load, command, capsys):  # noqa: F811
    load(theta(), iota())
    for source_id, decision in (('9000013', 'accept'), ('9000014', 'reject')):
        [code] = codes(command('show', source_id))
        command(decision, source_id, code, '--note', 'A note.', '--apply')
    waiting = command('list').splitlines()
    assert waiting[1].endswith('you accepted it, which counts from the next card load')
    assert waiting[2].endswith('you rejected it, which counts from the next card load')
    assert 'It counts from the next card load' in command('show', '9000013') and api.shown() == FIRST
    assert command('list', '--decided').count('counts from the next card load') == 2

    assert job.main([]) == 0  # without --force
    for _ in range(2):
        assert api.shown() == sorted([*FIRST, LOADED_THETA])
        assert command('list') == 'Held for review: 0\n'
        newest, oldest = command('list', '--decided').splitlines()[1:3]
        assert newest.startswith(f'9000014 | {IOTA} | number 010 | Synthetic Set 901 | rejected on ')
        assert newest.endswith(' UTC, "A note." | settled | not in the Catalog')
        assert oldest.startswith('9000013 | ') and oldest.endswith(' | settled | in the Catalog')
        assert job.main(['--force']) == 0


def test_a_settled_decision_can_be_changed(api, load, command):  # noqa: F811
    load(theta())
    [code] = codes(command('show', '9000013'))
    command('reject', '9000013', code, '--note', 'Not a card.', '--apply')
    assert job.main([]) == 0 and api.shown() == FIRST

    settled = command('show', '9000013')  # no longer held, and still the same card
    assert 'Was held because: version label not approved' in settled and codes(settled) == [code]
    preview = command('accept', '9000013', code, '--note', 'It is.', '--apply')
    assert 'in place of your earlier decision: rejected on ' in preview and '"Not a card."' in preview
    assert 'counts from the next card load' in command('list', '--decided')
    assert job.main([]) == 0 and LOADED_THETA in api.shown()

    # A card in the Catalog stays there when the owner now rejects it.
    assert 'It stays in the Catalog' in command('reject', '9000013', code, '--note', 'It is not.', '--apply')
    assert job.main([]) == 0 and LOADED_THETA in api.shown() and command('list') == 'Held for review: 0\n'


def test_a_loaded_card_that_changed_shows_what_differs_and_stays_when_rejected(api, load, source, command):  # noqa: F811
    load()
    source.answers['/tcgplayer/89/900/products']['results'][0] = product(
        9000001, '001', 900, 'Synthetic Alpha', Description='Synthetic other rules.', Might='4')
    load()
    shown = command('show', '9000001')
    assert '<-- differs: "other" on this card, nothing on the other' in shown
    assert '4   <-- differs: none on the other card' in shown
    assert 'in the Catalog as "Synthetic Alpha", number 001, Synthetic Set 900' in shown
    preview = command('reject', '9000001', *codes(shown), '--note', 'A note.', '--apply')
    assert 'It stays in the Catalog, as "Synthetic Alpha", number 001, Synthetic Set 900.' in preview
    assert job.main([]) == 0 and api.shown() == FIRST and command('list') == 'Held for review: 0\n'


CHANGES = {'the card': [theta(Description='Newer rules.')],
           'only the reasons': [theta(), product(9000015, '009', 901, 'Synthetic Kappa')]}  # a new card has its number


@pytest.mark.parametrize('decided', [False, True], ids=['undecided', 'decided and loaded'])
@pytest.mark.parametrize('change', CHANGES)
def test_a_code_does_not_outlive_what_it_was_shown_for(load, command, writer_conn, change, decided):  # noqa: F811
    load(theta())
    [code] = codes(command('show', '9000013'))
    if decided:
        command('accept', '9000013', code, '--note', 'A note.', '--apply')
        assert job.main([]) == 0
    before = decisions(writer_conn)
    load(*CHANGES[change])
    for options in ([], ['--apply']):
        refusal = command('reject', '9000013', code, '--note', 'A newer note.', *options, code=4)
        assert 'Nothing was recorded' in refusal and refusal.rstrip().endswith('show 9000013')
    assert decisions(writer_conn) == before
    shown = command('show', '9000013')
    assert codes(shown) != [code] and ('It does not cover the card as it is held now' in shown) == decided
    if decided:
        assert 'held again since, so it needs a new decision' in command('list', '--decided')
    command('reject', '9000013', *codes(shown), '--note', 'A newer note.', '--apply')
    assert decisions(writer_conn) == [('9000013', 901, 'reject', 'A newer note.')]


def test_a_card_in_two_sets_is_shown_and_decided_for_each(api, load, source, command, writer_conn):  # noqa: F811
    source.answers['/tcgplayer/89/900/products']['results'].append(product(9000013, '009', 900, 'Synthetic Theta'))
    load(product(9000013, '009', 901, 'Synthetic Theta'))
    shown = command('show', '9000013')
    in_900, in_901 = codes(shown)
    assert in_900 != in_901 and shown.index('Synthetic Set 900') < shown.index('Synthetic Set 901')
    command('accept', '9000013', in_901, '--note', 'Only here.', '--apply')
    assert decisions(writer_conn) == [('9000013', 901, 'accept', 'Only here.')]
    assert job.main([]) == 0 and ('Synthetic Theta', '901', '009', 'unspecified') in api.shown()
    [_, held, _] = command('list').splitlines()
    assert held == '9000013 | Synthetic Theta | number 009 | Synthetic Set 900 | listed in two sets | in the Catalog'


def test_a_request_that_cannot_be_done_says_why_and_records_nothing(load, command, writer_conn):  # noqa: F811
    load(theta())
    [code] = codes(command('show', '9000013'))
    assert 'the note is empty' in command('accept', '9000013', code, '--note', ' \t', '--apply', code=2)
    for argv in (['show', '9999999'], ['accept', '9999999', code, '--note', 'A note.', '--apply']):
        assert 'No held or decided card has the ID 9999999' in command(*argv, code=2)
        argv[1] = '9000011'
        assert 'is in the Catalog. It is not held and you never decided about it' in command(*argv, code=2)
    assert decisions(writer_conn) == []


def test_a_load_that_is_saving_its_cards_stops_a_decision_but_not_a_look(load, command, writer_conn, monkeypatch):  # noqa: F811
    monkeypatch.setattr(settle, 'LOCK_TIMEOUT', '100ms')
    load(theta())
    writer_conn.execute('SELECT 1 FROM catalog_state FOR UPDATE')
    [code] = codes(command('show', '9000013'))
    command('accept', '9000013', code, '--note', 'A note.')
    refusal = command('accept', '9000013', code, '--note', 'A note.', '--apply', code=3)
    assert 'Nothing was recorded: a card load' in refusal
    writer_conn.rollback()
    assert decisions(writer_conn) == []


def held(*products):
    """The cards a first load of these products holds, as the command reads them. No database."""
    return [settle.Card(c.source_id, c.group_id, c.card_sha256, c.reasons, c.card, True, None, None)
            for c in plan_of(pull(list(products))).held]


def test_what_show_prints():
    plain = product(name='Synthetic Unit 01', Description='[KEYWORD] <em>(You may pay 1 Resource.)</em> Draw 1.', Might='3')
    [card] = held(plain, product(9000002, '002', name='Synthetic Unit 01 (Mystery Art)', Might='4',
                                 Description='Keyword Draw 2.'))
    run = f'{settle.COMMAND} %s 9000002 {card.code} --note "WHY"'
    assert settle.show_lines(card, [card]) == [
        '9000002  Synthetic Unit 01 (Mystery Art)',
        '  Set:              Synthetic Set 900',
        '  Number:           002',
        '  Held because:     version label not approved; card details differ; rules text differs',
        "  The load noted:   bracketed parts (Mystery Art) on proposed base name 'Synthetic Unit 01'",
        '  The load noted:   differs from the Card Identity it would join',
        '  Would join:       Synthetic Unit 01',
        '  Catalog now:      not in the Catalog',
        '  Your decision:    none yet',
        '  Domain:           none', '  Tag:              none', '  Card Type:        Unit',
        '  Energy Cost:      none', '  Power Cost:       none',
        '  Might:            4   <-- differs: 3 on the other card',
        '  Rules text:       Keyword Draw 2.',
        '  The other card, which it differs from: "Synthetic Unit 01", number 001',
        '  Its rules text:   [KEYWORD] (You may pay 1 Resource.) Draw 1.',
        '    <-- differs: "2." on this card, "1." on the other',
        f'  Code for the card as shown here: {card.code}',
        f'  To accept: {run % "accept"}', f'  To reject: {run % "reject"}',
        '  Each shows what it would record. It records only when you add --apply.']


def test_two_held_cards_that_disagree_name_each_other():
    cards = held(product(name='Synthetic Unit 01'),
                 product(9000002, '002', name='Synthetic Unit 01 (Alternate Art)', Description='Other rules.'))
    lines = settle.show_lines(cards[0], cards)
    assert '  Not shown here: another card it differs from (rules text differs). The load keeps at most one.' in lines
    named = '9000002 "Synthetic Unit 01 (Alternate Art)", number 002'
    assert f'  Other held cards of that name: {named}' in lines
    for decision in settle.WORDS:
        [line] = [x for x in settle.decision_lines(cards[0], cards, decision, 'A note.') if 'may load too' in x]
        assert named in line and settle.decision_lines(cards[0], cards[:1], decision, 'A note.').count(line) == 0


def test_a_reason_the_shown_card_does_not_explain_is_said():
    """A card can differ from several, and the load keeps one: here its text is the same as that one's."""
    [card] = held(product(name='Synthetic Unit 01'), product(9000002, '002', name='Synthetic Unit 01 (Mystery Art)', Might='4'))
    assert not any('Not shown here' in line for line in settle.show_lines(card, [card]))
    card = replace(card, reasons=(*card.reasons, 'identity_text_conflict'))
    lines = settle.show_lines(card, [card])
    assert '    The two rules texts count as the same.' in lines
    assert '  Not shown here: another card it differs from (rules text differs). The load keeps at most one.' in lines


def test_a_code_is_for_one_card_one_set_and_the_reasons_and_differences_shown():
    label = product(name='Synthetic Unit 01 (Mystery Art)')
    [alone] = held(label)
    [other], [third] = (held(label, product(9000002, '002', name='Synthetic Unit 01', Description=text))
                        for text in ('Other rules.', 'Third rules.'))
    [again] = held(label)
    assert alone.code == again.code and re.fullmatch('[0-9a-f]{8}', alone.code)
    assert alone.card_sha256 == other.card_sha256 == third.card_sha256
    assert other.reasons == third.reasons and len({alone.code, other.code, third.code}) == 3


def test_text_from_the_source_cannot_control_the_terminal(capsys):
    [card] = held(product(name='Synthetic \x1b[2JUnit\r\n 01 (Mystery\u202e Art)',
                          Description='Synthetic\x07 \x9b31mrules.\u2028Fake line'))
    settle.say(*settle.show_lines(card, [card]), settle.held_line(card))
    out = capsys.readouterr().out
    assert not re.search('[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e\u2028]', out)
    assert len(out.splitlines()) == len(settle.show_lines(card, [card])) + 1


def script(*argv, **env):
    done = subprocess.run([sys.executable, str(ROOT / 'scripts/riftbound_held_cards.py'), *argv], env=env,
                          stdin=subprocess.DEVNULL, capture_output=True, text=True, cwd=ROOT)
    assert 'Traceback' not in done.stderr
    return done.returncode, done.stdout


def test_the_script_needs_the_riftbound_database():
    pokemon = {'DATABASE_URL': 'postgresql://127.0.0.1:1/pokemon'}  # never a fallback
    assert script('list', **pokemon) == (1, 'RIFTBOUND_DATABASE_URL is not set\n')
    code, out = script('list', RIFTBOUND_DATABASE_URL='postgresql://user:hidden@127.0.0.1:1/none', **pokemon)
    assert code == 1 and '(OperationalError)' in out and 'hidden' not in out
    assert script('accept', '9000013', '12345678', **pokemon)[0] == 2  # no note
