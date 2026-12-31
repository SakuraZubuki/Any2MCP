# Roll-up poster cutter. All dimensions are in millimetres.
# Leave a fixed 12 mm strip for the hanging rail.
def full_margin(hem: int, height: int, width: int):
    return {
        "cut_height": height + 2 * hem + 12,
        "cut_width": width + 2 * hem,
        "offcut": 1000 - width - 2 * hem,
    }


def compact_margin(hem: int, height: int, width: int):
    hem = min(hem, 10)
    return {
        "cut_height": height + 2 * hem + 12,
        "cut_width": width + 2 * hem,
        "offcut": 1000 - width - 2 * hem,
    }
