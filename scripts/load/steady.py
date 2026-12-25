"""What `load_test.py routes --check` ignores when it compares two answers."""
import base64
import json
import re

GAVE_UP = b'"reason":"deadline"'  # a cost answer that ran out of time and leaves something out


def without_formats(cursor):
    """A Catalog cursor's contents but for its signature and the token of the code and rules that judged the Formats."""
    try:
        data = json.loads(base64.urlsafe_b64decode(cursor + b'=' * (-len(cursor) % 4))[:-32])
        data['context'][-1][1] = 'formats'
    except (ValueError, KeyError, IndexError, TypeError):  # made some other way, so all of it counts
        return cursor
    return json.dumps(data).encode()


def steady(body, own_cursors=False):
    """An answer without what differs every time it is made: the random ids that tie the lines of one need together, numbered here in
    the order they appear, and the digits of when a Format check ran. Anything else about them, such as how a time is written, still counts.
    `own_cursors`: this is a Catalog page, whose cursor names the Format code of the side that made it."""
    if b'"need_groups"' in body:
        ids = {}
        body = re.sub(rb'"[0-9a-f]{32}"', lambda found: b'"<id %d>"' % ids.setdefault(found[0], len(ids)), body)
    if own_cursors:
        body = re.sub(rb'"next_cursor":"([^"]*)"', lambda found: b'"next_cursor":' + without_formats(found[1]), body)
    return re.sub(rb'"computed_at":"[^"]*"', lambda found: re.sub(rb'\d', b'0', found[0]), body)
