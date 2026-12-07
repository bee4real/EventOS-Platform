"""Service settings, read from the environment (ARC-08, DB-13, SEC-06).

Values are validated but never printed, logged or included in error messages. For local
development the repository's root .env is read as a fallback; real environment variables
always win.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT_ENV_FILE = Path(__file__).resolve().parents[2] / ".env"
MIN_TOKEN_LENGTH = 32


class ConfigError(Exception):
    """A setting is missing or invalid. The message names the setting, never its value."""


def read_env_file(path: Path = ROOT_ENV_FILE) -> dict[str, str]:
    """KEY=VALUE lines from a .env file (no quoting rules, no variable expansion)."""
    if not path.is_file():
        return {}
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        text = line.strip()
        if not text or text.startswith("#") or "=" not in text:
            continue
        key, value = text.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def environment(env: Mapping[str, str] | None = None) -> dict[str, str]:
    """The process environment over the root .env file."""
    if env is not None:
        return dict(env)
    return {**read_env_file(), **os.environ}


def validate_token(token: str | None) -> str:
    if not token or "<" in token or ">" in token:
        raise ConfigError("ANALYTICS_SERVICE_TOKEN is missing or still a placeholder.")
    if len(token) < MIN_TOKEN_LENGTH or token != token.strip():
        raise ConfigError(
            f"ANALYTICS_SERVICE_TOKEN must be at least {MIN_TOKEN_LENGTH} characters, "
            "with no surrounding spaces."
        )
    return token


def validate_database_url(url: str | None, name: str) -> str:
    if not url or "<" in url or ">" in url:
        raise ConfigError(f"{name} is missing or still a placeholder.")
    parts = urlsplit(url)
    if parts.scheme not in ("postgres", "postgresql") or len(parts.path) <= 1:
        raise ConfigError(f"{name} must be a postgres:// URL that names a database.")
    return url


def database_name(url: str) -> str:
    return unquote(urlsplit(url).path.lstrip("/"))


def readonly_test_database_url(env: Mapping[str, str] | None = None) -> str | None:
    """The read-only role on the TEST database, or None when it cannot be determined.

    ANALYTICS_TEST_DATABASE_URL wins. Otherwise it is derived from ANALYTICS_DATABASE_URL
    (same read-only role and password; dev-database-setup.sql gives eventos_test the same
    roles) with the database name taken from TEST_DATABASE_URL. Either way the database name
    must end in "_test", so the tests can never read the development database.
    """
    values = environment(env)
    explicit = values.get("ANALYTICS_TEST_DATABASE_URL")
    if explicit and "<" not in explicit:
        url = explicit
    else:
        base, test = values.get("ANALYTICS_DATABASE_URL"), values.get("TEST_DATABASE_URL")
        if not base or not test or "<" in base or "<" in test:
            return None
        base_parts = urlsplit(base)
        url = base_parts._replace(path="/" + database_name(test)).geturl()
    return url if database_name(url).endswith("_test") else None


@dataclass(frozen=True)
class Settings:
    service_token: str = field(repr=False)
    database_url: str = field(repr=False)

    def __repr__(self) -> str:  # never show secrets, even in tracebacks
        return "Settings(service_token=***, database_url=***)"


def load_settings(env: Mapping[str, str] | None = None) -> Settings:
    values = environment(env)
    return Settings(
        service_token=validate_token(values.get("ANALYTICS_SERVICE_TOKEN")),
        database_url=validate_database_url(
            values.get("ANALYTICS_DATABASE_URL"), "ANALYTICS_DATABASE_URL"
        ),
    )
