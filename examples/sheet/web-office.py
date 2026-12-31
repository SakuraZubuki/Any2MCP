"""Create synthetic spreadsheets with two independent writers, without opening user files."""

from pathlib import Path

import openpyxl
import xlsxwriter


def make_rooms():
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.title = "Rooms"
    sheet.append(["人数", "每间座位", "所需考场", "空余座位", "超出一室人数"])
    for r, (students, capacity) in enumerate([(17, 20), (36, 30), (61, 20)], start=2):
        sheet.append([
            students, capacity, f"=ROUNDUP(A{r}/B{r},0)",
            f"=C{r}*B{r}-A{r}", f"=MAX(0,A{r}-B{r})",
        ])
    with Path("rooms.xlsx").open("xb") as stream:
        book.save(stream)
    book.close()


def make_staff(path, threshold):
    # Both thresholds give the same answers for 1 and 5 rooms. The difference
    # only becomes visible when the live exam requires exactly 3 rooms.
    with Path(path).open("xb") as stream:
        with xlsxwriter.Workbook(stream, {"in_memory": True}) as book:
            sheet = book.add_worksheet("Staff")
            sheet.write_row(0, 0, ["考场数", "场内监考", "巡视", "现行合计", "旧制合计"])
            for row, (rooms, counts) in enumerate([(1, [2, 1, 3, 3]), (5, [10, 2, 12, 11])], start=1):
                r = row + 1
                sheet.write_number(row, 0, rooms)
                formulas = [
                    f"=A{r}*2", f"=IF(A{r}>{threshold},2,1)",
                    f"=B{r}+C{r}", f"=B{r}+1",
                ]
                for col, (formula, cached) in enumerate(zip(formulas, counts), start=1):
                    sheet.write_formula(row, col, formula, None, cached)


if __name__ == "__main__":
    make_rooms()
    make_staff("staff.xlsx", 3)
    make_staff("revised.xlsx", 2)
