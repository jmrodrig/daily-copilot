"""Technical illustrations: the `IllustrationScene` (SceneSpec) contract the assistant emits in fenced
```` ```illustration ```` blocks, and the desktop app renders as interactive engineering SVGs.

A scene is declared in world space: right-handed Cartesian coordinates, `+X` right and `+Y` up, in the scene's
physical `units`; angles in degrees counter-clockwise from `+X`. JSON keys are camelCase (`startAngle`,
`exaggeratedPoints`, ...), mirrored by `desktop/src/illustrations/schema/scene.ts`.
"""

import json
import re
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from pydantic.alias_generators import to_camel

Point = tuple[float, float]
Role = Literal["reference", "primary", "section", "envelope", "hidden", "construction"]
Hatch = Literal["none", "steel", "aluminum", "composite", "timber", "concrete", "fluid"]
Anchor = Literal["auto", "top", "bottom", "left", "right"]


class _SceneModel(BaseModel):
    """camelCase in JSON, snake_case in Python; unknown keys are ignored so a newer scene still validates."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="ignore")


class Range(_SceneModel):
    x: tuple[float, float]
    y: tuple[float, float]

    @model_validator(mode="after")
    def _ordered(self) -> "Range":
        if self.x[0] >= self.x[1] or self.y[0] >= self.y[1]:
            raise ValueError("bounds must be [min, max] with min < max")
        return self


class Exaggeration(_SceneModel):
    default_factor: float | None = Field(default=None, gt=0)
    pivot: Point | None = None
    label: str | None = None


class DatumFill(_SceneModel):
    color: str | None = None
    opacity_top: float | None = Field(default=None, ge=0, le=1)
    opacity_bottom: float | None = Field(default=None, ge=0, le=1)


class Datum(_SceneModel):
    id: str
    orientation: Literal["horizontal", "vertical"]
    value: float
    label: str | None = None
    style: Literal["dashed", "centerline", "solid"] | None = None
    fill_below: DatumFill | None = None


class _ShapeBase(_SceneModel):
    id: str
    role: Role
    stroke: str | None = None
    fill: str | None = None
    label: str | None = None
    tooltip: str | None = None


class PathShape(_ShapeBase):
    kind: Literal["polygon", "polyline", "spline"]
    points: list[Point]
    exaggerated_points: list[Point] | None = None
    hatch: Hatch | None = None

    @model_validator(mode="after")
    def _enough_points(self) -> "PathShape":
        needed = 3 if self.kind == "polygon" else 2
        if len(self.points) < needed:
            raise ValueError(f"a {self.kind} needs at least {needed} points")
        if self.exaggerated_points is not None and len(self.exaggerated_points) != len(self.points):
            raise ValueError("exaggeratedPoints must have as many points as points")
        return self


class RectShape(_ShapeBase):
    kind: Literal["rect"]
    x: float
    y: float
    width: float = Field(gt=0)
    height: float = Field(gt=0)
    rx: float | None = Field(default=None, ge=0)
    hatch: Hatch | None = None


class CircleShape(_ShapeBase):
    kind: Literal["circle"]
    cx: float
    cy: float
    r: float = Field(gt=0)
    hatch: Hatch | None = None


class ArcShape(_ShapeBase):
    kind: Literal["arc"]
    cx: float
    cy: float
    r: float = Field(gt=0)
    start_angle: float
    end_angle: float


Shape = Annotated[PathShape | RectShape | CircleShape | ArcShape, Field(discriminator="kind")]


class Marker(_SceneModel):
    id: str
    glyph: Literal["cg", "cb", "cf", "pin", "roller", "fixed", "pivot", "dot", "section-cut", "weld"]
    at: Point
    angle: float | None = None
    label: str | None = None
    anchor: Anchor | None = None
    priority: float | None = None
    meta: dict[str, str | float] | None = None


class DistributedLoad(_SceneModel):
    to_origin: Point
    to_delta: Point | None = None
    count: int | None = Field(default=None, ge=2)


class Vector(_SceneModel):
    id: str
    origin: Point
    delta: Point | None = None
    role: Literal["force", "reaction", "velocity", "moment"]
    label: str | None = None
    radius: float | None = Field(default=None, gt=0)
    ccw: bool | None = None
    distributed: DistributedLoad | None = None

    @model_validator(mode="after")
    def _has_direction(self) -> "Vector":
        if self.role != "moment" and self.delta is None:
            raise ValueError(f"a {self.role} vector needs a delta")
        return self


class Dimension(_SceneModel):
    id: str
    kind: Literal["linear", "aligned", "angular", "radius", "diameter"]
    from_: Point = Field(alias="from")
    to: Point
    center: Point | None = None
    offset_px: float | None = None
    label: str

    @model_validator(mode="after")
    def _center_for_angular(self) -> "Dimension":
        if self.kind == "angular" and self.center is None:
            raise ValueError("an angular dimension needs a center")
        return self


class Annotation(_SceneModel):
    id: str
    at: Point
    text: str
    anchor: Anchor | None = None
    leader: bool | None = None


class Readout(_SceneModel):
    label: str
    value: str
    tone: Literal["neutral", "accent", "info", "warn"] | None = None


class IllustrationScene(_SceneModel):
    id: str = Field(min_length=1)
    title: str
    subtitle: str | None = None
    units: Literal["mm", "cm", "m", "in", "ft", ""] = ""
    aspect: Literal["isotropic", "free"] = "isotropic"
    grid: bool | None = None
    bounds: Range | None = None
    exaggeration: Exaggeration | None = None
    datums: list[Datum] | None = None
    shapes: list[Shape]
    markers: list[Marker] | None = None
    vectors: list[Vector] | None = None
    dimensions: list[Dimension] | None = None
    annotations: list[Annotation] | None = None
    readouts: list[Readout] | None = None

    @field_validator("datums", "shapes", "markers", "vectors", "dimensions", "annotations")
    @classmethod
    def _unique_ids(cls, items: list[Any] | None) -> list[Any] | None:
        ids = [item.id for item in items or []]
        duplicates = sorted({i for i in ids if ids.count(i) > 1})
        if duplicates:
            raise ValueError(f"duplicate ids: {', '.join(duplicates)}")
        return items

    def to_json(self) -> dict[str, Any]:
        """The scene as JSON-ready camelCase data, without the fields left unset."""
        return self.model_dump(mode="json", by_alias=True, exclude_none=True)


class IllustrationError(ValueError):
    """An ```illustration block isn't a valid `IllustrationScene`."""


def parse_illustration_scene(data: str | dict[str, Any]) -> IllustrationScene:
    """Validate a scene, given as JSON text or already-parsed data. Raises `IllustrationError` saying what's wrong."""
    try:
        if isinstance(data, str):
            return IllustrationScene.model_validate_json(data)
        return IllustrationScene.model_validate(data)
    except ValidationError as exc:
        raise IllustrationError(str(exc)) from exc


# An opening fence of 3+ backticks with the `illustration` info string, closed by a fence at least as long.
_ILLUSTRATION_BLOCK = re.compile(
    r"^(?P<fence>`{3,})[ \t]*illustration[ \t]*\r?\n(?P<body>.*?)^(?P=fence)`*[ \t]*\r?$",
    re.MULTILINE | re.DOTALL,
)


def extract_illustration_blocks(markdown: str) -> list[dict[str, Any]]:
    """The valid scenes of a markdown text's ```illustration blocks, in order, as camelCase JSON data (see
    `IllustrationScene.to_json`). Blocks that aren't valid JSON or a valid scene are skipped; an unclosed block (a
    reply still streaming) is not a block yet."""
    scenes = []
    for match in _ILLUSTRATION_BLOCK.finditer(markdown):
        try:
            scenes.append(parse_illustration_scene(json.loads(match.group("body"))).to_json())
        except (ValueError, IllustrationError):  # json.JSONDecodeError is a ValueError
            continue
    return scenes
