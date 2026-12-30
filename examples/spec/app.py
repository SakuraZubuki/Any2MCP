"""Small read-only FastAPI exhibit catalogue used for the OpenAPI fixture."""
from typing import Annotated, Literal

from fastapi import FastAPI, Path, Query
from pydantic import BaseModel, ConfigDict, Field


app = FastAPI(title="Exhibit guide", version="1.0.0")


class Gallery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=40)
    level: int = Field(ge=1, le=3)


class Exhibit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=80)
    gallery: Gallery
    on_view: bool


@app.get("/exhibits/{number}", operation_id="exhibit_info")
def exhibit(
    number: Annotated[int, Path(ge=1, le=3)],
    language: Annotated[Literal["en", "zh"], Query()],
) -> Exhibit:
    names = [("River light", "江上微光"), ("Cloud study", "云间习作"), ("Summer", "盛夏")]
    return Exhibit(
        title=names[number - 1][language == "zh"],
        gallery=Gallery(name="East" if language == "en" else "东馆", level=number),
        on_view=number != 3,
    )


@app.get("/labels", operation_id="find_label")
def label(term: Annotated[str, Query(min_length=1, max_length=32)]) -> Gallery:
    return Gallery(name=term, level=2)


@app.get("/recent", operation_id="recent_exhibits")
def recent(limit: Annotated[int, Query(ge=1, le=3)]) -> list[Exhibit]:
    return [exhibit(i + 1, "en") for i in range(limit)]
