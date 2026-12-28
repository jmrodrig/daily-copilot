import sys
from pathlib import Path

# Make backend modules (main, config, database) importable as top-level modules,
# matching how uvicorn runs them from backend/.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pytest  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

import database  # noqa: E402
import model_catalog  # noqa: E402
import spaces  # noqa: E402
import voice  # noqa: E402
from config import Settings  # noqa: E402

_REAL_SEED_CAD_RULES = spaces._seed_cad_rules


@pytest.fixture(autouse=True)
def data_dirs(tmp_path, monkeypatch):
    """Point the spaces (and the legacy notes folder the startup migration moves) and the voice notes' data at
    tmp_path, so no test ever touches the real `data/` or `notes/` folders."""
    # Any other Settings a test builds (e.g. `Settings(_env_file=None, chat_model=...)`) points at tmp_path too, so
    # the model catalog it reads is never the real `data/models_catalog.json`.
    monkeypatch.setenv("COPILOT_DATA_DIR", str(tmp_path / "data"))
    settings = Settings(_env_file=None, data_dir=tmp_path / "data", notes_dir=tmp_path / "legacy-notes")
    monkeypatch.setattr(spaces, "get_settings", lambda: settings)
    # Voice notes keep their recordings, voiceprints and contacts under data_dir too.
    monkeypatch.setattr(voice, "get_settings", lambda: settings)
    # The hot-reloadable model catalog (`<data_dir>/models_catalog.json`) as well.
    monkeypatch.setattr(model_catalog, "get_settings", lambda: settings)
    model_catalog.clear_cache()
    return settings


@pytest.fixture
def notes_dir():
    """The Default space's content/ folder (under tmp_path, see conftest)."""
    root = spaces.content_dir(spaces.DEFAULT_SPACE_ID)
    root.mkdir(parents=True)
    return root


@pytest.fixture(autouse=True)
def default_db(tmp_path, monkeypatch):
    """Point the default engine/session at a throwaway database, never the real copilot.db.

    The file layer records note history through `database.SessionLocal`.
    """
    engine = database.make_engine(f"sqlite:///{(tmp_path / 'default.db').as_posix()}")
    database.init_db(engine)
    monkeypatch.setattr(database, "engine", engine)
    monkeypatch.setattr(database, "SessionLocal", sessionmaker(bind=engine, autoflush=False, expire_on_commit=False))
    yield engine
    engine.dispose()


@pytest.fixture(autouse=True)
def no_cad_rules_seed(monkeypatch):
    """New and migrated spaces get a default CAD rules note in real use; most tests want empty spaces, so they don't.
    Tests of the seeding use the `seeding_cad_rules` fixture."""
    monkeypatch.setattr(spaces, "_seed_cad_rules", lambda db, space_id: None)


@pytest.fixture
def seeding_cad_rules(monkeypatch, no_cad_rules_seed):
    """Turn the default CAD rules note seeding of `spaces.create_space` / `spaces.migrate` back on."""
    monkeypatch.setattr(spaces, "_seed_cad_rules", _REAL_SEED_CAD_RULES)
