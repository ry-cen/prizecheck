"""What `load_test.py routes --check` ignores when it compares two answers."""
import re


def steady(body):
    """An answer without what differs every time it is made: the random ids that tie the lines of one need together, numbered here in
    the order they appear, and the digits of when a Format check ran. Anything else about them, such as how a time is written, still counts."""
    if b'"need_groups"' in body:
        ids = {}
        body = re.sub(rb'"[0-9a-f]{32}"', lambda found: b'"<id %d>"' % ids.setdefault(found[0], len(ids)), body)
    return re.sub(rb'"computed_at":"[^"]*"', lambda found: re.sub(rb'\d', b'0', found[0]), body)
