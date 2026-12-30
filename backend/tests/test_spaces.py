import json
import os
from datetime import date
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

import agent
import database
import file_layer
import main
import spaces
from config import Settings
from history import soft_delete
from models import FolderMeta, HistoryRecord, Project, Space, Task, TaskNoteLink, TaskView
from schemas import AccessMode, ChatMessage, Status


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, "init_db", lambda: None)
    with TestClient(main.app) as client:
        yield client


# The advanced filters of a saved view that sets none.
NO_ADVANCED_FILTERS = {
    "custom_fields": {},
    "has_deadline": None,
    "has_start_date": None,
    "due_after": None,
    "due_before": None,
    "priority": None,
    "status": None,
    "is_gantt_task": None,
    "is_milestone": None,
    "has_note": None,
    "start_after": None,
    "start_before": None,
    "gantt_color_by": None,
}


def write(space_id, path, text):
    file = spaces.content_dir(space_id) / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")


def flag(space_id, path, **flags):
    """Set folder flags directly: the API only marks top-level folders, but moved folders keep theirs."""
    with database.SessionLocal() as db:
        return spaces.set_folder_meta(db, space_id, path, **flags).project_id


# --- Startup migration ----------------------------------------------------------


def test_migrate_moves_legacy_notes_into_default_space(data_dirs):
    legacy = data_dirs.notes_dir
    (legacy / "C7801" / "Notes-in").mkdir(parents=True)
    (legacy / "C7801" / "Notes-in" / "a.md").write_text("keel", encoding="utf-8")
    with database.SessionLocal() as db:
        db.add(Task(title="Old task"))
        db.commit()

        spaces.migrate(db)
        spaces.migrate(db)  # idempotent

        assert [(s.id, s.name) for s in db.scalars(select(Space))] == [(1, "Default")]
        assert db.scalars(select(Task)).one().space_id == 1
    assert not legacy.exists()
    assert (spaces.content_dir(1) / "C7801" / "Notes-in" / "a.md").read_text(encoding="utf-8") == "keel"
    assert sorted(p.name for p in spaces.templates_dir(1).iterdir()) == ["Design decision.md", "Meeting note.md"]


def test_migrate_never_merges_into_existing_content(data_dirs):
    (data_dirs.notes_dir).mkdir()
    (data_dirs.notes_dir / "old.md").write_text("old", encoding="utf-8")
    write(1, "new.md", "new")
    with database.SessionLocal() as db:
        spaces.migrate(db)
    assert (data_dirs.notes_dir / "old.md").exists()
    assert not (spaces.content_dir(1) / "old.md").exists()


# --- Spaces and the content tree ------------------------------------------------


def test_spaces_list_and_create(client):
    assert client.get("/api/spaces").json()[0] | {"created_at": None} == {
        "id": 1,
        "name": "Default",
        "status_flow": None,
        "custom_fields_schema": [],
        "status_colors": {},
        "rag_folders": [],
        "mcp_settings": {
            "inventor_vault": {
                "enabled": True,
                "use_vault": True,
                "vault_folder": None,
                "inventor_working_folder": None,
                "rules_note_path": "CAD Rules/Autodesk Inventor CAD Rules.md",
            }
        },
        "default_folders": {"quick_notes": "Inbox", "meeting_notes": "Meetings"},
        "created_at": None,
    }

    response = client.post("/api/spaces", json={"name": "  Private "})

    assert response.status_code == 201
    space = response.json()
    assert space["name"] == "Private"
    assert spaces.content_dir(space["id"]).is_dir()
    templates = client.get("/api/tree", params={"space_id": space["id"]}).json()["templates"]
    assert [t["title"] for t in templates] == ["Design decision", "Meeting note"]
    assert client.post("/api/spaces", json={"name": " "}).status_code == 422
    assert client.get("/api/tree", params={"space_id": 99}).status_code == 404


def test_rename_space(client):
    response = client.put("/api/spaces/1", json={"name": "  Work "})

    assert response.status_code == 200
    assert response.json()["name"] == "Work"
    assert client.get("/api/spaces").json()[0]["name"] == "Work"
    assert client.put("/api/spaces/1", json={"name": " "}).status_code == 422
    assert client.put("/api/spaces/99", json={"name": "Nope"}).status_code == 404


def test_tree_nests_folders_and_flags(client):
    write(1, "Yachts/C7801/Design/Keel.md", "---\ntitle: Keel design\n---\nBody")
    write(1, "Yachts/C7801/plan.md", "# Build plan\n")
    write(1, "Standards/ISO.md", "ISO 12215")
    write(1, ".trash/old.md", "old")
    (spaces.content_dir(1) / "Empty").mkdir()
    flag(1, "Yachts/C7801", is_project=True)
    client.put("/api/folders/meta", json={"space_id": 1, "path": "Standards", "is_reference": True})

    tree = client.get("/api/tree", params={"space_id": 1}).json()

    root = tree["content"]
    assert [f["name"] for f in root["folders"]] == ["Empty", "Standards", "Yachts"]
    standards = root["folders"][1]
    assert standards["is_reference"] and not standards["is_project"]
    c7801 = root["folders"][2]["folders"][0]
    assert (c7801["path"], c7801["is_project"]) == ("Yachts/C7801", True)
    assert c7801["project_id"] is not None
    assert c7801["notes"] == [{"path": "Yachts/C7801/plan.md", "title": "Build plan", "state": "published"}]
    assert c7801["folders"][0]["notes"] == [
        {"path": "Yachts/C7801/Design/Keel.md", "title": "Keel design", "state": "published"}
    ]
    assert {t["path"] for t in tree["templates"]} == {"Meeting note.md", "Design decision.md"}


def test_tree_and_recent_report_note_state(client):
    """phase-22: the mobile notes browser shows draft / published badges from `NoteSummary.state`."""
    other = client.post("/api/spaces", json={"name": "Private"}).json()["id"]
    write(1, "Docs/Draft.md", "---\ntitle: Draft note\nstate: draft\n---\nBody")
    write(1, "Docs/Published.md", "---\ntitle: Published note\nstate: published\n---\nBody")
    write(1, "Docs/Legacy.md", "# Legacy note\n")
    write(other, "Docs/Secret.md", "---\nstate: draft\n---\nSecret")

    tree = client.get("/api/tree", params={"space_id": 1}).json()
    docs = next(f for f in tree["content"]["folders"] if f["path"] == "Docs")
    expected = {"Docs/Draft.md": "draft", "Docs/Legacy.md": "published", "Docs/Published.md": "published"}
    assert {n["path"]: n["state"] for n in docs["notes"]} == expected
    assert all(t["state"] == "published" for t in tree["templates"])

    recent = client.get("/api/notes/recent", params={"space_id": 1}).json()
    assert {n["path"]: n["state"] for n in recent} == expected
    # Space isolation: the other space's draft only appears in its own space.
    assert [(n["path"], n["state"]) for n in client.get("/api/notes/recent", params={"space_id": other}).json()] == [
        ("Docs/Secret.md", "draft")
    ]


def test_marking_a_project_folder_links_the_gantt_project(client):
    with database.SessionLocal() as db:
        gantt = Project(code="C7801", name="Spirit 111")
        db.add(gantt)
        db.commit()
    (spaces.content_dir(1) / "C7801").mkdir(parents=True)
    (spaces.content_dir(1) / "Other" / "C7801").mkdir(parents=True)

    first = client.put("/api/folders/meta", json={"space_id": 1, "path": "/C7801/", "is_project": True}).json()
    # A second folder with the same name gets its own project.
    second_id = flag(1, "Other/C7801", is_project=True)
    unmarked = client.put("/api/folders/meta", json={"space_id": 1, "path": "C7801", "is_project": False}).json()
    remarked = client.put("/api/folders/meta", json={"space_id": 1, "path": "C7801", "is_project": True}).json()

    assert first == {"space_id": 1, "path": "C7801", "is_project": True, "is_reference": False, "project_id": gantt.id}
    assert second_id not in (None, gantt.id)
    assert unmarked["project_id"] is None
    assert remarked["project_id"] == gantt.id
    with database.SessionLocal() as db:
        assert db.get(Project, second_id).code == "C7801-2"
        assert db.scalars(select(HistoryRecord).where(HistoryRecord.entity_type == "FolderMeta")).first() is not None


def test_folder_meta_errors(client):
    assert client.put("/api/folders/meta", json={"space_id": 1, "path": "Nope", "is_project": True}).status_code == 404
    assert client.put("/api/folders/meta", json={"space_id": 1, "path": "../x", "is_project": True}).status_code == 400
    assert client.put("/api/folders/meta", json={"space_id": 9, "path": "x", "is_project": True}).status_code == 404


def test_only_top_level_folders_can_be_marked(client):
    (spaces.content_dir(1) / "Yachts" / "C7801").mkdir(parents=True)
    flag(1, "Yachts/C7801", is_reference=True)

    for flags in ({"is_project": True}, {"is_reference": True}, {"is_project": True, "is_reference": False}):
        response = client.put("/api/folders/meta", json={"space_id": 1, "path": "Yachts/C7801", **flags})
        assert response.status_code == 400
        assert "top-level" in response.json()["detail"]
    # A sub-folder can still lose a flag it kept from being moved.
    unmarked = client.put("/api/folders/meta", json={"space_id": 1, "path": "Yachts/C7801", "is_reference": False})
    assert unmarked.status_code == 200
    assert not unmarked.json()["is_reference"]
    assert client.put("/api/folders/meta", json={"space_id": 1, "path": "/Yachts/", "is_project": True}).status_code == 200


def test_create_folder_and_note_from_template(client, monkeypatch):
    monkeypatch.setattr(main, "_today", lambda: date(2026, 10, 4))

    assert client.post("/api/folders", json={"space_id": 1, "path": "C7801/Meetings"}).status_code == 201
    assert client.post("/api/folders", json={"space_id": 1, "path": "C7801/Meetings"}).status_code == 409
    assert client.post("/api/folders", json={"space_id": 1, "path": "../out"}).status_code == 400

    response = client.post(
        "/api/notes",
        json={"space_id": 1, "path": "C7801/Meetings/Weekly", "template": "Meeting note.md", "title": "Weekly 1"},
    )

    assert response.status_code == 201
    note = response.json()
    assert note["path"] == "C7801/Meetings/Weekly.md"
    assert note["frontmatter"] == {"type": "meeting", "created": "2026-10-04", "state": "draft"}
    assert note["content"].startswith("# Weekly 1\n")
    assert file_layer.read_note(note["path"], notes_dir=spaces.content_dir(1))["content"] == note["content"]
    assert client.post("/api/notes", json={"space_id": 1, "path": "C7801/Meetings/Weekly.md"}).status_code == 409
    assert client.post("/api/notes", json={"space_id": 1, "path": "x", "template": "missing.md"}).status_code == 404

    plain = client.post("/api/notes", json={"space_id": 1, "path": "Inbox/Idea.md"}).json()
    assert plain["content"] == ""
    with database.SessionLocal() as db:
        record = db.scalars(select(HistoryRecord).where(HistoryRecord.entity_id == "Inbox/Idea.md")).one()
    assert record.source == "desktop"

    template = client.get("/api/notes/file", params={"space_id": 1, "path": "Meeting note.md", "root": "templates"})
    assert template.json()["frontmatter"] == {"type": "meeting"}


def test_create_whiteboard_note(client, monkeypatch):
    monkeypatch.setattr(main, "_today", lambda: date(2026, 10, 9))

    response = client.post("/api/notes", json={"space_id": 1, "path": "Boards/Plan", "title": "Plan", "type": "whiteboard"})

    assert response.status_code == 201
    note = response.json()
    assert note["path"] == "Boards/Plan.md"
    assert note["frontmatter"] == {"type": "whiteboard", "created": "2026-10-09", "state": "draft"}
    assert json.loads(note["content"]) == {"grid": True, "elements": [], "markup": {"strokes": [], "comments": []}}
    stored = file_layer.read_note(note["path"], notes_dir=spaces.content_dir(1))
    assert stored["frontmatter"]["type"] == "whiteboard"
    assert json.loads(stored["content"]) == json.loads(note["content"])
    assert client.post("/api/notes", json={"space_id": 1, "path": "x", "type": "sketch"}).status_code == 422


def test_template_project_placeholder_is_the_folder_project_code(client, monkeypatch):
    monkeypatch.setattr(main, "_today", lambda: date(2026, 10, 4))
    (spaces.content_dir(1) / "C7801" / "Meetings").mkdir(parents=True)
    (spaces.content_dir(1) / "Inbox").mkdir(parents=True)
    flag(1, "C7801", is_project=True)
    (spaces.templates_dir(1) / "Tagged.md").write_text(
        '---\ntags:\n- "{{project}}"\n- {project}\n- meeting\nsummary: "{{ title }} for {project}"\n---\n'
        "# {title} ({{project}})\n",
        encoding="utf-8",
        newline="\n",
    )

    note = client.post(
        "/api/notes", json={"space_id": 1, "path": "C7801/Meetings/Kickoff", "template": "Tagged.md"}
    ).json()
    assert note["frontmatter"]["tags"] == ["C7801", "C7801", "meeting"]
    assert note["frontmatter"]["summary"] == "Kickoff for C7801"
    assert note["content"] == "# Kickoff (C7801)\n"
    assert file_layer.read_note(note["path"], notes_dir=spaces.content_dir(1))["frontmatter"]["tags"][0] == "C7801"

    # Outside a project folder the project tags are dropped.
    loose = client.post("/api/notes", json={"space_id": 1, "path": "Inbox/Idea", "template": "Tagged.md"}).json()
    assert loose["frontmatter"]["tags"] == ["meeting"]


def test_update_note_sets_the_tags(client):
    write(1, "Keel.md", "---\ntitle: Keel\ntags: [old]\n---\nBody\n")
    root = spaces.content_dir(1)

    tagged = client.put(
        "/api/notes/file", json={"space_id": 1, "path": "Keel.md", "tags": [" hull ", "C7801", "hull", ""]}
    )
    assert tagged.json()["frontmatter"] == {"title": "Keel", "tags": ["hull", "C7801"]}
    note = file_layer.read_note("Keel.md", notes_dir=root)
    assert (note["frontmatter"]["tags"], note["content"].strip()) == (["hull", "C7801"], "Body")

    cleared = client.put("/api/notes/file", json={"space_id": 1, "path": "Keel.md", "tags": []})
    assert cleared.json()["frontmatter"] == {"title": "Keel"}
    assert "tags" not in file_layer.read_note("Keel.md", notes_dir=root)["frontmatter"]


def test_space_tags_include_note_tags(client):
    other = client.post("/api/spaces", json={"name": "Other"}).json()["id"]
    client.post("/api/tasks", json={"space_id": 1, "title": "Weld", "tags": ["weld"]})
    write(1, "C7801/Keel.md", "---\ntags: [hull, weld]\n---\nBody\n")
    write(1, "Loose.md", "---\ntags: urgent\n---\n")
    write(1, ".trash/Gone.md", "---\ntags: [deleted]\n---\n")
    write(1, "Broken.md", "---\ntags: [unclosed\n---\n")
    write(other, "Secret.md", "---\ntags: [secret]\n---\n")

    assert client.get("/api/spaces/1/tags").json() == ["hull", "urgent", "weld"]
    assert client.get(f"/api/spaces/{other}/tags").json() == ["secret"]


def test_update_note_saves_the_body_and_state(client):
    write(1, "C7801/Keel.md", "---\ncreated: 2026-09-30\ntitle: Keel\n---\nOld body\n")
    root = spaces.content_dir(1)

    edited = client.put("/api/notes/file", json={"space_id": 1, "path": "C7801/Keel.md", "content": "New body\n"})
    assert edited.status_code == 200
    assert edited.json() == {
        "path": "C7801/Keel.md",
        "frontmatter": {"created": "2026-09-30", "title": "Keel"},
        "content": "New body\n",
    }

    published = client.put("/api/notes/file", json={"space_id": 1, "path": "C7801/Keel.md", "state": "published"})
    assert published.json()["frontmatter"]["state"] == "published"
    note = file_layer.read_note("C7801/Keel.md", notes_dir=root)
    # Untouched front-matter keeps its YAML types (the date stays a date).
    assert note["frontmatter"] == {"created": date(2026, 9, 30), "title": "Keel", "state": "published"}
    assert note["content"] == "New body\n"

    both = client.put(
        "/api/notes/file", json={"space_id": 1, "path": "C7801/Keel.md", "content": "Draft\n", "state": "draft"}
    ).json()
    assert (both["frontmatter"]["state"], both["content"]) == ("draft", "Draft\n")
    with database.SessionLocal() as db:
        records = db.scalars(select(HistoryRecord).where(HistoryRecord.entity_id == "C7801/Keel.md")).all()
    assert {r.source for r in records} == {"desktop"}


@pytest.mark.parametrize(
    ("payload", "status"),
    [
        ({"path": "missing.md", "content": "x"}, 404),
        ({"path": "../x.md", "content": "x"}, 400),
        ({"path": ".trash/old.md", "content": "x"}, 400),
        ({"path": "a.md", "state": "archived"}, 422),
        ({"path": "a.md", "space_id": 9, "content": "x"}, 404),
    ],
)
def test_update_note_errors(client, payload, status):
    write(1, "a.md", "a")
    write(1, ".trash/old.md", "old")
    assert client.put("/api/notes/file", json={"space_id": 1, **payload}).status_code == status


def test_update_note_sets_the_title(client):
    write(1, "Keel.md", "---\ntitle: Keel\nstate: draft\n---\nBody\n")

    renamed = client.put("/api/notes/file", json={"space_id": 1, "path": "Keel.md", "title": "  Keel layout  "})
    assert renamed.json()["frontmatter"] == {"title": "Keel layout", "state": "draft"}
    # The file is renamed after the title.
    assert renamed.json()["path"] == "Keel layout.md"
    assert file_layer.read_note("Keel layout.md", notes_dir=spaces.content_dir(1))["content"].strip() == "Body"
    assert client.get("/api/notes", params={"space_id": 1}).json() == [
        {"path": "Keel layout.md", "title": "Keel layout", "state": "draft"}
    ]
    assert client.put("/api/notes/file", json={"space_id": 1, "path": "Keel layout.md", "title": " "}).status_code == 422


PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 16


def test_pasted_images_are_stored_and_served(client):
    other = client.post("/api/spaces", json={"name": "Private"}).json()["id"]

    uploaded = client.post("/api/notes/image", data={"space_id": 1}, files={"file": ("image.png", PNG, "image/png")})
    assert uploaded.status_code == 200
    url = uploaded.json()["url"]
    name = url.removeprefix("/api/notes/image/").removesuffix("?space_id=1")
    assert (spaces.content_dir(1) / ".assets" / name).read_bytes() == PNG
    # Hidden from the note list (and the tree).
    assert client.get("/api/notes", params={"space_id": 1}).json() == []

    served = client.get(url)
    assert (served.status_code, served.content, served.headers["content-type"]) == (200, PNG, "image/png")
    assert client.get(f"/api/notes/image/{name}", params={"space_id": other}).status_code == 404
    assert client.get("/api/notes/image/notes.md", params={"space_id": 1}).status_code == 400
    assert client.get("/api/notes/image/..%2F..%2Fcopilot.db", params={"space_id": 1}).status_code in (400, 404)


def test_attached_files_keep_their_suffix(client):
    def upload(filename, content_type):
        files = {"file": (filename, b"%PDF-1.4", content_type)}
        url = client.post("/api/notes/image", data={"space_id": 1}, files=files).json()["url"]
        return url, url.removeprefix("/api/notes/image/").removesuffix("?space_id=1")

    url, name = upload("Spec Sheet.PDF", "application/pdf")
    assert name.endswith(".pdf")
    served = client.get(url)
    assert (served.status_code, served.content) == (200, b"%PDF-1.4")
    assert served.headers["content-disposition"] == "inline"

    # Files that could run script in the app are downloaded rather than opened.
    url, name = upload("page.html", "text/html")
    assert name.endswith(".html")
    assert client.get(url).headers["content-disposition"] == "attachment"

    assert upload("README", "application/octet-stream")[1].endswith(".bin")
    assert upload("odd.tar.g z", "application/octet-stream")[1].endswith(".bin")


def test_new_spreadsheets_are_blank_workbooks_saved_back_in_place(client):
    import io

    import openpyxl

    made = client.post("/api/notes/spreadsheet/new", json={"space_id": 1, "title": "Budget"})
    assert made.status_code == 200
    body = made.json()
    assert body["title"] == "Budget.xlsx" and body["name"].endswith(".xlsx")
    assert body["url"] == f"/api/notes/image/{body['name']}?space_id=1"
    served = client.get(body["url"])
    assert served.headers["cache-control"] == "no-cache"
    book = openpyxl.load_workbook(io.BytesIO(served.content))
    assert book.sheetnames == ["Sheet1"]

    # Saved back as edited in the app.
    book.active["A1"] = "Keel"
    buffer = io.BytesIO()
    book.save(buffer)
    put = client.put(f"/api/notes/image/{body['name']}", params={"space_id": 1}, content=buffer.getvalue())
    assert put.json() == {"status": "ok", "name": body["name"], "size": len(buffer.getvalue())}
    assert openpyxl.load_workbook(io.BytesIO(client.get(body["url"]).content)).active["A1"].value == "Keel"

    assert client.put(f"/api/notes/image/{body['name']}", params={"space_id": 1}, content=b"").status_code == 400
    assert client.put(f"/api/notes/image/{'0' * 32}.xlsx", params={"space_id": 1}, content=b"x").status_code == 404
    assert client.post("/api/notes/spreadsheet/new", json={"space_id": 999}).status_code == 404


def test_only_spreadsheets_can_be_replaced(client):
    url = client.post("/api/notes/image", data={"space_id": 1}, files={"file": ("image.png", PNG, "image/png")}).json()["url"]
    name = url.removeprefix("/api/notes/image/").removesuffix("?space_id=1")
    assert client.put(f"/api/notes/image/{name}", params={"space_id": 1}, content=b"x").status_code == 400
    assert client.get(url).content == PNG
    assert client.get(url).headers["cache-control"] == "public, max-age=31536000, immutable"


def test_attachments_open_in_their_program_only_on_this_machine(client, monkeypatch):
    name = client.post("/api/notes/spreadsheet/new", json={"space_id": 1}).json()["name"]
    opened = []
    monkeypatch.setattr(main.local_files, "open_path", opened.append)

    # The test client isn't on this machine.
    assert client.post(f"/api/notes/image/{name}/open", params={"space_id": 1}).status_code == 403

    monkeypatch.setattr(main.local_files, "is_local_host", lambda host: True)
    body = client.post(f"/api/notes/image/{name}/open", params={"space_id": 1}).json()
    assert body["status"] == "ok" and body["path"].endswith(name)
    assert opened == [body["path"]]
    assert client.post(f"/api/notes/image/{'0' * 32}.xlsx/open", params={"space_id": 1}).status_code == 404


def test_markup_is_kept_in_a_sidecar_beside_the_file(client):
    url = client.post("/api/notes/image", data={"space_id": 1}, files={"file": ("image.png", PNG, "image/png")}).json()["url"]
    name = url.removeprefix("/api/notes/image/").removesuffix("?space_id=1")
    markup_url = f"/api/notes/image/{name}/markup"
    empty = {"strokes": [], "comments": []}
    assert client.get(markup_url, params={"space_id": 1}).json() == empty

    stroke = {"type": "draw", "color": "#ef4444", "points": [{"x": 1, "y": 2, "width": 4}], "page": 0}
    comment = {"id": "c1", "x": 10, "y": 20, "text": "Needs review", "isExpanded": False, "page": 0}
    markup = {"strokes": [stroke], "comments": [comment]}
    assert client.put(markup_url, params={"space_id": 1}, json=markup).json() == markup
    assert client.get(markup_url, params={"space_id": 1}).json() == markup

    # The file itself is left as it was uploaded, and its sidecar can't be fetched as a file.
    assets = spaces.content_dir(1) / ".assets"
    assert (assets / name).read_bytes() == PNG
    assert (assets / f"{name}.json").is_file()
    assert client.get(f"/api/notes/image/{name}.json", params={"space_id": 1}).status_code in (400, 404)

    # A sidecar that's been mangled reads as no markup.
    (assets / f"{name}.json").write_text("{not json", encoding="utf-8")
    assert client.get(markup_url, params={"space_id": 1}).json() == empty


def test_markup_needs_a_stored_file(client):
    other = client.post("/api/spaces", json={"name": "Private"}).json()["id"]
    url = client.post("/api/notes/image", data={"space_id": 1}, files={"file": ("image.png", PNG, "image/png")}).json()["url"]
    name = url.removeprefix("/api/notes/image/").removesuffix("?space_id=1")
    empty = {"strokes": [], "comments": []}
    missing = f"/api/notes/image/{'0' * 32}.png/markup"

    assert client.get(missing, params={"space_id": 1}).status_code == 404
    assert client.put(missing, params={"space_id": 1}, json=empty).status_code == 404
    assert client.put(f"/api/notes/image/{name}/markup", params={"space_id": other}, json=empty).status_code == 404
    assert client.put("/api/notes/image/notes.md/markup", params={"space_id": 1}, json=empty).status_code == 400


@pytest.mark.parametrize(
    ("space_id", "file", "status"),
    [
        (1, ("big.png", b"\0" * (main.MAX_ASSET_BYTES + 1), "image/png"), 413),
        (9, ("image.png", PNG, "image/png"), 404),
    ],
)
def test_image_upload_errors(client, space_id, file, status):
    assert client.post("/api/notes/image", data={"space_id": space_id}, files={"file": file}).status_code == status


def test_notes_are_isolated_per_space(client):
    other = client.post("/api/spaces", json={"name": "Private"}).json()["id"]
    write(1, "work.md", "work")
    write(other, "home.md", "home")

    assert [n["path"] for n in client.get("/api/notes", params={"space_id": 1}).json()] == ["work.md"]
    assert [n["path"] for n in client.get("/api/notes", params={"space_id": other}).json()] == ["home.md"]
    assert client.get("/api/notes/file", params={"space_id": other, "path": "work.md"}).status_code == 404


# --- Organizing content (Phase 9.2) ------------------------------------------------


def note_history(entity_id):
    with database.SessionLocal() as db:
        return [
            (r.action, r.snapshot.get("previous_path"), r.snapshot.get("copied_from"))
            for r in db.scalars(select(HistoryRecord).where(HistoryRecord.entity_id == entity_id))
        ]


def test_folder_order_sorts_the_tree(client):
    write(1, "Yachts/a.md", "# A\n")
    write(1, "Yachts/b.md", "# B\n")
    write(1, "Yachts/c.md", "# C\n")
    (spaces.content_dir(1) / "Yachts" / "Drawings").mkdir()
    (spaces.content_dir(1) / "Archive").mkdir()

    saved = client.put("/api/folders/order", json={"space_id": 1, "path": "/Yachts/", "order": ["c.md", "a.md"]})
    root = client.put("/api/folders/order", json={"space_id": 1, "path": "", "order": ["Yachts", "Archive"]})

    assert saved.json() == {"space_id": 1, "path": "Yachts", "order": ["c.md", "a.md"]}
    assert root.status_code == 200
    tree = client.get("/api/tree", params={"space_id": 1}).json()["content"]
    assert [f["name"] for f in tree["folders"]] == ["Yachts", "Archive"]
    yachts = tree["folders"][0]
    assert [n["path"] for n in yachts["notes"]] == ["Yachts/c.md", "Yachts/a.md", "Yachts/b.md"]
    assert [f["name"] for f in yachts["folders"]] == ["Drawings"]  # unlisted entries sort after, by name


def test_invalid_order_file_falls_back_to_names(client):
    write(1, "b.md", "b")
    write(1, "a.md", "a")
    (spaces.content_dir(1) / spaces.ORDER_FILE).write_text("{not json", encoding="utf-8")

    tree = client.get("/api/tree", params={"space_id": 1}).json()["content"]

    assert [n["path"] for n in tree["notes"]] == ["a.md", "b.md"]


@pytest.mark.parametrize(
    ("payload", "status"),
    [
        ({"space_id": 1, "path": "Nope", "order": []}, 404),
        ({"space_id": 1, "path": "../x", "order": []}, 400),
        ({"space_id": 1, "path": "", "order": ["../x.md"]}, 400),
        ({"space_id": 1, "path": "", "order": [".trash"]}, 400),
        ({"space_id": 9, "path": "", "order": []}, 404),
    ],
)
def test_folder_order_errors(client, payload, status):
    spaces.content_dir(1).mkdir(parents=True, exist_ok=True)
    assert client.put("/api/folders/order", json=payload).status_code == status


def test_move_a_note_into_a_folder(client):
    write(1, "Idea.md", "# Idea\n")
    (spaces.content_dir(1) / "Inbox").mkdir()

    moved = client.post("/api/content/move", json={"space_id": 1, "path": "Idea.md", "destination": "Inbox"})

    assert moved.json() == {"kind": "note", "path": "Inbox/Idea.md"}
    assert (spaces.content_dir(1) / "Inbox" / "Idea.md").read_text(encoding="utf-8") == "# Idea\n"
    assert not (spaces.content_dir(1) / "Idea.md").exists()
    assert note_history("Inbox/Idea.md") == [("rename", "Idea.md", None)]
    back = client.post("/api/content/move", json={"space_id": 1, "path": "Inbox/Idea.md", "destination": ""})
    assert back.json() == {"kind": "note", "path": "Idea.md"}


def test_move_a_project_folder_keeps_its_flags_and_task_links(client):
    write(1, "C7801/Keel/Drawings.md", "keel")
    (spaces.content_dir(1) / "Yachts").mkdir()
    project_id = client.put("/api/folders/meta", json={"space_id": 1, "path": "C7801", "is_project": True}).json()[
        "project_id"
    ]
    flag(1, "C7801/Keel", is_reference=True)
    task = client.post(
        "/api/tasks", json={"space_id": 1, "title": "Check", "note_path": "C7801/Keel/Drawings.md"}
    ).json()

    moved = client.post("/api/content/move", json={"space_id": 1, "path": "C7801", "destination": "Yachts"})

    assert moved.json() == {"kind": "folder", "path": "Yachts/C7801"}
    tree = client.get("/api/tree", params={"space_id": 1}).json()["content"]
    folder = tree["folders"][0]["folders"][0]
    assert (folder["path"], folder["is_project"], folder["project_id"]) == ("Yachts/C7801", True, project_id)
    assert folder["folders"][0]["is_reference"]
    assert client.get(f"/api/tasks/{task['id']}").json()["note_path"] == "Yachts/C7801/Keel/Drawings.md"
    assert note_history("Yachts/C7801/Keel/Drawings.md") == [("rename", "C7801/Keel/Drawings.md", None)]


@pytest.mark.parametrize(
    ("payload", "status"),
    [
        ({"path": "A", "destination": "A/B"}, 400),  # into itself
        ({"path": "A", "destination": "Nope"}, 404),
        ({"path": "Missing.md", "destination": ""}, 404),
        ({"path": "../x.md", "destination": ""}, 400),
        ({"path": "A/B", "destination": "C"}, 409),  # C/B exists
    ],
)
def test_move_errors(client, payload, status):
    (spaces.content_dir(1) / "A" / "B").mkdir(parents=True)
    (spaces.content_dir(1) / "C" / "B").mkdir(parents=True)
    assert client.post("/api/content/move", json={"space_id": 1, **payload}).status_code == status
    assert (spaces.content_dir(1) / "A" / "B").is_dir()


def test_rename_a_note_retitles_it(client):
    root = spaces.content_dir(1)
    (root / "Docs").mkdir(parents=True)
    (root / "Docs" / "Plan.md").write_bytes(b"# Plan\r\n\r\nBody\r\n")
    write(1, "Docs/Titled.md", "---\ntitle: Old\n---\nBody\n")
    write(1, "Docs/Plain.md", "Just text\n")

    renamed = client.post("/api/content/rename", json={"space_id": 1, "path": "Docs/Plan.md", "name": "Roadmap"})
    client.post("/api/content/rename", json={"space_id": 1, "path": "Docs/Titled.md", "name": "New.md"})
    client.post("/api/content/rename", json={"space_id": 1, "path": "Docs/Plain.md", "name": "Other"})

    assert renamed.json() == {"kind": "note", "path": "Docs/Roadmap.md"}
    assert (root / "Docs" / "Roadmap.md").read_bytes() == b"# Roadmap\r\n\r\nBody\r\n"
    assert file_layer.read_note("Docs/New.md", notes_dir=root)["frontmatter"] == {"title": "New"}
    assert (root / "Docs" / "Other.md").read_text(encoding="utf-8") == "Just text\n"


def test_rename_a_folder_and_errors(client):
    write(1, "Old/a.md", "a")
    write(1, "Taken/b.md", "b")
    client.put("/api/folders/meta", json={"space_id": 1, "path": "Old", "is_reference": True})

    renamed = client.post("/api/content/rename", json={"space_id": 1, "path": "Old", "name": "New"})

    assert renamed.json() == {"kind": "folder", "path": "New"}
    folder = client.get("/api/tree", params={"space_id": 1}).json()["content"]["folders"][0]
    assert (folder["path"], folder["is_reference"]) == ("New", True)
    assert client.post("/api/content/rename", json={"space_id": 1, "path": "New", "name": "Taken"}).status_code == 409
    for name in ["a/b", "a\\b", ".hidden", " "]:
        assert client.post("/api/content/rename", json={"space_id": 1, "path": "New", "name": name}).status_code == 422


def test_duplicate_a_note_and_a_folder(client):
    write(1, "Docs/Plan.md", "# Plan\n")
    client.put("/api/folders/meta", json={"space_id": 1, "path": "Docs", "is_project": True})

    first = client.post("/api/content/duplicate", json={"space_id": 1, "path": "Docs/Plan.md"})
    second = client.post("/api/content/duplicate", json={"space_id": 1, "path": "Docs/Plan.md"})
    folder = client.post("/api/content/duplicate", json={"space_id": 1, "path": "Docs"})

    assert first.status_code == 201
    assert [first.json()["path"], second.json()["path"], folder.json()["path"]] == [
        "Docs/Plan (copy).md",
        "Docs/Plan (copy 2).md",
        "Docs (copy)",
    ]
    root = spaces.content_dir(1)
    assert (root / "Docs" / "Plan (copy 2).md").read_text(encoding="utf-8") == "# Plan (copy 2)\n"
    assert sorted(p.name for p in (root / "Docs (copy)").iterdir()) == ["Plan (copy 2).md", "Plan (copy).md", "Plan.md"]
    assert note_history("Docs (copy)/Plan.md") == [("create", None, "Docs/Plan.md")]
    copy = client.get("/api/tree", params={"space_id": 1}).json()["content"]["folders"][1]
    assert (copy["path"], copy["is_project"]) == ("Docs (copy)", False)


def test_delete_a_note_and_a_folder(client):
    write(1, "C7801/Keel.md", "keel")
    write(1, "Loose.md", "loose")
    client.put("/api/folders/meta", json={"space_id": 1, "path": "C7801", "is_project": True})
    task = client.post("/api/tasks", json={"space_id": 1, "title": "Check", "note_path": "C7801/Keel.md"}).json()

    assert client.delete("/api/content", params={"space_id": 1, "path": "Loose.md"}).status_code == 204
    assert client.delete("/api/content", params={"space_id": 1, "path": "C7801"}).status_code == 204
    assert client.delete("/api/content", params={"space_id": 1, "path": "C7801"}).status_code == 404

    assert list(spaces.content_dir(1).iterdir()) == []
    assert note_history("C7801/Keel.md")[-1][0] == "delete"
    assert client.get(f"/api/tasks/{task['id']}").json()["note_path"] is None
    # A new folder with the same name starts unflagged.
    (spaces.content_dir(1) / "C7801").mkdir()
    assert client.get("/api/tree", params={"space_id": 1}).json()["content"]["folders"][0]["is_project"] is False


# --- Task engine ------------------------------------------------------------------


def test_task_crud_filters_and_links(client):
    other = client.post("/api/spaces", json={"name": "Private"}).json()["id"]
    (spaces.content_dir(1) / "C7801").mkdir(parents=True)
    project_id = client.put("/api/folders/meta", json={"space_id": 1, "path": "C7801", "is_project": True}).json()[
        "project_id"
    ]
    write(1, "C7801/Keel.md", "Keel")

    created = client.post(
        "/api/tasks",
        json={
            "space_id": 1,
            "project_id": project_id,
            "title": " Keel drawings ",
            "deadline": "2026-10-10",
            "assignee": "Jose",
            "tags": [" weld ", "client", "weld", ""],
            "note_path": "C7801/Keel.md",
        },
    )
    assert created.status_code == 201
    task = created.json()
    assert task | {"id": 0} == {
        "id": 0,
        "space_id": 1,
        "project_id": project_id,
        "project_code": "C7801",
        "project_color": None,
        "title": "Keel drawings",
        "description": "",
        "status": "backlog",
        "priority": "normal",
        "assignee": "Jose",
        "assignees": ["Jose"],
        "start_date": None,
        "deadline": "2026-10-10",
        "completion_percent": 0.0,
        "is_gantt_task": False,
        "is_milestone": False,
        "tags": ["weld", "client"],
        "note_path": "C7801/Keel.md",
        "comments": [],
        "custom_fields": {},
    }
    client.post("/api/tasks", json={"space_id": 1, "title": "Unassigned", "status": "todo", "tags": ["Admin"]})
    client.post("/api/tasks", json={"space_id": other, "title": "Private task", "tags": ["secret"]})

    def titles(**params):
        return [t["title"] for t in client.get("/api/tasks", params={"space_id": 1, **params}).json()]

    assert titles() == ["Keel drawings", "Unassigned"]
    assert titles(project_id=project_id) == ["Keel drawings"]
    assert titles(assignee="Jose") == ["Keel drawings"]
    assert titles(assignee="") == ["Unassigned"]
    assert titles(status="todo") == ["Unassigned"]
    assert titles(note_path="C7801/Keel.md") == ["Keel drawings"]
    assert titles(tag="weld") == ["Keel drawings"]
    assert titles(tag="Admin") == ["Unassigned"]
    assert titles(tag="nope") == []
    assert client.get("/api/spaces/1/tags").json() == ["Admin", "client", "weld"]
    assert client.get(f"/api/spaces/{other}/tags").json() == ["secret"]
    assert client.get("/api/spaces/999/tags").status_code == 404
    assert [t["title"] for t in client.get("/api/tasks", params={"space_id": other}).json()] == ["Private task"]

    patched = client.patch(
        f"/api/tasks/{task['id']}", json={"status": "done", "title": "Keel drawings v2", "project_id": None}
    )
    assert patched.status_code == 200
    assert (patched.json()["status"], patched.json()["title"], patched.json()["project_id"]) == (
        "done",
        "Keel drawings v2",
        None,
    )
    assert patched.json()["completed_at"] is not None
    assert client.patch(f"/api/tasks/{task['id']}", json={"tags": ["weld", " paint "]}).json()["tags"] == ["weld", "paint"]
    assert client.patch(f"/api/tasks/{task['id']}", json={"title": "Keel drawings v2"}).json()["tags"] == ["weld", "paint"]
    assert client.patch(f"/api/tasks/{task['id']}", json={"title": "  "}).status_code == 422
    assert client.patch(f"/api/tasks/{task['id']}", json={"project_id": 999}).status_code == 400

    write(1, "C7801/Other.md", "Other")
    assert client.patch(f"/api/tasks/{task['id']}", json={"note_path": None}).json()["note_path"] is None
    assert titles(note_path="C7801/Keel.md") == []
    assert client.patch(f"/api/tasks/{task['id']}", json={"note_path": "C7801/Other.md"}).json()["note_path"] == "C7801/Other.md"
    assert client.patch(f"/api/tasks/{task['id']}", json={"note_path": "missing.md"}).status_code == 400
    assert client.patch(f"/api/tasks/{task['id']}", json={"note_path": "../a.md"}).status_code == 400
    # A note can have many tasks.
    client.patch(f"/api/tasks/{task['id']}", json={"note_path": "C7801/Keel.md"})
    weld = client.post("/api/tasks", json={"space_id": 1, "title": "Keel weld", "note_path": "C7801/Keel.md"}).json()
    assert titles(note_path="C7801/Keel.md") == ["Keel drawings v2", "Keel weld"]
    client.delete(f"/api/tasks/{weld['id']}")

    assert client.delete(f"/api/tasks/{task['id']}").status_code == 204
    assert titles() == ["Unassigned"]
    assert client.get(f"/api/tasks/{task['id']}").status_code == 404
    assert client.get("/api/spaces/1/tags").json() == ["Admin"]


def test_create_task_validation(client):
    assert client.post("/api/tasks", json={"space_id": 1, "title": " "}).status_code == 422
    assert client.post("/api/tasks", json={"space_id": 1, "title": "x", "project_id": 42}).status_code == 400
    assert client.post("/api/tasks", json={"space_id": 7, "title": "x"}).status_code == 404
    assert client.post("/api/tasks", json={"space_id": 1, "title": "x", "note_path": "../a.md"}).status_code == 400


def test_startup_moves_old_note_links_onto_tasks(client):
    with database.SessionLocal() as db:
        linked, gone, plain = Task(space_id=1, title="Linked"), Task(space_id=1, title="Gone"), Task(space_id=1, title="Plain")
        db.add_all([linked, gone, plain])
        db.flush()
        db.add_all(
            [
                TaskNoteLink(task_id=linked.id, note_path="B.md"),
                TaskNoteLink(task_id=linked.id, note_path="A.md"),
                TaskNoteLink(task_id=gone.id, note_path="C.md"),
            ]
        )
        soft_delete(db, gone)
        db.commit()
        ids = (linked.id, gone.id, plain.id)

        spaces.migrate(db)
        spaces.migrate(db)  # safe to run again

        rows = db.scalars(select(Task).where(Task.id.in_(ids)).execution_options(include_deleted=True))
        assert {t.title: t.note_path for t in rows} == {"Linked": "A.md", "Gone": "C.md", "Plain": None}
        assert db.scalars(select(TaskNoteLink)).all() == []


def test_projects_and_gantt_are_per_space(client):
    other = client.post("/api/spaces", json={"name": "Private"}).json()["id"]
    with database.SessionLocal() as db:
        work, home, idle = Project(code="C7801", name="C7801"), Project(code="HOME", name="Home"), Project(code="X", name="X")
        db.add_all([work, home, idle])
        db.flush()
        db.add_all(
            [
                Task(project_id=work.id, title="Gantt", is_gantt_task=True, start_date=date(2026, 10, 1)),
                Task(space_id=other, project_id=home.id, title="Paint", is_gantt_task=True),
            ]
        )
        db.commit()

    assert [p["code"] for p in client.get("/api/projects", params={"space_id": 1}).json()] == ["C7801", "X"]
    assert [p["code"] for p in client.get("/api/projects", params={"space_id": other}).json()] == ["HOME"]
    assert [p["code"] for p in client.get("/api/gantt", params={"space_id": other}).json()["projects"]] == ["HOME"]


# --- Agent context ----------------------------------------------------------------


def reply(content=None, tool_calls=None):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content, tool_calls=tool_calls))])


def tool_call(name, arguments):
    return SimpleNamespace(id="call-1", function=SimpleNamespace(name=name, arguments=json.dumps(arguments)))


@pytest.fixture
def model(monkeypatch):
    script, calls = [], []

    def completion(**kwargs):
        calls.append({**kwargs, "messages": list(kwargs["messages"])})
        return script.pop(0)

    monkeypatch.setattr(agent.litellm, "completion", completion)
    return SimpleNamespace(script=script, calls=calls)


@pytest.fixture
def settings():
    return Settings(_env_file=None, gemini_api_key="test-key", chat_model="gemini/test-model")


@pytest.fixture
def two_spaces(client):
    other = client.post("/api/spaces", json={"name": "Private"}).json()["id"]
    write(1, "Standards/ISO 12215.md", "Scantlings per ISO 12215-5.")
    write(1, "C7801/Design/Keel.md", "Keel design notes")
    write(other, "Garden.md", "Keel of the dinghy in the garden")
    client.put("/api/folders/meta", json={"space_id": 1, "path": "Standards", "is_reference": True})
    project_id = client.put("/api/folders/meta", json={"space_id": 1, "path": "C7801", "is_project": True}).json()[
        "project_id"
    ]
    task = client.post(
        "/api/tasks",
        json={"space_id": 1, "project_id": project_id, "title": "Keel drawings", "status": "todo", "note_path": "C7801/Design/Keel.md"},
    ).json()
    client.post("/api/tasks", json={"space_id": 1, "project_id": project_id, "title": "Old", "status": "done"})
    client.post("/api/tasks", json={"space_id": other, "title": "Mow the lawn"})
    return SimpleNamespace(other=other, project_id=project_id, task=task)


def test_system_prompt_includes_reference_data_and_project_tasks(two_spaces, model, settings):
    model.script.append(reply("ok"))

    agent.run_chat(
        [ChatMessage(role="user", content="hi")],
        AccessMode.READ_ONLY,
        space_id=1,
        note_path="C7801/Design/Keel.md",
        settings=settings,
    )

    system = model.calls[0]["messages"][0]["content"]
    assert '("Default")' in system
    assert "Scantlings per ISO 12215-5." in system and "`Standards`" in system
    assert "project folder `C7801`" in system
    assert f"#{two_spaces.task['id']} Keel drawings · todo" in system
    assert "Old" not in system  # finished tasks are left out
    assert "Tasks linked to the open note" in system
    assert "Mow the lawn" not in system


def test_system_prompt_outside_a_project(two_spaces, model, settings):
    model.script.append(reply("ok"))

    agent.run_chat([ChatMessage(role="user", content="hi")], AccessMode.READ_ONLY, space_id=two_spaces.other, settings=settings)

    system = model.calls[0]["messages"][0]["content"]
    assert '("Private")' in system
    assert "Reference Data" not in system and "project folder" not in system


def test_chat_tools_are_limited_to_the_active_space(client, two_spaces, model, settings, monkeypatch):
    monkeypatch.setattr(agent, "get_settings", lambda: settings)
    model.script.extend(
        [reply(tool_calls=[tool_call("search_notes", {"query": "keel"})]), reply(tool_calls=[tool_call("list_tasks", {})]), reply("done")]
    )

    response = client.post(
        "/api/chat",
        json={"messages": [{"role": "user", "content": "keel?"}], "access_mode": "read_only", "space_id": two_spaces.other},
    )

    assert response.status_code == 200
    results = [json.loads(m["content"]) for m in model.calls[-1]["messages"] if isinstance(m, dict) and m["role"] == "tool"]
    assert [r["path"] for r in results[0]["results"]] == ["Garden.md"]
    assert [t["title"] for t in results[1]["tasks"]] == ["Mow the lawn"]
    assert client.post(
        "/api/chat", json={"messages": [{"role": "user", "content": "x"}], "space_id": 99}
    ).status_code == 404


def test_write_note_goes_to_the_active_space(client, two_spaces, model, settings, monkeypatch):
    monkeypatch.setattr(agent, "get_settings", lambda: settings)
    model.script.extend([reply(tool_calls=[tool_call("write_note", {"path": "Todo.md", "content": "Buy seeds"})]), reply("saved")])

    client.post(
        "/api/chat",
        json={"messages": [{"role": "user", "content": "note"}], "access_mode": "write_directly", "space_id": two_spaces.other},
    )

    assert (spaces.content_dir(two_spaces.other) / "Todo.md").is_file()
    assert not (spaces.content_dir(1) / "Todo.md").exists()
    with database.SessionLocal() as db:
        ids = db.scalars(select(HistoryRecord.entity_id).where(HistoryRecord.entity_type == "Note")).all()
    # Unique across spaces; Default space notes keep their bare path.
    assert f"spaces/{two_spaces.other}/content/Todo.md" in ids


def test_list_tasks_by_project_folder(two_spaces):
    assert [t["title"] for t in agent.list_tasks(project="c7801", space_id=1)["tasks"]] == ["Keel drawings"]
    with pytest.raises(agent.ToolError):
        agent.list_tasks(project="NOPE", space_id=1)


def test_folder_meta_is_per_space(two_spaces):
    with database.SessionLocal() as db:
        assert [m.path for m in db.scalars(select(FolderMeta).where(FolderMeta.space_id == two_spaces.other))] == []
    assert Status.BACKLOG.value == "backlog"


# --- Saved task views (Phase 9.1) -------------------------------------------------


def test_default_views_are_seeded_per_space(client):
    views = client.get("/api/views?space_id=1").json()
    assert [(v["name"], v["view_type"]) for v in views] == [("Kanban", "kanban"), ("Backlog", "backlog"), ("Gantt", "gantt")]
    assert views[0]["filters"] == {"project_id": None, "assignee": None, "tag": None, **NO_ADVANCED_FILTERS}

    space = client.post("/api/spaces", json={"name": "Private"}).json()
    assert [v["view_type"] for v in client.get(f"/api/views?space_id={space['id']}").json()] == ["kanban", "backlog", "gantt"]
    assert client.get("/api/views?space_id=99").status_code == 404


def test_deleted_views_are_not_seeded_again(client):
    for view in client.get("/api/views?space_id=1").json():
        assert client.delete(f"/api/views/{view['id']}").status_code == 204
    with database.SessionLocal() as db:
        main.seed_views(db, 1)
    assert client.get("/api/views?space_id=1").json() == []


def test_view_crud(client):
    with database.SessionLocal() as db:
        db.add(Project(code="C7801", name="Hull"))
        db.commit()
        project_id = db.scalars(select(Project.id)).one()

    created = client.post(
        "/api/views",
        json={"space_id": 1, "name": " C7801 Kanban ", "view_type": "kanban", "filters": {"project_id": project_id}},
    )
    assert created.status_code == 201
    view = created.json()
    assert (view["name"], view["view_type"]) == ("C7801 Kanban", "kanban")
    assert view["filters"] == {"project_id": [project_id], "assignee": None, "tag": None, **NO_ADVANCED_FILTERS}
    assert client.get(f"/api/views/{view['id']}").json() == view

    renamed = client.put(f"/api/views/{view['id']}", json={"name": "Hull board"}).json()
    assert renamed["name"] == "Hull board"
    assert renamed["filters"]["project_id"] == [project_id]

    refiltered = client.put(f"/api/views/{view['id']}", json={"filters": {"assignee": " Jose ", "tag": " weld "}}).json()
    assert refiltered["name"] == "Hull board"
    assert refiltered["filters"] == {"project_id": None, "assignee": ["Jose"], "tag": "weld", **NO_ADVANCED_FILTERS}

    assert client.delete(f"/api/views/{view['id']}").status_code == 204
    assert view["id"] not in [v["id"] for v in client.get("/api/views?space_id=1").json()]
    assert client.get(f"/api/views/{view['id']}").status_code == 404
    assert client.put(f"/api/views/{view['id']}", json={"name": "x"}).status_code == 404
    assert client.delete(f"/api/views/{view['id']}").status_code == 404

    with database.SessionLocal() as db:
        actions = db.scalars(
            select(HistoryRecord.action).where(
                HistoryRecord.entity_type == "TaskView", HistoryRecord.entity_id == str(view["id"])
            )
        ).all()
    assert actions == ["create", "update", "update", "delete"]


@pytest.mark.parametrize(
    "payload",
    [
        {"space_id": 1, "name": "  ", "view_type": "kanban"},
        {"space_id": 1, "name": "Board", "view_type": "calendar"},
        {"space_id": 1, "name": "x" * 65, "view_type": "kanban"},
    ],
)
def test_create_view_validation(client, payload):
    assert client.post("/api/views", json=payload).status_code == 422


def test_views_saved_with_single_filter_values_load_as_lists(client):
    view_id = client.get("/api/views?space_id=1").json()[0]["id"]
    with database.SessionLocal() as db:
        view = db.get(TaskView, view_id)
        view.filters = {"project_id": 7, "assignee": " Jose ", "priority": "high", "status": "blocked"}
        db.commit()
    filters = client.get(f"/api/views/{view_id}").json()["filters"]
    assert (filters["project_id"], filters["assignee"]) == ([7], ["Jose"])
    assert (filters["priority"], filters["status"]) == (["high"], ["blocked"])


def test_multi_select_view_filters(client):
    filters = {"assignee": ["Jose", " ", "Jose"], "priority": ["high", "urgent"], "status": []}
    view = client.post("/api/views", json={"space_id": 1, "name": "Mine", "view_type": "list", "filters": filters})
    assert view.status_code == 201, view.text
    saved = view.json()["filters"]
    assert (saved["assignee"], saved["priority"], saved["status"]) == (["Jose", ""], ["high", "urgent"], None)
    assert client.post("/api/views", json={**view.json(), "filters": {"priority": ["whenever"]}}).status_code == 422


def test_view_references_must_exist(client):
    assert client.post("/api/views", json={"space_id": 99, "name": "A", "view_type": "gantt"}).status_code == 404
    unknown_project = {"space_id": 1, "name": "A", "view_type": "gantt", "filters": {"project_id": 999}}
    assert client.post("/api/views", json=unknown_project).status_code == 400
    view_id = client.get("/api/views?space_id=1").json()[0]["id"]
    assert client.put(f"/api/views/{view_id}", json={"filters": {"project_id": 999}}).status_code == 400
    assert client.put(f"/api/views/{view_id}", json={"filters": {"project_id": [999]}}).status_code == 400
    assert client.put(f"/api/views/{view_id}", json={"name": " "}).status_code == 422


# --- Default note folders and quick notes (phase-25) ---------------------------------------------------------------


def space_history(space_id):
    with database.SessionLocal() as db:
        return [
            r.snapshot
            for r in db.scalars(
                select(HistoryRecord)
                .where(HistoryRecord.entity_type == "Space", HistoryRecord.entity_id == str(space_id))
                .order_by(HistoryRecord.id)
            )
        ]


def test_new_spaces_have_the_default_note_folders(client):
    space = client.post("/api/spaces", json={"name": "Private"}).json()

    assert space["default_folders"] == {"quick_notes": "Inbox", "meeting_notes": "Meetings"}
    assert client.get("/api/spaces").json()[0]["default_folders"] == {"quick_notes": "Inbox", "meeting_notes": "Meetings"}


def test_update_default_note_folders(client):
    response = client.put(
        "/api/spaces/1", json={"default_folders": {"quick_notes": "\\Capture\\Quick/", "meeting_notes": ""}}
    )

    assert response.status_code == 200
    assert response.json()["default_folders"] == {"quick_notes": "Capture/Quick", "meeting_notes": ""}
    assert client.get("/api/spaces").json()[0]["default_folders"] == {"quick_notes": "Capture/Quick", "meeting_notes": ""}
    snapshots = space_history(1)
    assert snapshots and snapshots[-1]["default_folders"] == {"quick_notes": "Capture/Quick", "meeting_notes": ""}
    # Other preferences are kept; a folder left out (or null) is its default.
    assert client.put("/api/spaces/1", json={"name": "Work"}).json()["default_folders"]["quick_notes"] == "Capture/Quick"
    partial = client.put("/api/spaces/1", json={"default_folders": {"meeting_notes": None}}).json()
    assert partial["default_folders"] == {"quick_notes": "Inbox", "meeting_notes": "Meetings"}


@pytest.mark.parametrize(
    "folder",
    ["..", "Notes/../Secrets", ".hidden", "Notes/.git", "./Notes", "A:B", "What?", "a|b", "x\x01", "a//b", "x" * 201],
)
def test_default_note_folders_are_validated(client, folder):
    response = client.put("/api/spaces/1", json={"default_folders": {"quick_notes": folder}})

    assert response.status_code == 422
    assert client.get("/api/spaces").json()[0]["default_folders"]["quick_notes"] == "Inbox"


def test_invalid_stored_default_folders_fall_back_to_the_defaults(client):
    with database.SessionLocal() as db:
        db.get(Space, 1).default_folders = {"quick_notes": "../escape", "meeting_notes": "Calls"}
        db.commit()

    assert client.get("/api/spaces").json()[0]["default_folders"] == {"quick_notes": "Inbox", "meeting_notes": "Calls"}


def test_renaming_or_moving_a_default_folder_updates_the_space(client):
    client.put("/api/spaces/1", json={"default_folders": {"quick_notes": "Work/Inbox", "meeting_notes": "Meetings"}})
    write(1, "Work/Inbox/a.md", "a")
    write(1, "Meetings/b.md", "b")
    (spaces.content_dir(1) / "Archive").mkdir()

    client.post("/api/content/rename", json={"space_id": 1, "path": "Work", "name": "Job"})
    client.post("/api/content/move", json={"space_id": 1, "path": "Meetings", "destination": "Archive"})

    folders = client.get("/api/spaces").json()[0]["default_folders"]
    assert folders == {"quick_notes": "Job/Inbox", "meeting_notes": "Archive/Meetings"}
    # A folder that only shares a prefix is left alone.
    write(1, "Archive/MeetingsOld/c.md", "c")
    client.post("/api/content/rename", json={"space_id": 1, "path": "Archive/MeetingsOld", "name": "Old"})
    assert client.get("/api/spaces").json()[0]["default_folders"]["meeting_notes"] == "Archive/Meetings"


def test_default_folders_are_per_space(client):
    other = client.post("/api/spaces", json={"name": "Private"}).json()["id"]
    client.put(f"/api/spaces/{other}", json={"default_folders": {"quick_notes": "Scratch"}})
    write(1, "Inbox/a.md", "a")

    client.post("/api/content/rename", json={"space_id": 1, "path": "Inbox", "name": "Capture"})

    by_id = {s["id"]: s["default_folders"] for s in client.get("/api/spaces").json()}
    assert by_id[1]["quick_notes"] == "Capture"
    assert by_id[other]["quick_notes"] == "Scratch"


def test_create_note_with_content_and_tags_in_a_new_folder(client, monkeypatch):
    monkeypatch.setattr(main, "_today", lambda: date(2026, 12, 29))

    response = client.post(
        "/api/notes",
        json={
            "space_id": 1,
            "path": "Meetings/Standup",
            "content": "First line\n\nMore",
            "tags": [" urgent ", "urgent", "", "hull"],
        },
    )

    assert response.status_code == 201
    note = response.json()
    assert note["path"] == "Meetings/Standup.md"
    assert note["content"] == "First line\n\nMore"
    # No `title` added: the note is shown by its first line until it is given one.
    assert note["frontmatter"] == {"tags": ["urgent", "hull"], "created": "2026-12-29", "state": "draft"}
    assert (spaces.content_dir(1) / "Meetings").is_dir()
    stored = file_layer.read_note("Meetings/Standup.md", notes_dir=spaces.content_dir(1))
    assert stored["content"].strip() == "First line\n\nMore"
    assert [action for action, _, _ in note_history("Meetings/Standup.md")] == ["create"]


def test_create_note_tags_merge_with_template_and_project_tags(client, monkeypatch):
    monkeypatch.setattr(main, "_today", lambda: date(2026, 12, 29))
    (spaces.content_dir(1) / "C7801").mkdir(parents=True)
    flag(1, "C7801", is_project=True)
    (spaces.templates_dir(1) / "Tagged.md").write_text("---\ntags:\n- meeting\n---\n# {title}\n", encoding="utf-8")

    note = client.post(
        "/api/notes",
        json={"space_id": 1, "path": "C7801/Sync", "template": "Tagged.md", "tags": ["meeting", "hull"], "content": "x"},
    ).json()

    assert note["frontmatter"]["tags"] == ["meeting", "hull", "C7801"]
    assert note["content"].startswith("# Sync")  # a template wins over `content`


def test_create_note_unique_suffixes_a_taken_path(client):
    write(1, "Inbox/Quick note.md", "taken")

    assert client.post("/api/notes", json={"space_id": 1, "path": "Inbox/Quick note"}).status_code == 409
    first = client.post("/api/notes", json={"space_id": 1, "path": "Inbox/Quick note", "unique": True, "content": "a"})
    second = client.post("/api/notes", json={"space_id": 1, "path": "Inbox/Quick note.md", "unique": True})
    fresh = client.post("/api/notes", json={"space_id": 1, "path": "Inbox/Other", "unique": True})

    assert first.status_code == 201
    assert first.json()["path"] == "Inbox/Quick note_2.md"
    assert second.json()["path"] == "Inbox/Quick note_3.md"
    assert fresh.json()["path"] == "Inbox/Other.md"
    assert (spaces.content_dir(1) / "Inbox" / "Quick note.md").read_text(encoding="utf-8") == "taken"


def test_create_note_content_is_limited(client):
    too_long = {"space_id": 1, "path": "Big", "content": "x" * 200_001}
    assert client.post("/api/notes", json=too_long).status_code == 422


def test_note_title_skips_fenced_widget_blocks():
    listen = '```listen\n{"id":"lw_1","status":"completed"}\n```'
    assert spaces.note_title(f"{listen}\n\n# Frame 12 review\n") == "Frame 12 review"
    assert spaces.note_title(f"\n{listen}\n") == "(empty note)"
    assert spaces.note_title("```whiteboard\n{}\n```\nSketch notes") == "Sketch notes"
    assert spaces.note_title("~~~listen\n```\nnot closed by backticks\n~~~\nAfter tildes") == "After tildes"
    assert spaces.note_title("````listen\n```\nstill inside\n````\nOutside") == "Outside"
    assert spaces.note_title("Plain first line\n```listen\n{}\n```") == "Plain first line"


def test_note_summary_never_titles_a_note_after_its_widget(tmp_path):
    listen = '```listen\n{"id":"lw_1","status":"idle"}\n```'
    file_layer.write_note("Meetings/Standup.md", f"{listen}\n", {}, "write_directly", notes_dir=tmp_path)
    file_layer.write_note("Meetings/Review.md", f"{listen}\n\nAgenda first\n", {}, "write_directly", notes_dir=tmp_path)

    assert spaces.note_summary("Meetings/Standup.md", tmp_path).title == "Standup"
    assert spaces.note_summary("Meetings/Review.md", tmp_path).title == "Agenda first"


# --- phase-25 round 7: card snapshot (`NoteRecent.preview`) ------------------------------------------------------

RUDDER = "/api/notes/image/rudder.svg?space_id=1"


def preview(content, title=""):
    return [item.model_dump(exclude_defaults=True) for item in spaces.note_preview(content, title=title)]


def test_preview_keeps_natural_document_order():
    """The card shows the top of the note as written: an image is shown where it is, never hoisted."""
    prose_first = preview(f"Hull lines are faired.\n\n![rudder]({RUDDER})\n")
    assert prose_first == [
        {"kind": "text", "text": "Hull lines are faired."},
        {"kind": "image", "src": RUDDER, "alt": "rudder"},
    ]
    image_first = preview(f"![rudder]({RUDDER})\n\nHull lines are faired.\n")
    assert [item["kind"] for item in image_first] == ["image", "text"]

    buried = "\n".join(f"- step {n}" for n in range(1, 20)) + f"\n![rudder]({RUDDER})\n"
    items = preview(buried)
    assert [item["kind"] for item in items] == ["bullet"] * 6
    assert all(item["kind"] != "image" for item in items)


def test_preview_shows_at_most_one_image():
    items = preview(f"![a]({RUDDER})\n\n![b](/api/notes/image/b.png)\n\nAfter\n")
    assert [item["kind"] for item in items] == ["image", "text"]
    assert items[0]["src"] == RUDDER


def test_preview_images_only_from_the_notes_api():
    """CLAUDE.md §3: local paths, file://, /api/local-files and external URLs never reach a card."""
    html_double = f'<img src="{RUDDER}" alt="Rudder">'
    html_single = f"<img alt='Rudder' src='{RUDDER}'>"
    assert preview(html_double) == [{"kind": "image", "src": RUDDER, "alt": "Rudder"}]
    assert preview(html_single) == [{"kind": "image", "src": RUDDER, "alt": "Rudder"}]
    for src in (
        r"Y:\Projects\C7801\rudder.png",
        r"Y:\My Projects\C7801\rudder drawing.png",
        "file:///C:/Users/designer/rudder.png",
        "/api/local-files/rudder.png?space_id=1",
        "https://example.com/rudder.png",
        "smb://server/share/rudder.png",
    ):
        for markup in (f"![rudder]({src})", f"![rudder](<{src}>)", f'<img src="{src}" alt="rudder">', f"<img src='{src}'>"):
            items = preview(f"Before\n\n{markup}\n\nAfter\n")
            assert all(item["kind"] != "image" for item in items), markup
            assert not any(src in str(item) for item in items), markup


def test_preview_checklists_bullets_and_headings():
    content = "# Keel plan\n\n## Steps\n\n- [x] Order bolts\n- [ ] Fit **keel**\n* loose item\n2) numbered item\n"
    assert preview(content, title="Keel plan") == [
        {"kind": "heading", "text": "Steps"},
        {"kind": "check", "text": "Order bolts", "checked": True},
        {"kind": "check", "text": "Fit keel"},
        {"kind": "bullet", "text": "loose item"},
        {"kind": "bullet", "text": "numbered item"},
    ]
    # Only a leading heading that repeats the title is skipped.
    assert preview("# Other heading\n\nBody", title="Keel plan")[0] == {"kind": "heading", "text": "Other heading"}
    assert preview("Body\n\n# Keel plan\n", title="keel PLAN")[1] == {"kind": "heading", "text": "Keel plan"}


def test_preview_strips_inline_markdown_html_and_task_pills():
    content = (
        'Call **Ana** about __bolts__, ~~old~~ `code` and [Fit keel](/tasks/12 "ref:task") '
        "<span style='color:red'>urgent</span><br>now &amp; $x^2$ costs $5 and $10\n"
        "second line of the paragraph\n"
    )
    assert preview(content) == [
        {
            "kind": "text",
            "text": "Call Ana about bolts, old code and Fit keel urgent now & x^2 costs $5 and $10 "
            "second line of the paragraph",
        }
    ]


def test_preview_tables_and_math():
    content = "| Part | Qty |\n| --- | :---: |\n| Bolt | 12 |\n\n$$\nE = mc^2\n$$\n"
    assert preview(content) == [
        {"kind": "text", "text": "Part | Qty"},
        {"kind": "text", "text": "Bolt | 12"},
        {"kind": "text", "text": "E = mc^2"},
    ]


def test_preview_truncates_to_budget():
    items = spaces.note_preview("word " * 200, max_chars=50)
    assert len(items) == 1 and items[0].text.endswith("…") and len(items[0].text) == 50
    assert len(spaces.note_preview("\n".join(f"- {n}" for n in range(20)), max_items=4)) == 4


def _listen(**data):
    return "```listen\n" + json.dumps(data) + "\n```"


def test_preview_meeting_notes():
    recording = _listen(
        dialogue="[00:00:01 - 00:00:04] **Ana:** Keel bolts are late.\n[00:00:05 - 00:00:09] **Rui:** Chase the yard.",
        full_text="ignored",
    )
    # Typed notes are kept, the recording is a compact chip in its place.
    typed = preview(f"# Standup\n\n{recording}\n\n- [ ] Chase the yard\nBolts due Friday\n", title="Standup")
    assert typed == [
        {"kind": "widget", "text": "Meeting recording"},
        {"kind": "check", "text": "Chase the yard"},
        {"kind": "text", "text": "Bolts due Friday"},
    ]
    # Transcript only: a clean dialogue snippet (no timestamps or bold), never raw JSON.
    assert preview(f"# Standup\n\n{recording}\n", title="Standup") == [
        {"kind": "text", "text": "Ana: Keel bolts are late. Rui: Chase the yard."}
    ]
    assert preview(_listen(full_text="Plain transcript.")) == [{"kind": "text", "text": "Plain transcript."}]
    # An idle (empty) recording.
    assert preview(_listen(status="idle")) == [{"kind": "widget", "text": "Meeting recording"}]
    assert preview("```listen\n\n```") == [{"kind": "widget", "text": "Meeting recording"}]


def test_preview_desktop_widgets_never_show_json():
    content = (
        '```whiteboard\n{"title": "Hull sketch", "strokes": [[1, 2]]}\n```\n'
        '```spreadsheet\n{"cells": {"A1": "secret"}}\n```\n'
        "```pdf\n{}\n```\n"
        "~~~illustration\nnot json\n~~~\n"
        "```python\nimport os\n\nprint(1)\nprint(2)\n```\n"
    )
    assert preview(content) == [
        {"kind": "widget", "text": "Hull sketch"},
        {"kind": "widget", "text": "Spreadsheet"},
        {"kind": "widget", "text": "PDF"},
        {"kind": "widget", "text": "Illustration"},
        {"kind": "text", "text": "import os"},
        {"kind": "text", "text": "print(1)"},
    ]


def test_recent_notes_preview_newest_first_and_space_scoped(client):
    other = client.post("/api/spaces", json={"name": "Private"}).json()["id"]
    write(1, "Old.md", "# Old\n\n- [x] Done\n")
    write(1, "New.md", f"---\ntags: [hull]\n---\n# New\n\n![rudder]({RUDDER})\nFresh text\n")
    write(other, "Secret.md", "# Secret\n\nOther space only\n")
    os.utime(spaces.content_dir(1) / "Old.md", (1_700_000_000, 1_700_000_000))
    os.utime(spaces.content_dir(1) / "New.md", (1_800_000_000, 1_800_000_000))

    recent = client.get("/api/notes/recent", params={"space_id": 1}).json()
    assert [(n["path"], n["title"], n["tags"]) for n in recent] == [("New.md", "New", ["hull"]), ("Old.md", "Old", [])]
    assert recent[0]["preview"] == [
        {"kind": "image", "text": "", "checked": False, "src": RUDDER, "alt": "rudder"},
        {"kind": "text", "text": "Fresh text", "checked": False, "src": "", "alt": ""},
    ]
    assert recent[1]["preview"] == [{"kind": "check", "text": "Done", "checked": True, "src": "", "alt": ""}]
    assert "Other space only" not in json.dumps(recent)

    secret = client.get("/api/notes/recent", params={"space_id": other}).json()
    assert [(n["path"], [i["text"] for i in n["preview"]]) for n in secret] == [("Secret.md", ["Other space only"])]
