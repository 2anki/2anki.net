"""Refuse an environment that would point a verify run off this machine.

Usage: python3 -I env_guard.py FILE...

Reads the shell environment and every env file the server will load, the way
dotenv and Node's --env-file read them, and exits 1 on the first unsafe value:
NODE_ENV=production, INSTANCE_ID=singapore, or a database host that is not
localhost, a loopback address or a unix socket. Every occurrence counts, so a
later line cannot hide an earlier one.
"""

import os
import re
import sys
from urllib.parse import parse_qs, unquote, urlsplit

LOCAL_HOSTS = {"", "localhost", "127.0.0.1", "::1"}
WATCHED = {"NODE_ENV", "INSTANCE_ID", "DATABASE_URL", "PGHOST", "PGHOSTADDR"}
ASSIGNMENT = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.*)$")
QUOTES = ("'", '"', "`")


def value_of(raw):
    raw = raw.strip()
    if raw[:1] in QUOTES:
        end = raw.find(raw[0], 1)
        return raw[1:end] if end != -1 else raw[1:]
    return raw.split("#", 1)[0].strip()


def file_values(path):
    with open(path, encoding="utf-8", errors="replace") as handle:
        for line in handle:
            match = ASSIGNMENT.match(line)
            if match and match.group(1) in WATCHED:
                yield match.group(1), value_of(match.group(2)), path


def shell_values():
    for key in sorted(WATCHED):
        if key in os.environ:
            yield key, os.environ[key].strip(), "the shell"


def host_is_local(host):
    host = unquote(host).strip()
    if host.startswith("[") and host.endswith("]"):
        host = host[1:-1]
    return host.startswith("/") or host.lower() in LOCAL_HOSTS


def netloc_hosts(netloc):
    hosts = netloc.rsplit("@", 1)[-1]
    for host in hosts.split(","):
        host = host.strip()
        if host.startswith("["):
            yield host[: host.find("]") + 1]
        else:
            yield host.split(":", 1)[0]


def url_hosts(url):
    parts = urlsplit(url)
    yield from netloc_hosts(parts.netloc)
    query = parse_qs(parts.query, keep_blank_values=True)
    for key in ("host", "hostaddr"):
        for value in query.get(key, []):
            yield from value.split(",")


def problem(key, value):
    if key == "NODE_ENV" and value.lower() == "production":
        return "NODE_ENV=production; this skill drives local dev only"
    if key == "INSTANCE_ID" and value.lower() == "singapore":
        return "INSTANCE_ID=singapore skips the background jobs, so the ready line never prints"
    if key == "DATABASE_URL" and value:
        remote = [host for host in url_hosts(value) if not host_is_local(host)]
        if remote:
            return f"DATABASE_URL names a non-local host ({remote[0]}); launch runs migrations against it"
    if key in ("PGHOST", "PGHOSTADDR"):
        remote = [host for host in value.split(",") if not host_is_local(host)]
        if remote:
            return f"{key}={remote[0]} is not local; postgres falls back to it"
    return None


def main(paths):
    sources = [shell_values()] + [file_values(path) for path in paths if os.path.isfile(path)]
    for source in sources:
        for key, value, origin in source:
            reason = problem(key, value)
            if reason:
                sys.stderr.write(f"[verify-2anki] FAIL: {reason} (from {origin})\n")
                return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
