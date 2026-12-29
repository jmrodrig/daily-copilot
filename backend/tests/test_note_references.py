"""`GET /api/notes/references`: the notes a note links to and the notes linking back to it (phase-23 §7.1)."""

import pytest
from fastapi.testclient import TestClient

import database
import main
import spaces


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, "init_db", lambda: None)
    with TestClient(main.app) as client:
        yield client


def write(path: str, body: str, *, title: str | None = None, space_id: int = spaces.DEFAULT_SPACE_ID) -> None:
    file = spaces.content_dir(space_id) / path
    file.parent.mkdir(parents=True, exist_ok=True)
    frontmatter = f"---\ntitle: {title}\n---\n" if title else ""
    file.write_text(frontmatter + body, encoding="utf-8")


def references(client, path: str, space_id: int = spaces.DEFAULT_SPACE_ID):
    return client.get("/api/notes/references", params={"path": path, "space_id": space_id})


def linked(client, path: str, space_id: int = spaces.DEFAULT_SPACE_ID) -> dict[str, str]:
    response = references(client, path, space_id)
    assert response.status_code == 200, response.text
    return {ref["path"]: ref["direction"] for ref in response.json()["linked_notes"]}


def test_outgoing_note_pill_link(client):
    write("C7801/Review.md", '# Review\n\nSee [Design](/note?space=1&path=C7801%2FDesign.md "ref:note").\n')
    write("C7801/Design.md", "# Design\n", title="Design basis")

    body = references(client, "C7801/Review.md").json()

    assert body == {
        "path": "C7801/Review.md",
        "linked_notes": [{"path": "C7801/Design.md", "title": "Design basis", "state": "published", "direction": "outgoing"}],
    }


def test_url_encoded_spaces_in_both_link_forms(client):
    write("Hub.md", "[Loads](/note?space=1&path=C7801%2FRig%20loads.md) and [Plan](Plans/Lift%20plan.md)\n")
    write("C7801/Rig loads.md", "# Rig loads\n")
    write("Plans/Lift plan.md", "# Lift plan\n")
    # URLSearchParams encodes a space as `+`.
    write("Other.md", "[Loads](/note?space=1&path=C7801%2FRig+loads.md)\n")

    assert linked(client, "Hub.md") == {"C7801/Rig loads.md": "outgoing", "Plans/Lift plan.md": "outgoing"}
    assert linked(client, "C7801/Rig loads.md") == {"Hub.md": "incoming", "Other.md": "incoming"}


def test_relative_sibling_and_space_relative_links(client):
    write("C7801/Review.md", "[Sibling](./Other.md) [Up](../Top.md) [Abs](/Plans/Plan.md) [Angle](<C7801/Spaced name.md>)\n")
    write("C7801/Other.md", "# Other\n")
    write("C7801/Spaced name.md", "# Spaced\n")
    write("Top.md", "# Top\n")
    write("Plans/Plan.md", "# Plan\n")

    assert linked(client, "C7801/Review.md") == {
        "C7801/Other.md": "outgoing",
        "Top.md": "outgoing",
        "Plans/Plan.md": "outgoing",
        "C7801/Spaced name.md": "outgoing",
    }


def test_incoming_backlinks_and_mutual_links_sorted(client):
    write("Target.md", "# Target\n\n[Mutual](Mutual.md) [Zed](Zed.md) [Alpha](Alpha.md)\n")
    write("Mutual.md", "# Mutual\n\n[back](/note?path=Target.md)\n")  # `space` omitted: the current space.
    write("Zed.md", "# Zed\n")
    write("Alpha.md", "# Alpha\n")
    write("Backlink b.md", "# beta source\n\n[t](Target.md)\n")
    write("Backlink a.md", "# Alpha source\n\n[t](/note?space=1&path=Target.md \"ref:note\")\n")
    write("Unrelated.md", "# Unrelated\n\n[z](Zed.md)\n")

    refs = references(client, "Target.md").json()["linked_notes"]

    assert [(r["path"], r["direction"]) for r in refs] == [
        ("Mutual.md", "both"),
        ("Backlink a.md", "incoming"),
        ("Backlink b.md", "incoming"),
        ("Alpha.md", "outgoing"),
        ("Zed.md", "outgoing"),
    ]


def test_ignores_code_self_links_external_task_server_hidden_and_other_space_links(client):
    with database.SessionLocal() as db:
        other_space = spaces.create_space(db, "Other").id
    write("Elsewhere.md", "# Elsewhere\n", space_id=other_space)
    write("Real.md", "# Real\n")
    write(".attachments/Hidden.md", "# Hidden\n")
    write("Target.md", "# Target\n")
    write(
        "Source.md",
        "\n".join(
            [
                "# Source",
                "```",
                "[in fence](Real.md)",
                "```",
                "~~~~md",
                "[in tilde fence](Target.md)",
                "~~~~",
                "Inline `[code](Real.md)` span.",
                "[self](Source.md) [self pill](/note?space=1&path=Source.md)",
                "[web](https://example.com/Real.md) [mail](mailto:Real.md) [file](file:///C:/Real.md)",
                "[smb](smb://server/Real.md) [drive](C:/notes/Real.md) [unc](\\\\server\\share\\Real.md)",
                "[api](/api/notes/file?path=Real.md) [task](/tasks/12) [task md](/tasks/Real.md)",
                "[hidden](.attachments/Hidden.md) [template](/note?space=1&path=Real.md&root=templates)",
                f"[other space](/note?space={other_space}&path=Target.md) [missing](Nope.md)",
                "![image](Real.md)",
            ]
        ),
    )

    assert linked(client, "Source.md") == {}
    assert linked(client, "Real.md") == {}
    assert linked(client, "Target.md") == {}
    # The other space's own note sees nothing from space 1 either.
    assert linked(client, "Elsewhere.md", other_space) == {}


def test_other_space_links_are_scoped_to_that_space(client):
    with database.SessionLocal() as db:
        other_space = spaces.create_space(db, "Other").id
    write("Target.md", "# Target in other space\n", space_id=other_space)
    write("Source.md", f"[t](/note?space={other_space}&path=Target.md) [rel](Target.md)\n", space_id=other_space)
    write("Target.md", "# Target in default space\n")

    assert linked(client, "Target.md", other_space) == {"Source.md": "incoming"}
    assert linked(client, "Target.md") == {}


def test_missing_note_is_404(client):
    spaces.content_dir(spaces.DEFAULT_SPACE_ID).mkdir(parents=True, exist_ok=True)
    assert references(client, "Nope.md").status_code == 404


def test_unknown_space_is_404(client):
    assert references(client, "Target.md", space_id=999).status_code == 404


@pytest.mark.parametrize("path", ["../outside.md", "../../etc/passwd.md", "C7801/../../x.md", "notes.txt"])
def test_invalid_or_traversing_path_is_400(client, path):
    write("Target.md", "# Target\n")
    assert references(client, path).status_code == 400
