# Trial policy B. Return total cost, chargeable minutes and chargeable blocks.
def nearest(rate: int, booked: int, allowance: int, /):
    if rate < 100 or rate > 600 or booked < 1 or booked > 180 or allowance < 0 or allowance > 30:
        raise ValueError()
    elapsed = max(booked - allowance, 0)
    units = (elapsed + 15) // 30
    return rate * units, elapsed, units


def meter(rate: int, booked: int, allowance: int, /):
    if rate < 100 or rate > 600 or booked < 1 or booked > 180 or allowance < 0 or allowance > 30:
        raise ValueError()
    elapsed = max(booked - allowance, 0)
    units = elapsed // 30
    if elapsed % 30 > 0:
        units = units + 1
    return rate * units, elapsed, units
