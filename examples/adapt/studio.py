# Trial policy A. Charge each started half-hour after the free allowance.
def studio(length: int, bonus: int, price: int, /):
    if length < 1 or length > 180 or bonus < 0 or bonus > 30 or price < 100 or price > 600:
        raise ValueError()
    billable = max(0, length - bonus)
    count = (billable + 29) // 30
    return {"count": count, "due": count * price, "elapsed": billable}


def completed(length: int, bonus: int, price: int, /):
    if length < 1 or length > 180 or bonus < 0 or bonus > 30 or price < 100 or price > 600:
        raise ValueError()
    billable = max(0, length - bonus)
    count = billable // 30
    return {"count": count, "due": count * price, "elapsed": billable}
