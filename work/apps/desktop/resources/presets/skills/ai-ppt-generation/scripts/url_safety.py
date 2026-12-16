"""URL fetch safety helpers (F-38): scheme allowlist, SSRF IP blocks, body cap."""
from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse

MAX_FETCH_BYTES = 2 * 1024 * 1024  # 2 MiB
_ALLOWED_SCHEMES = frozenset({"http", "https"})


def _is_blocked_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    ):
        return True
    # RFC6598 Carrier-grade NAT — not is_private on some Python builds
    if isinstance(ip, ipaddress.IPv4Address) and ip in ipaddress.ip_network("100.64.0.0/10"):
        return True
    return False


def validate_fetch_url(url: str) -> str | None:
    """Return error message if URL must not be fetched; else None."""
    try:
        parsed = urlparse(url)
    except Exception:
        return "invalid URL"
    if parsed.scheme.lower() not in _ALLOWED_SCHEMES:
        return f"scheme not allowed: {parsed.scheme!r}"
    host = parsed.hostname
    if not host:
        return "missing host"
    # Block literal IPs that are private/loopback
    try:
        ip = ipaddress.ip_address(host)
        if _is_blocked_ip(ip):
            return f"blocked address: {host}"
    except ValueError:
        # Hostname — resolve and check all A/AAAA.
        # Limit (R4 / F-38): this is a check-time DNS snapshot. httpx may resolve
        # again at connect time (DNS rebinding TOCTOU). Acceptable for this
        # internal skill tool; pinning via custom transport is out of scope.
        try:
            infos = socket.getaddrinfo(host, None)
        except socket.gaierror:
            return f"DNS failed: {host}"
        for info in infos:
            addr = info[4][0]
            try:
                ip = ipaddress.ip_address(addr)
            except ValueError:
                continue
            if _is_blocked_ip(ip):
                return f"blocked resolved address: {addr} ({host})"
    return None


def read_response_capped(resp, *, max_bytes: int = MAX_FETCH_BYTES) -> bytes:
    """Read httpx response body with a hard byte cap (prefer stream)."""
    chunks: list[bytes] = []
    total = 0
    # httpx Response supports iter_bytes when streamed; else content
    try:
        iterator = resp.iter_bytes()
    except Exception:
        data = resp.content or b""
        if len(data) > max_bytes:
            raise ValueError(f"response exceeds {max_bytes} bytes")
        return data
    for chunk in iterator:
        if not chunk:
            continue
        total += len(chunk)
        if total > max_bytes:
            raise ValueError(f"response exceeds {max_bytes} bytes")
        chunks.append(chunk)
    return b"".join(chunks)
