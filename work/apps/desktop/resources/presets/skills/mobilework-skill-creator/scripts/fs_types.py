"""Standard-library-only shared filesystem contracts."""
from __future__ import annotations


class SafetyError(ValueError):
    """A fixed safe rule identifier, optionally with a sanitized relative label."""


UNSET = object()
