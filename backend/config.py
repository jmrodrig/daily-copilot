"""Application settings loaded from environment variables and `backend/.env`."""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="COPILOT_",
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Server
    host: str = "127.0.0.1"
    port: int = 8000

    # Database
    db_path: Path = Path("copilot.db")

    # Spaces: `<data_dir>/spaces/<space_id>/content/` (notes) and `.../templates/`
    data_dir: Path = Path("data")
    # Pre-Phase 9 notes folder; moved into the Default space's content/ on startup
    notes_dir: Path = Path("notes")

    # Model endpoints
    ollama_base_url: str = "http://localhost:11434"
    # litellm model string used to structure Gantt PDF text (needs gemini_api_key)
    gantt_model: str = "gemini/gemini-3.1-pro-preview"
    # Default Co-pilot chat model: a local Claude/Gemini CLI one (no API key), or a litellm model string
    # (needs gemini_api_key)
    chat_model: str = "claude-opus-5-5"

    # Voice notes (see voice.py): the faster-whisper model ("tiny.en", "base.en" or "small.en") and the spoken
    # language ("auto" detects it).
    whisper_model: str = "base.en"
    whisper_language: str = "en"

    # API keys: SecretStr keeps them out of reprs and logs.
    gemini_api_key: SecretStr | None = None
    anthropic_api_key: SecretStr | None = None

    # Autodesk Vault / Inventor (phase 21, see cad_vault.py and cad_inventor.py)
    # Default Vault working folder; a space's MCP servers settings (`Space.mcp_settings`) override it. None: not set.
    vault_local_root: Path | None = None
    vault_client_dir: Path = Path(r"C:\Program Files\Autodesk\Vault Client 2025\Explorer")
    inventor_bin_dir: Path = Path(r"C:\Program Files\Autodesk\Inventor 2025\Bin")
    vault_server: str | None = None
    vault_name: str | None = None
    vault_user: str | None = None
    vault_password: SecretStr | None = None
    vault_auth: Literal["standard", "windows"] = "standard"

    @field_validator("db_path", "data_dir", "notes_dir")
    @classmethod
    def _resolve_path(cls, value: Path) -> Path:
        """Resolve relative paths against backend/, not the current working directory."""
        value = value.expanduser()
        if not value.is_absolute():
            value = BACKEND_DIR / value
        return value.resolve()

    @field_validator(
        "gemini_api_key", "anthropic_api_key", "vault_server", "vault_name", "vault_user", "vault_password",
        "vault_local_root", mode="before"
    )
    @classmethod
    def _blank_to_none(cls, value: object) -> object:
        """Treat empty values (e.g. `COPILOT_GEMINI_API_KEY=`) as unset."""
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("vault_auth", mode="before")
    @classmethod
    def _blank_auth(cls, value: object) -> object:
        """An empty `COPILOT_VAULT_AUTH=` means the default."""
        if isinstance(value, str):
            return value.strip().lower() or "standard"
        return value

    @property
    def database_url(self) -> str:
        return f"sqlite:///{self.db_path.as_posix()}"


@lru_cache
def get_settings() -> Settings:
    return Settings()
