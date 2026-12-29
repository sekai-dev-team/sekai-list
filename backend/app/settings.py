from functools import lru_cache
from pathlib import Path

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        env_prefix="SHIXU_",
        extra="ignore",
    )

    env: str = "development"
    allowed_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]
    account_db: Path = Path(".accounts/accounts.sqlite3")
    account_key_file: Path = Path(".accounts/encryption.key")
    linear_workspace_id: str | None = None
    linear_session_ttl_seconds: int = 90 * 86400
    # Optional OpenAI-compatible endpoint for the in-app agent harness.
    agent_base_url: str | None = None
    agent_api_key: SecretStr | None = None
    agent_model: str = "deepseek/deepseek-flash"
    agent_reasoning_effort: str | None = "none"
    agent_timeout_seconds: float = 60.0
    agent_max_steps: int = 8
    agent_db: Path = Path(".accounts/agent.sqlite3")


@lru_cache
def get_settings() -> Settings:
    return Settings()
