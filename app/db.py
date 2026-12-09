import os
import sqlite3
import threading
import hashlib
import hmac
import secrets

DB_PATH = os.environ.get("DB_PATH", "/data/startpage.db")
_lock = threading.RLock()
_conn = None

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    theme TEXT NOT NULL DEFAULT 'auto',
    search_engine TEXT NOT NULL DEFAULT 'https://duckduckgo.com/?q=%s',
    wallpaper TEXT NOT NULL DEFAULT '',
    appearance TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
);
-- section: 'admin' | 'selfhosted' (global, owner_id NULL) or 'fav' (per user)
CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    section TEXT NOT NULL,
    owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    check_status INTEGER NOT NULL DEFAULT 1,
    new_tab INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 0
);
-- Klickzähler pro Benutzer (für "Häufig genutzt")
CREATE TABLE IF NOT EXISTS link_clicks (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    link_id INTEGER NOT NULL REFERENCES links(id) ON DELETE CASCADE,
    clicks INTEGER NOT NULL DEFAULT 0,
    last_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, link_id)
);
CREATE INDEX IF NOT EXISTS idx_links_section ON links(section, owner_id);
CREATE INDEX IF NOT EXISTS idx_links_cat ON links(category_id);
"""


def conn():
    global _conn
    if _conn is None:
        os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
        _conn = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None)
        _conn.row_factory = sqlite3.Row
        _conn.execute("PRAGMA foreign_keys=ON")
        _conn.execute("PRAGMA journal_mode=WAL")
        _conn.executescript(SCHEMA)
        cols = {r[1] for r in _conn.execute("PRAGMA table_info(users)")}
        if "appearance" not in cols:
            _conn.execute("ALTER TABLE users ADD COLUMN appearance TEXT NOT NULL DEFAULT ''")
    return _conn


def q(sql, args=()):
    with _lock:
        return [dict(r) for r in conn().execute(sql, args).fetchall()]


def one(sql, args=()):
    rows = q(sql, args)
    return rows[0] if rows else None


def x(sql, args=()):
    with _lock:
        cur = conn().execute(sql, args)
        return cur.lastrowid


def tx(fn):
    """Run fn(connection) inside a transaction."""
    with _lock:
        c = conn()
        c.execute("BEGIN")
        try:
            r = fn(c)
            c.execute("COMMIT")
            return r
        except Exception:
            c.execute("ROLLBACK")
            raise


# ---------- passwords (stdlib scrypt) ----------

def hash_pw(pw: str) -> str:
    salt = secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2 ** 14, r=8, p=1)
    return f"scrypt${salt.hex()}${h.hex()}"


def check_pw(pw: str, stored: str) -> bool:
    try:
        _, salt, h = stored.split("$")
        calc = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=2 ** 14, r=8, p=1)
        return hmac.compare_digest(calc.hex(), h)
    except Exception:
        return False


def ensure_admin(username: str, password: str):
    if one("SELECT id FROM users LIMIT 1"):
        return
    x("INSERT INTO users(username, display_name, password_hash, is_admin) VALUES(?,?,?,1)",
      (username, username, hash_pw(password)))
    print(f"[startpage] Admin-Benutzer '{username}' angelegt", flush=True)
