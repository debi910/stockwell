"""Independent oracle for the books test: loads a beancount ledger written from Stockwell's Day Book export,
lets beancount check every transaction balances (and any balance assertions), and prints balances per account
at the dates asked for, as JSON on stdout.
Run with the venv python from /tmp/tools/books (beancount 3.x), isolated:  python -I oracle.py file.beancount d1,d2,...
"""
import json
import sys
from decimal import Decimal

from beancount import loader
from beancount.core import data


def main():
    path, dates = sys.argv[1], sys.argv[2].split(',')
    entries, errors, _ = loader.load_file(path)
    out = {'errors': [str(getattr(e, 'message', e))[:300] for e in errors], 'txns': 0, 'balances': {}}
    sums = {d: {} for d in dates}
    for e in entries:
        if not isinstance(e, data.Transaction):
            continue
        out['txns'] += 1
        total = Decimal(0)
        for p in e.postings:
            total += p.units.number
            for d in dates:
                if str(e.date) <= d:
                    sums[d][p.account] = sums[d].get(p.account, Decimal(0)) + p.units.number
        if total != 0:
            out['errors'].append('unbalanced %s %s %s' % (e.date, e.narration, total))
    out['balances'] = {d: {k: str(v) for k, v in m.items()} for d, m in sums.items()}
    json.dump(out, sys.stdout)


main()
