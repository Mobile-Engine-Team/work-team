"""Select the secure local filesystem implementation without optional imports."""
import os

if os.name == "nt":
    from . import fs_windows as _backend
else:
    from . import fs_posix as _backend


def __getattr__(name):
    return getattr(_backend, name)
