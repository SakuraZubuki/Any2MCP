"""Produce one synthetic workbook on stdout with an independent writer."""
import io
import sys

rows = [
    ["编号", "展厅", "价格", "可借"],
    ["001", "兰亭 & 月  ", 10.1, True],
    ["002", "暮雪\n新展", 2.75, False],
]
output = io.BytesIO()
if sys.argv[1:] == ["openpyxl"]:
    from openpyxl import Workbook

    book = Workbook()
    for row in rows:
        book.active.append(row)
    book.save(output)
elif sys.argv[1:] == ["xlsxwriter"]:
    from xlsxwriter import Workbook

    with Workbook(output, {"in_memory": True}) as book:
        sheet = book.add_worksheet()
        for index, row in enumerate(rows):
            sheet.write_row(index, 0, row)
else:
    raise SystemExit("Expected openpyxl or xlsxwriter")
sys.stdout.buffer.write(output.getvalue())
