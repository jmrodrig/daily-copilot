import pytest

import cad_rules
import database
import file_layer
import spaces
from models import Space
from schemas import DEFAULT_CAD_RULES_NOTE_PATH, InventorVaultMcpSettings


@pytest.fixture
def db():
    with database.SessionLocal() as session:
        session.add(Space(id=spaces.DEFAULT_SPACE_ID, name=spaces.DEFAULT_SPACE_NAME))
        session.commit()
        yield session


def test_ensure_folder_creates_it_as_reference_data(db, notes_dir):
    folder = cad_rules.ensure_cad_rules_folder(db, 1)
    assert folder == notes_dir / "CAD Rules" and folder.is_dir()
    assert spaces.folder_metas(db, 1)["CAD Rules"].is_reference is True
    cad_rules.ensure_cad_rules_folder(db, 1)  # idempotent
    assert spaces.reference_folders(db, 1) == ["CAD Rules"]


def test_default_note_path_is_generic():
    assert cad_rules.DEFAULT_RULES_NOTE == DEFAULT_CAD_RULES_NOTE_PATH == "CAD Rules/Autodesk Inventor CAD Rules.md"


def test_seeding_writes_the_generic_note_once_and_marks_the_folder(db, notes_dir):
    assert cad_rules.seed_default_rules_note(db, 1) is True
    note = file_layer.read_note(cad_rules.DEFAULT_RULES_NOTE, notes_dir=notes_dir)
    assert note["content"].startswith("# Autodesk Inventor CAD Rules")
    assert note["frontmatter"]["type"] == "cad-rule"
    assert spaces.reference_folders(db, 1) == ["CAD Rules"]

    # A second run leaves a hand-edited note alone, and a deleted note stays deleted while its folder is there.
    file_layer.write_note(cad_rules.DEFAULT_RULES_NOTE, "# Mine\n", note["frontmatter"], "write_directly", notes_dir=notes_dir)
    assert cad_rules.seed_default_rules_note(db, 1) is False
    assert file_layer.read_note(cad_rules.DEFAULT_RULES_NOTE, notes_dir=notes_dir)["content"].startswith("# Mine")
    (notes_dir / cad_rules.DEFAULT_RULES_NOTE).unlink()
    assert cad_rules.seed_default_rules_note(db, 1) is False
    assert not (notes_dir / cad_rules.DEFAULT_RULES_NOTE).exists()


def test_ensure_rules_note_recreates_a_missing_note(db, notes_dir):
    assert cad_rules.ensure_rules_note(db, 1) == (cad_rules.DEFAULT_RULES_NOTE, True)
    assert cad_rules.ensure_rules_note(db, 1) == (cad_rules.DEFAULT_RULES_NOTE, False)
    assert (notes_dir / cad_rules.DEFAULT_RULES_NOTE).is_file()


def test_new_spaces_and_migrated_spaces_are_seeded(seeding_cad_rules, db, notes_dir):
    created = spaces.create_space(db, "Second")
    assert (spaces.content_dir(created.id) / cad_rules.DEFAULT_RULES_NOTE).is_file()
    assert spaces.reference_folders(db, created.id) == ["CAD Rules"]

    spaces.migrate(db)
    assert (notes_dir / cad_rules.DEFAULT_RULES_NOTE).is_file()


def test_proposal_for_a_missing_default_note_does_not_write(notes_dir):
    edit = cad_rules.build_cad_rule_proposal(
        notes_dir, "Deck parameters", "Deck thickness rule", "Thickness is driven by `d0`.", ["C:\\CAD\\Deck.ipt"]
    )
    assert edit.path == cad_rules.DEFAULT_RULES_NOTE
    assert edit.previous_content is None and edit.base_hash is None
    assert edit.frontmatter["type"] == "cad-rule"
    assert edit.content.startswith("# Autodesk Inventor CAD Rules\n\n## Deck thickness rule\n\n*Topic: Deck parameters*")
    assert "Thickness is driven by `d0`." in edit.content and "- `C:\\CAD\\Deck.ipt`" in edit.content
    assert not (notes_dir / "CAD Rules").exists()  # a proposal never touches the disk


def test_proposal_appends_to_the_existing_note_and_carries_the_base_hash(notes_dir):
    file_layer.write_note(
        cad_rules.DEFAULT_RULES_NOTE, "# Rules\n\nOld text.\n", {"type": "cad-rule"}, "write_directly", notes_dir=notes_dir
    )
    edit = cad_rules.build_cad_rule_proposal(notes_dir, "Keel taper", "Keel", "New detail.")
    assert edit.previous_content == "# Rules\n\nOld text.\n"
    assert edit.content.startswith("# Rules\n\nOld text.") and "## Keel\n\n*Topic: Keel taper*\n\nNew detail." in edit.content
    assert edit.base_hash == file_layer.note_hash(cad_rules.DEFAULT_RULES_NOTE, notes_dir=notes_dir)


def test_proposal_targets_any_note_of_the_space(notes_dir):
    file_layer.write_note("Notes/My rules.md", "# My rules\n", {}, "write_directly", notes_dir=notes_dir)
    edit = cad_rules.build_cad_rule_proposal(notes_dir, "", "Hole sizes", "Use M6.", target_note_path="Notes/My rules.md")
    assert edit.path == "Notes/My rules.md" and edit.previous_content == "# My rules\n"
    assert edit.content.endswith("## Hole sizes\n\nUse M6.\n")

    fresh = cad_rules.build_cad_rule_proposal(notes_dir, "", "Hole sizes", "Use M6.", target_note_path="Other/Plan.md")
    assert fresh.path == "Other/Plan.md" and fresh.content.startswith("# Plan\n\n## Hole sizes")


def test_proposal_needs_a_title_and_body_and_a_note_inside_the_space(notes_dir):
    with pytest.raises(ValueError):
        cad_rules.build_cad_rule_proposal(notes_dir, "t", " ", "body")
    with pytest.raises(ValueError):
        cad_rules.build_cad_rule_proposal(notes_dir, "t", "title", "")
    with pytest.raises(ValueError):
        cad_rules.build_cad_rule_proposal(notes_dir, "t", "title", "body", target_note_path="../../evil.md")


def test_moving_the_linked_note_updates_the_space_settings(db, notes_dir):
    link = InventorVaultMcpSettings(rules_note_path="CAD Rules/Autodesk Inventor CAD Rules.md")
    spaces.set_inventor_vault_settings(db, 1, link)
    spaces.relocate(db, 1, "CAD Rules", "Standards")
    assert spaces.get_inventor_vault_settings(db, 1).rules_note_path == "Standards/Autodesk Inventor CAD Rules.md"
    spaces.relocate(db, 1, "Standards/Autodesk Inventor CAD Rules.md", "Standards/Inventor.md")
    assert spaces.get_inventor_vault_settings(db, 1).rules_note_path == "Standards/Inventor.md"
    spaces.relocate(db, 1, "Elsewhere", "Else")  # unrelated moves leave it alone
    assert spaces.get_inventor_vault_settings(db, 1).rules_note_path == "Standards/Inventor.md"
