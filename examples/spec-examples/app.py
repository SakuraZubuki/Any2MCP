"""Optional independent FastAPI version of the synthetic exhibit catalogue."""
import json

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field


class Display(BaseModel):
    model_config = ConfigDict(extra="forbid")
    hall: str = Field(min_length=4, max_length=4)
    open: bool


class Exhibit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    serial: int = Field(ge=1, le=5000)
    code: str = Field(min_length=3, max_length=3)
    title: str = Field(min_length=1, max_length=80)
    display: Display


app = FastAPI(title="Exhibit example")
entries = [
    ("Z12", "溪谷", "H-30"),
    ("X17", "湖畔", "H-10"),
    ("J64", "深海", "H-40"),
    ("Y38", "林间", "H-20"),
]
rows = [
    Exhibit(serial=i + 1, code=code, title=title, display=Display(hall=hall, open=i % 2 == 0))
    for i, (code, title, hall) in enumerate(entries)
]


@app.get("/museum", operation_id="museum_inventory")
def museum() -> list[Exhibit]:
    return rows


@app.get("/reserve", operation_id="reserve_inventory")
def reserve() -> list[Exhibit]:
    return [row.model_copy(update={"title": "副本" + row.title}) for row in rows]


@app.get("/archive", operation_id="archive_inventory")
def archive() -> list[Exhibit]:
    return rows


if __name__ == "__main__":
    print(json.dumps(app.openapi()))
