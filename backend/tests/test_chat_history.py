import json
import pytest
from fastapi.testclient import TestClient

import main
import spaces


@pytest.fixture
def client(notes_dir, monkeypatch):
    monkeypatch.setattr(main, "init_db", lambda: None)
    with TestClient(main.app) as c:
        yield c


def test_get_chat_history_empty_when_no_file(client):
    res = client.get("/api/chat/history?space_id=1")
    assert res.status_code == 200
    data = res.json()
    assert data["space_id"] == 1
    assert data["threads"] == []
    assert data["active_id"] is None


def test_put_and_get_chat_history(client):
    payload = {
        "space_id": 1,
        "threads": [
            {
                "id": "t-1",
                "title": "Hull review",
                "createdAt": 1729000000000,
                "updatedAt": 1729000010000,
                "entries": [
                    {"role": "user", "content": "What is the beam of C7801?", "prompt": None, "context": None},
                    {"role": "assistant", "content": "Beam is 4.2m.", "edits": [], "written": [], "toolCalls": []},
                ],
            }
        ],
        "active_id": "t-1",
    }
    put_res = client.put("/api/chat/history", json=payload)
    assert put_res.status_code == 200
    put_data = put_res.json()
    assert put_data["space_id"] == 1
    assert put_data["active_id"] == "t-1"
    assert len(put_data["threads"]) == 1
    assert put_data["threads"][0]["id"] == "t-1"

    # Verify on-disk file
    history_file = spaces.space_dir(1) / "chat_history.json"
    assert history_file.is_file()
    on_disk = json.loads(history_file.read_text(encoding="utf-8"))
    assert on_disk["space_id"] == 1
    assert on_disk["active_id"] == "t-1"
    assert len(on_disk["threads"]) == 1

    # Verify subsequent GET
    get_res = client.get("/api/chat/history?space_id=1")
    assert get_res.status_code == 200
    get_data = get_res.json()
    assert get_data["space_id"] == 1
    assert get_data["active_id"] == "t-1"
    assert len(get_data["threads"]) == 1
    assert get_data["threads"][0]["title"] == "Hull review"


def test_put_overwrites_existing_history(client):
    payload1 = {
        "space_id": 1,
        "threads": [{"id": "t-1", "title": "Old", "createdAt": 1000, "updatedAt": 1000, "entries": []}],
        "active_id": "t-1",
    }
    client.put("/api/chat/history", json=payload1)

    payload2 = {
        "space_id": 1,
        "threads": [
            {"id": "t-1", "title": "Old", "createdAt": 1000, "updatedAt": 1000, "entries": []},
            {"id": "t-2", "title": "New", "createdAt": 2000, "updatedAt": 2000, "entries": []},
        ],
        "active_id": "t-2",
    }
    res = client.put("/api/chat/history", json=payload2)
    assert res.status_code == 200
    data = res.json()
    assert data["active_id"] == "t-2"
    assert len(data["threads"]) == 2

    get_res = client.get("/api/chat/history?space_id=1")
    assert get_res.status_code == 200
    assert len(get_res.json()["threads"]) == 2


def test_chat_history_unknown_space_returns_404(client):
    get_res = client.get("/api/chat/history?space_id=99999")
    assert get_res.status_code == 404

    put_res = client.put("/api/chat/history", json={"space_id": 99999, "threads": [], "active_id": None})
    assert put_res.status_code == 404


# --- Conversations linked to notes (Phase 19, #24) ------------------------------------------------------------


def write_note(notes_dir, path, text="# Note\n"):
    file = notes_dir / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")


def thread(thread_id, linked=None, updated=1000):
    t = {"id": thread_id, "title": thread_id, "createdAt": 1000, "updatedAt": updated, "entries": []}
    if linked is not None:
        t["linkedNotes"] = linked
    return t


def save_threads(client, *threads):
    res = client.put("/api/chat/history", json={"space_id": 1, "threads": list(threads), "active_id": None})
    assert res.status_code == 200


def on_disk():
    data = json.loads((spaces.space_dir(1) / "chat_history.json").read_text(encoding="utf-8"))
    return {t["id"]: t for t in data["threads"]}


def test_linked_notes_are_saved_and_read_back(client):
    save_threads(client, thread("t-1", ["Yachts/C7801/Hull.md"]), thread("t-2"))

    threads = {t["id"]: t for t in client.get("/api/chat/history?space_id=1").json()["threads"]}

    assert threads["t-1"]["linkedNotes"] == ["Yachts/C7801/Hull.md"]
    assert "linkedNotes" not in threads["t-2"]


def test_history_can_be_filtered_by_linked_note(client):
    save_threads(
        client,
        thread("t-1", ["Yachts/Hull.md"]),
        thread("t-2", ["Other.md", "Yachts/Hull.md"]),
        thread("t-3", ["Other.md"]),
        thread("t-4"),
        {"id": "t-5", "linkedNotes": "Yachts/Hull.md"},  # malformed: not a list
    )

    def ids(**params):
        res = client.get("/api/chat/history", params={"space_id": 1, **params})
        assert res.status_code == 200
        return [t["id"] for t in res.json()["threads"]]

    assert ids(note_path="Yachts/Hull.md") == ["t-1", "t-2"]
    assert ids(note_path="/Yachts\\Hull.md") == ["t-1", "t-2"]
    assert ids(note_path="Missing.md") == []
    assert ids(note_path="  ") == ["t-1", "t-2", "t-3", "t-4", "t-5"]
    assert ids() == ["t-1", "t-2", "t-3", "t-4", "t-5"]


def test_patch_links_links_dedupes_and_unlinks(client, notes_dir):
    write_note(notes_dir, "Yachts/Hull.md")
    write_note(notes_dir, "Other.md")
    save_threads(client, thread("t-1", updated=5000), thread("t-2"))

    res = client.patch(
        "/api/chat/history/t-1/links",
        json={"space_id": 1, "linked_notes": ["Yachts/Hull.md", "/Yachts/Hull.md", " ", "Other.md"]},
    )
    assert res.status_code == 200, res.text
    assert res.json()["linkedNotes"] == ["Yachts/Hull.md", "Other.md"]
    assert res.json()["updatedAt"] > 5000
    assert on_disk()["t-1"]["linkedNotes"] == ["Yachts/Hull.md", "Other.md"]
    assert "linkedNotes" not in on_disk()["t-2"]

    res = client.patch("/api/chat/history/t-1/links", json={"space_id": 1, "linked_notes": ["Other.md"]})
    assert res.json()["linkedNotes"] == ["Other.md"]
    res = client.patch("/api/chat/history/t-1/links", json={"space_id": 1, "linked_notes": []})
    assert res.json()["linkedNotes"] == []
    assert on_disk()["t-1"]["linkedNotes"] == []


def test_patch_links_validation(client, notes_dir):
    write_note(notes_dir, "Hull.md")
    save_threads(client, thread("t-1"))

    def patch(thread_id, notes, space_id=1):
        return client.patch(f"/api/chat/history/{thread_id}/links", json={"space_id": space_id, "linked_notes": notes})

    assert patch("t-1", ["Missing.md"]).status_code == 400
    assert patch("t-1", ["../outside.md"]).status_code == 400
    assert patch("nope", ["Hull.md"]).status_code == 404
    assert patch("t-1", ["Hull.md"], space_id=99999).status_code == 404
    assert "linkedNotes" not in on_disk()["t-1"]


def test_patch_links_without_saved_history_is_404(client, notes_dir):
    write_note(notes_dir, "Hull.md")
    res = client.patch("/api/chat/history/t-1/links", json={"space_id": 1, "linked_notes": ["Hull.md"]})
    assert res.status_code == 404


def test_renaming_a_note_relocates_its_linked_conversations(client, notes_dir):
    write_note(notes_dir, "Yachts/Hull.md", "# Hull\n")
    write_note(notes_dir, "Other.md")
    save_threads(client, thread("t-1", ["Yachts/Hull.md", "Other.md"]), thread("t-2", ["Other.md"]), thread("t-3"))

    res = client.post("/api/content/rename", json={"space_id": 1, "path": "Yachts/Hull.md", "name": "Hull lines"})
    assert res.status_code == 200, res.text

    threads = on_disk()
    assert threads["t-1"]["linkedNotes"] == ["Yachts/Hull lines.md", "Other.md"]
    assert threads["t-1"]["updatedAt"] > 1000
    assert threads["t-2"] == thread("t-2", ["Other.md"])  # untouched
    assert threads["t-3"] == thread("t-3")


def test_retitling_a_note_relocates_its_linked_conversations(client, notes_dir):
    write_note(notes_dir, "Hull.md")
    save_threads(client, thread("t-1", ["Hull.md"]))

    res = client.put("/api/notes/file", json={"space_id": 1, "path": "Hull.md", "title": "Hull lines"})
    assert res.status_code == 200, res.text
    assert res.json()["path"] == "Hull lines.md"

    assert on_disk()["t-1"]["linkedNotes"] == ["Hull lines.md"]
    assert on_disk()["t-1"]["updatedAt"] > 1000


def test_moving_a_folder_relocates_linked_conversations(client, notes_dir):
    write_note(notes_dir, "Yachts/C7801/Hull.md")
    write_note(notes_dir, "Yachts/C7801x.md")
    (notes_dir / "Archive").mkdir()
    save_threads(client, thread("t-1", ["Yachts/C7801/Hull.md", "Yachts/C7801x.md"]))

    res = client.post("/api/content/move", json={"space_id": 1, "path": "Yachts/C7801", "destination": "Archive"})
    assert res.status_code == 200, res.text

    # A sibling whose name merely starts with the folder's name stays put.
    assert on_disk()["t-1"]["linkedNotes"] == ["Archive/C7801/Hull.md", "Yachts/C7801x.md"]


def test_moving_a_note_onto_an_already_linked_path_dedupes(client, notes_dir):
    write_note(notes_dir, "A/Hull.md")
    (notes_dir / "B").mkdir()
    save_threads(client, thread("t-1", ["A/Hull.md", "B/Hull.md"]))

    res = client.post("/api/content/move", json={"space_id": 1, "path": "A/Hull.md", "destination": "B"})
    assert res.status_code == 200, res.text

    assert on_disk()["t-1"]["linkedNotes"] == ["B/Hull.md"]


def test_deleting_notes_and_folders_unlinks_conversations(client, notes_dir):
    write_note(notes_dir, "Hull.md")
    write_note(notes_dir, "Yachts/C7801/Deck.md")
    write_note(notes_dir, "Keep.md")
    save_threads(
        client,
        thread("t-1", ["Hull.md", "Keep.md"]),
        thread("t-2", ["Yachts/C7801/Deck.md"]),
        thread("t-3", ["Keep.md"]),
    )

    assert client.delete("/api/content", params={"space_id": 1, "path": "Hull.md"}).status_code == 204
    assert on_disk()["t-1"]["linkedNotes"] == ["Keep.md"]
    assert on_disk()["t-1"]["updatedAt"] > 1000

    assert client.delete("/api/content", params={"space_id": 1, "path": "Yachts"}).status_code == 204
    assert on_disk()["t-2"]["linkedNotes"] == []
    assert on_disk()["t-3"] == thread("t-3", ["Keep.md"])


def test_relocating_without_chat_history_is_fine(client, notes_dir):
    write_note(notes_dir, "Hull.md")
    res = client.post("/api/content/rename", json={"space_id": 1, "path": "Hull.md", "name": "Hull 2"})
    assert res.status_code == 200, res.text
    assert not (spaces.space_dir(1) / "chat_history.json").exists()


def test_relocating_with_invalid_chat_history_leaves_it_alone(client, notes_dir):
    write_note(notes_dir, "Hull.md")
    history_file = spaces.space_dir(1) / "chat_history.json"
    history_file.write_text("{not json", encoding="utf-8")

    assert client.delete("/api/content", params={"space_id": 1, "path": "Hull.md"}).status_code == 204
    assert history_file.read_text(encoding="utf-8") == "{not json"
