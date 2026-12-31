# Three alternative policies for a single desk activated partway through
# a calendar month. All amounts are nonnegative integer cents.
def prorate(monthly: int, days: int, start: int, /):
    if monthly < 1 or days < 28 or days > 31 or start < 1 or start > days:
        raise ValueError()
    count = days - start + 1
    due = (monthly * count + days // 2) // days
    return {"due": due, "count": count, "waived": monthly - due}


def truncate(monthly: int, days: int, start: int, /):
    if monthly < 1 or days < 28 or days > 31 or start < 1 or start > days:
        raise ValueError()
    count = days - start + 1
    due = monthly * count // days
    return {"due": due, "count": count, "waived": monthly - due}


def next_day(monthly: int, days: int, start: int, /):
    if monthly < 1 or days < 28 or days > 31 or start < 1 or start > days:
        raise ValueError()
    count = days - start
    due = (monthly * count + days // 2) // days
    return {"due": due, "count": count, "waived": monthly - due}
