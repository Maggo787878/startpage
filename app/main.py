import asyncio
import hashlib
import json
import os
import re
import secrets
import time
from html.parser import HTMLParser
from typing import Optional
from urllib.parse import urljoin, urlparse

import httpx
import uvicorn
from fastapi import Depends, FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import db
import pve

PORT = int(os.environ.get("PORT", "8090"))
STATUS_INTERVAL = int(os.environ.get("STATUS_INTERVAL", "60"))
SESSION_DAYS = int(os.environ.get("SESSION_DAYS", "30"))
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "false").lower() == "true"
DATA_DIR = os.path.dirname(db.DB_PATH) or "."
ICON_DIR = os.path.join(DATA_DIR, "icons")
STATIC = os.path.join(os.path.dirname(__file__), "static")
GLOBAL_SECTIONS = ("admin", "selfhosted")
SECTIONS = GLOBAL_SECTIONS + ("fav",)
UA = "Mozilla/5.0 (X11; Linux x86_64) Startpage/1.0"

app = FastAPI(title="Startpage", docs_url=None, redoc_url=None)
status_cache: dict[int, dict] = {}


# ---------------------------------------------------------------- auth

def current_user(request: Request):
    token = request.cookies.get("sp_session")
    if not token:
        raise HTTPException(401, "Nicht angemeldet")
    row = db.one("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id "
                 "WHERE s.token=? AND s.expires>?", (token, int(time.time())))
    if not row:
        raise HTTPException(401, "Sitzung abgelaufen")
    return row


def admin_user(user=Depends(current_user)):
    if not user["is_admin"]:
        raise HTTPException(403, "Nur für Administratoren")
    return user


def public_user(u):
    out = {k: u[k] for k in ("id", "username", "display_name", "is_admin", "theme",
                             "search_engine", "wallpaper", "created_at")}
    try:
        out["appearance"] = json.loads(u.get("appearance") or "{}")
    except ValueError:
        out["appearance"] = {}
    return out


HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


def clean_appearance(a: dict) -> dict:
    """Nur bekannte Felder mit gültigen Werten übernehmen."""
    out = {}
    if isinstance(a.get("preset"), str):
        out["preset"] = a["preset"][:30]
    cols = a.get("colors")
    if isinstance(cols, list) and len(cols) == 4 and all(isinstance(c, str) and HEX.match(c) for c in cols):
        out["colors"] = [c.lower() for c in cols]
    if isinstance(a.get("accent"), str) and HEX.match(a["accent"]):
        out["accent"] = a["accent"].lower()
    if isinstance(a.get("intensity"), (int, float)):
        out["intensity"] = max(0, min(100, int(a["intensity"])))
    if isinstance(a.get("animate"), bool):
        out["animate"] = a["animate"]
    sec = a.get("sections")
    if isinstance(sec, dict):
        out["sections"] = {k: v for k, v in sec.items()
                           if k in SECTIONS and v in ("open", "collapsed", "remember")}
    return out


class LoginIn(BaseModel):
    username: str
    password: str


@app.post("/api/login")
def login(data: LoginIn, response: Response):
    u = db.one("SELECT * FROM users WHERE username=?", (data.username.strip(),))
    if not u or not db.check_pw(data.password, u["password_hash"]):
        time.sleep(0.6)
        raise HTTPException(401, "Benutzername oder Passwort falsch")
    token = secrets.token_urlsafe(32)
    db.x("INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)",
         (token, u["id"], int(time.time()) + SESSION_DAYS * 86400))
    db.x("DELETE FROM sessions WHERE expires<?", (int(time.time()),))
    response.set_cookie("sp_session", token, max_age=SESSION_DAYS * 86400, httponly=True,
                        samesite="lax", secure=COOKIE_SECURE)
    return public_user(u)


@app.post("/api/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get("sp_session")
    if token:
        db.x("DELETE FROM sessions WHERE token=?", (token,))
    response.delete_cookie("sp_session")
    return {"ok": True}


@app.get("/api/me")
def me(user=Depends(current_user)):
    return public_user(user)


class MeIn(BaseModel):
    display_name: Optional[str] = None
    theme: Optional[str] = None
    search_engine: Optional[str] = None
    wallpaper: Optional[str] = None
    appearance: Optional[dict] = None
    current_password: Optional[str] = None
    new_password: Optional[str] = None


@app.put("/api/me")
def update_me(data: MeIn, user=Depends(current_user)):
    # Passwort zuerst prüfen, damit bei einem Fehler nichts halb gespeichert wird
    if data.new_password:
        if not db.check_pw(data.current_password or "", user["password_hash"]):
            raise HTTPException(400, "Aktuelles Passwort ist falsch")
        if len(data.new_password) < 6:
            raise HTTPException(400, "Passwort muss mindestens 6 Zeichen haben")
    if data.theme is not None:
        if data.theme not in ("auto", "light", "dark"):
            raise HTTPException(400, "Ungültiges Theme")
        db.x("UPDATE users SET theme=? WHERE id=?", (data.theme, user["id"]))
    if data.display_name is not None:
        db.x("UPDATE users SET display_name=? WHERE id=?", (data.display_name.strip()[:60], user["id"]))
    if data.search_engine is not None:
        if "%s" not in data.search_engine:
            raise HTTPException(400, "Such-URL muss %s enthalten")
        db.x("UPDATE users SET search_engine=? WHERE id=?", (data.search_engine.strip(), user["id"]))
    if data.wallpaper is not None:
        db.x("UPDATE users SET wallpaper=? WHERE id=?", (data.wallpaper.strip(), user["id"]))
    if data.appearance is not None:
        db.x("UPDATE users SET appearance=? WHERE id=?", (json.dumps(clean_appearance(data.appearance)), user["id"]))
    if data.new_password:
        db.x("UPDATE users SET password_hash=? WHERE id=?", (db.hash_pw(data.new_password), user["id"]))
    return public_user(db.one("SELECT * FROM users WHERE id=?", (user["id"],)))


# ---------------------------------------------------------------- users (admin)

class UserIn(BaseModel):
    username: Optional[str] = None
    display_name: Optional[str] = None
    password: Optional[str] = None
    is_admin: Optional[bool] = None


@app.get("/api/users")
def list_users(_=Depends(admin_user)):
    return [public_user(u) for u in db.q("SELECT * FROM users ORDER BY username")]


@app.post("/api/users")
def create_user(data: UserIn, _=Depends(admin_user)):
    name = (data.username or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9._@-]{2,40}", name):
        raise HTTPException(400, "Benutzername: 2–40 Zeichen, a-z 0-9 . _ - @")
    if not data.password or len(data.password) < 6:
        raise HTTPException(400, "Passwort muss mindestens 6 Zeichen haben")
    if db.one("SELECT id FROM users WHERE username=?", (name,)):
        raise HTTPException(400, "Benutzer existiert bereits")
    uid = db.x("INSERT INTO users(username,display_name,password_hash,is_admin) VALUES(?,?,?,?)",
               (name, (data.display_name or name).strip(), db.hash_pw(data.password), int(bool(data.is_admin))))
    return public_user(db.one("SELECT * FROM users WHERE id=?", (uid,)))


@app.put("/api/users/{uid}")
def update_user(uid: int, data: UserIn, user=Depends(admin_user)):
    target = db.one("SELECT * FROM users WHERE id=?", (uid,))
    if not target:
        raise HTTPException(404, "Benutzer nicht gefunden")
    if data.display_name is not None:
        db.x("UPDATE users SET display_name=? WHERE id=?", (data.display_name.strip(), uid))
    if data.is_admin is not None:
        if not data.is_admin and target["is_admin"]:
            if db.one("SELECT COUNT(*) n FROM users WHERE is_admin=1")["n"] <= 1:
                raise HTTPException(400, "Mindestens ein Administrator muss bleiben")
        db.x("UPDATE users SET is_admin=? WHERE id=?", (int(data.is_admin), uid))
    if data.password:
        if len(data.password) < 6:
            raise HTTPException(400, "Passwort muss mindestens 6 Zeichen haben")
        db.x("UPDATE users SET password_hash=? WHERE id=?", (db.hash_pw(data.password), uid))
        if uid != user["id"]:
            db.x("DELETE FROM sessions WHERE user_id=?", (uid,))
    return public_user(db.one("SELECT * FROM users WHERE id=?", (uid,)))


@app.delete("/api/users/{uid}")
def delete_user(uid: int, user=Depends(admin_user)):
    if uid == user["id"]:
        raise HTTPException(400, "Du kannst dich nicht selbst löschen")
    db.x("DELETE FROM users WHERE id=?", (uid,))
    return {"ok": True}


# ---------------------------------------------------------------- dashboard

@app.get("/api/dashboard")
def dashboard(user=Depends(current_user)):
    def links(section, owner=None):
        if owner is None:
            return db.q("SELECT * FROM links WHERE section=? AND owner_id IS NULL ORDER BY position, id", (section,))
        return db.q("SELECT * FROM links WHERE section=? AND owner_id=? ORDER BY position, id", (section, owner))

    cats = db.q("SELECT * FROM categories WHERE owner_id=? ORDER BY position, id", (user["id"],))
    fav = links("fav", user["id"])
    for c in cats:
        c["links"] = [l for l in fav if l["category_id"] == c["id"]]
    return {
        "user": public_user(user),
        "admin": links("admin") if user["is_admin"] else None,
        "selfhosted": links("selfhosted"),
        "categories": cats,
        "frequent": frequent_links(user),
        "status": status_cache,
    }


FREQUENT_LIMIT = 8


def frequent_links(user):
    """Die meistgenutzten Links des Benutzers (nur Links, die er auch sehen darf)."""
    return db.q(
        "SELECT l.*, c.clicks FROM link_clicks c JOIN links l ON l.id=c.link_id "
        "WHERE c.user_id=? AND (l.owner_id=? OR (l.owner_id IS NULL AND (l.section='selfhosted' OR ?=1))) "
        "ORDER BY c.clicks DESC, c.last_at DESC LIMIT ?",
        (user["id"], user["id"], 1 if user["is_admin"] else 0, FREQUENT_LIMIT))


@app.get("/api/frequent")
def frequent(user=Depends(current_user)):
    return frequent_links(user)


@app.post("/api/links/{lid}/click")
def click_link(lid: int, user=Depends(current_user)):
    l = db.one("SELECT section, owner_id FROM links WHERE id=?", (lid,))
    visible = l and (l["owner_id"] == user["id"] or
                     (l["owner_id"] is None and (l["section"] == "selfhosted" or user["is_admin"])))
    if not visible:
        raise HTTPException(404, "Link nicht gefunden")
    db.x("INSERT INTO link_clicks(user_id, link_id, clicks, last_at) VALUES(?,?,1,CURRENT_TIMESTAMP) "
         "ON CONFLICT(user_id, link_id) DO UPDATE SET clicks=clicks+1, last_at=CURRENT_TIMESTAMP",
         (user["id"], lid))
    return {"ok": True}


@app.delete("/api/frequent")
def reset_frequent(user=Depends(current_user)):
    db.x("DELETE FROM link_clicks WHERE user_id=?", (user["id"],))
    return {"ok": True}


@app.get("/api/status")
def status(_=Depends(current_user)):
    return status_cache


@app.get("/api/monitor")
def monitor(user=Depends(current_user)):
    """Zusammenfassung für den Monitoring-Bereich: Dienste (Selbst gehostet) + Proxmox (nur Admins)."""
    links = db.q("SELECT id, title FROM links WHERE section='selfhosted' AND owner_id IS NULL AND check_status=1 ORDER BY position, id")
    checked = [l for l in links if l["id"] in status_cache]
    offline = [l["title"] for l in checked if not status_cache[l["id"]]["online"]]
    out = {
        "services": {"total": len(links), "checked": len(checked),
                     "online": len(checked) - len(offline), "offline": offline},
        "pve": None,
    }
    if user["is_admin"] and pve.CONFIGURED:
        out["pve"] = dict(pve.state)
    return out


# ---------------------------------------------------------------- links

class LinkIn(BaseModel):
    section: Optional[str] = None
    category_id: Optional[int] = None
    title: Optional[str] = None
    url: Optional[str] = None
    icon: Optional[str] = None
    description: Optional[str] = None
    check_status: Optional[bool] = None
    new_tab: Optional[bool] = None


def norm_url(u: str) -> str:
    u = (u or "").strip()
    if u and not re.match(r"^[a-z][a-z0-9+.-]*:", u, re.I):
        u = "https://" + u
    return u


def own_category(cid, user):
    c = db.one("SELECT * FROM categories WHERE id=? AND owner_id=?", (cid, user["id"]))
    if not c:
        raise HTTPException(404, "Kategorie nicht gefunden")
    return c


def get_link_checked(lid, user):
    l = db.one("SELECT * FROM links WHERE id=?", (lid,))
    if not l:
        raise HTTPException(404, "Link nicht gefunden")
    if l["section"] in GLOBAL_SECTIONS:
        if not user["is_admin"]:
            raise HTTPException(403, "Nur für Administratoren")
    elif l["owner_id"] != user["id"]:
        raise HTTPException(404, "Link nicht gefunden")
    return l


@app.post("/api/links")
async def create_link(data: LinkIn, user=Depends(current_user)):
    if data.section not in SECTIONS:
        raise HTTPException(400, "Ungültiger Bereich")
    if not data.title or not data.url:
        raise HTTPException(400, "Titel und URL sind erforderlich")
    url = norm_url(data.url)
    if data.section in GLOBAL_SECTIONS:
        if not user["is_admin"]:
            raise HTTPException(403, "Nur für Administratoren")
        owner, cat = None, None
        pos = db.one("SELECT COALESCE(MAX(position),0)+1 p FROM links WHERE section=?", (data.section,))["p"]
    else:
        own_category(data.category_id, user)
        owner, cat = user["id"], data.category_id
        pos = db.one("SELECT COALESCE(MAX(position),0)+1 p FROM links WHERE category_id=?", (cat,))["p"]
    lid = db.x("INSERT INTO links(section,owner_id,category_id,title,url,icon,description,check_status,new_tab,position)"
               " VALUES(?,?,?,?,?,?,?,?,?,?)",
               (data.section, owner, cat, data.title.strip(), url, (data.icon or "").strip(),
                (data.description or "").strip(), int(data.check_status if data.check_status is not None else True),
                int(data.new_tab if data.new_tab is not None else True), pos))
    link = db.one("SELECT * FROM links WHERE id=?", (lid,))
    if link["section"] in GLOBAL_SECTIONS and link["check_status"]:
        asyncio.create_task(check_links([link]))
    return link


@app.put("/api/links/{lid}")
async def update_link(lid: int, data: LinkIn, user=Depends(current_user)):
    l = get_link_checked(lid, user)
    fields = {}
    if data.title is not None:
        fields["title"] = data.title.strip()
    if data.url is not None:
        fields["url"] = norm_url(data.url)
    if data.icon is not None:
        fields["icon"] = data.icon.strip()
    if data.description is not None:
        fields["description"] = data.description.strip()
    if data.check_status is not None:
        fields["check_status"] = int(data.check_status)
    if data.new_tab is not None:
        fields["new_tab"] = int(data.new_tab)
    if data.category_id is not None and l["section"] == "fav" and data.category_id != l["category_id"]:
        own_category(data.category_id, user)
        fields["category_id"] = data.category_id
        fields["position"] = db.one("SELECT COALESCE(MAX(position),0)+1 p FROM links WHERE category_id=?",
                                    (data.category_id,))["p"]
    if fields:
        db.x(f"UPDATE links SET {', '.join(k + '=?' for k in fields)} WHERE id=?", (*fields.values(), lid))
    link = db.one("SELECT * FROM links WHERE id=?", (lid,))
    if link["section"] in GLOBAL_SECTIONS:
        if link["check_status"]:
            asyncio.create_task(check_links([link]))
        else:
            status_cache.pop(lid, None)
    return link


@app.delete("/api/links/{lid}")
def delete_link(lid: int, user=Depends(current_user)):
    get_link_checked(lid, user)
    db.x("DELETE FROM links WHERE id=?", (lid,))
    status_cache.pop(lid, None)
    return {"ok": True}


class ReorderIn(BaseModel):
    ids: list[int]
    category_id: Optional[int] = None   # fav: target category (links may move here)
    section: Optional[str] = None       # admin/selfhosted


@app.post("/api/reorder/links")
def reorder_links(data: ReorderIn, user=Depends(current_user)):
    if data.section in GLOBAL_SECTIONS:
        if not user["is_admin"]:
            raise HTTPException(403, "Nur für Administratoren")

        def run(c):
            for i, lid in enumerate(data.ids):
                c.execute("UPDATE links SET position=? WHERE id=? AND section=?", (i, lid, data.section))
    else:
        own_category(data.category_id, user)

        def run(c):
            for i, lid in enumerate(data.ids):
                c.execute("UPDATE links SET position=?, category_id=? WHERE id=? AND owner_id=? AND section='fav'",
                          (i, data.category_id, lid, user["id"]))
    db.tx(run)
    return {"ok": True}


# ---------------------------------------------------------------- categories

class CategoryIn(BaseModel):
    name: Optional[str] = None
    icon: Optional[str] = None


@app.post("/api/categories")
def create_category(data: CategoryIn, user=Depends(current_user)):
    if not data.name or not data.name.strip():
        raise HTTPException(400, "Name erforderlich")
    pos = db.one("SELECT COALESCE(MAX(position),0)+1 p FROM categories WHERE owner_id=?", (user["id"],))["p"]
    cid = db.x("INSERT INTO categories(owner_id,name,icon,position) VALUES(?,?,?,?)",
               (user["id"], data.name.strip(), (data.icon or "").strip(), pos))
    c = db.one("SELECT * FROM categories WHERE id=?", (cid,))
    c["links"] = []
    return c


@app.put("/api/categories/{cid}")
def update_category(cid: int, data: CategoryIn, user=Depends(current_user)):
    own_category(cid, user)
    if data.name is not None and data.name.strip():
        db.x("UPDATE categories SET name=? WHERE id=?", (data.name.strip(), cid))
    if data.icon is not None:
        db.x("UPDATE categories SET icon=? WHERE id=?", (data.icon.strip(), cid))
    return db.one("SELECT * FROM categories WHERE id=?", (cid,))


@app.delete("/api/categories/{cid}")
def delete_category(cid: int, user=Depends(current_user)):
    own_category(cid, user)
    db.x("DELETE FROM categories WHERE id=?", (cid,))
    return {"ok": True}


@app.post("/api/reorder/categories")
def reorder_categories(data: ReorderIn, user=Depends(current_user)):
    def run(c):
        for i, cid in enumerate(data.ids):
            c.execute("UPDATE categories SET position=? WHERE id=? AND owner_id=?", (i, cid, user["id"]))
    db.tx(run)
    return {"ok": True}


# ---------------------------------------------------------------- import / export

LINK_FIELDS = ("title", "url", "icon", "description", "check_status", "new_tab")


@app.get("/api/export")
def export(user=Depends(current_user)):
    d = dashboard(user)
    pick = lambda l: {k: l[k] for k in LINK_FIELDS}
    out = {"version": 1, "favorites": [{"name": c["name"], "icon": c["icon"],
                                        "links": [pick(l) for l in c["links"]]} for c in d["categories"]]}
    if user["is_admin"]:
        out["admin"] = [pick(l) for l in d["admin"]]
        out["selfhosted"] = [pick(l) for l in d["selfhosted"]]
    return JSONResponse(out, headers={"Content-Disposition": "attachment; filename=startpage-export.json"})


def import_favorites(user, groups: list[dict]) -> int:
    """groups: [{name, icon?, links:[{title,url,...}]}] – merged into existing categories by name."""
    count = 0

    def run(c):
        nonlocal count
        for g in groups:
            name = (g.get("name") or "Importiert").strip()[:80]
            row = c.execute("SELECT id FROM categories WHERE owner_id=? AND name=?", (user["id"], name)).fetchone()
            if row:
                cid = row[0]
            else:
                pos = c.execute("SELECT COALESCE(MAX(position),0)+1 FROM categories WHERE owner_id=?",
                                (user["id"],)).fetchone()[0]
                cid = c.execute("INSERT INTO categories(owner_id,name,icon,position) VALUES(?,?,?,?)",
                                (user["id"], name, g.get("icon", ""), pos)).lastrowid
            existing = {r[0] for r in c.execute("SELECT url FROM links WHERE category_id=?", (cid,))}
            pos = c.execute("SELECT COALESCE(MAX(position),0)+1 FROM links WHERE category_id=?", (cid,)).fetchone()[0]
            for l in g.get("links", []):
                url = norm_url(l.get("url", ""))
                if not url or url in existing or not url.lower().startswith(("http://", "https://")):
                    continue
                c.execute("INSERT INTO links(section,owner_id,category_id,title,url,icon,description,check_status,new_tab,position)"
                          " VALUES('fav',?,?,?,?,?,?,0,?,?)",
                          (user["id"], cid, (l.get("title") or url)[:200], url, l.get("icon", ""),
                           l.get("description", ""), int(l.get("new_tab", 1)), pos))
                existing.add(url)
                pos += 1
                count += 1
    db.tx(run)
    return count


def import_global(section, items) -> int:
    existing = {r["url"] for r in db.q("SELECT url FROM links WHERE section=?", (section,))}
    n = 0
    for l in items:
        url = norm_url(l.get("url", ""))
        if not url or url in existing:
            continue
        pos = db.one("SELECT COALESCE(MAX(position),0)+1 p FROM links WHERE section=?", (section,))["p"]
        db.x("INSERT INTO links(section,title,url,icon,description,check_status,new_tab,position) VALUES(?,?,?,?,?,?,?,?)",
             (section, l.get("title") or url, url, l.get("icon", ""), l.get("description", ""),
              int(l.get("check_status", 1)), int(l.get("new_tab", 1)), pos))
        existing.add(url)
        n += 1
    return n


class BookmarkParser(HTMLParser):
    """Parses Netscape bookmark files (Firefox/Chrome/Edge/Safari export)."""

    def __init__(self):
        super().__init__()
        self.stack, self.groups = [], {}
        self._pending_folder = None
        self._in_h3 = self._in_a = False
        self._href, self._text = None, ""

    def handle_starttag(self, tag, attrs):
        if tag == "h3":
            self._in_h3, self._text = True, ""
        elif tag == "dl":
            self.stack.append(self._pending_folder or (self.stack[-1] if self.stack else None))
            self._pending_folder = None
        elif tag == "a":
            self._in_a, self._text = True, ""
            self._href = dict(attrs).get("href")

    def handle_endtag(self, tag):
        if tag == "h3":
            self._in_h3 = False
            self._pending_folder = self._text.strip() or "Ordner"
        elif tag == "dl":
            if self.stack:
                self.stack.pop()
        elif tag == "a" and self._in_a:
            self._in_a = False
            folder = next((f for f in reversed(self.stack) if f), None) or "Importiert"
            if self._href:
                self.groups.setdefault(folder, []).append({"title": self._text.strip(), "url": self._href})

    def handle_data(self, data):
        if self._in_h3 or self._in_a:
            self._text += data


@app.post("/api/import")
async def import_file(file: UploadFile = File(...), user=Depends(current_user)):
    raw = (await file.read()).decode("utf-8", errors="replace")
    result = {"favorites": 0, "admin": 0, "selfhosted": 0}
    if raw.lstrip().startswith("{"):
        try:
            data = json.loads(raw)
        except ValueError:
            raise HTTPException(400, "Ungültige JSON-Datei")
        result["favorites"] = import_favorites(user, data.get("favorites", []))
        if user["is_admin"]:
            for s in GLOBAL_SECTIONS:
                result[s] = import_global(s, data.get(s, []))
    else:
        p = BookmarkParser()
        p.feed(raw)
        if not p.groups:
            raise HTTPException(400, "Keine Lesezeichen gefunden (JSON-Export oder Browser-Lesezeichen-HTML erwartet)")
        result["favorites"] = import_favorites(user, [{"name": k, "links": v} for k, v in p.groups.items()])
    return result


# ---------------------------------------------------------------- favicon proxy

class IconFinder(HTMLParser):
    def __init__(self):
        super().__init__()
        self.icons = []

    def handle_starttag(self, tag, attrs):
        if tag != "link":
            return
        a = dict(attrs)
        rel = (a.get("rel") or "").lower()
        if "icon" in rel and a.get("href"):
            size = 0
            m = re.search(r"(\d+)x\d+", a.get("sizes") or "")
            if m:
                size = int(m.group(1))
            score = size or (16 if "shortcut" in rel else 32)
            if "apple-touch-icon" in rel:
                score = max(score, 180)
            if (a.get("type") or "").endswith("svg") or a["href"].lower().endswith(".svg"):
                score = 512
            if "mask-icon" in rel:
                score = 1
            self.icons.append((score, a["href"]))


async def fetch_icon(url: str):
    p = urlparse(url)
    origin = f"{p.scheme}://{p.netloc}"
    async with httpx.AsyncClient(verify=False, timeout=6, follow_redirects=True,
                                 headers={"User-Agent": UA}) as client:
        candidates = []
        try:
            r = await client.get(url)
            if "html" in r.headers.get("content-type", ""):
                f = IconFinder()
                f.feed(r.text[:300_000])
                candidates = [urljoin(str(r.url), h) for _, h in sorted(f.icons, reverse=True)]
            base = f"{r.url.scheme}://{r.url.netloc}"
        except Exception:
            base = origin
        candidates += [base + "/favicon.ico", base + "/apple-touch-icon.png", origin + "/favicon.ico"]
        seen = set()
        for c in candidates:
            if c in seen or c.startswith("data:"):
                continue
            seen.add(c)
            try:
                r = await client.get(c)
                ct = r.headers.get("content-type", "").split(";")[0].strip()
                if r.status_code == 200 and len(r.content) > 50 and (ct.startswith("image/") or c.endswith(".ico")):
                    if not ct.startswith("image/"):
                        ct = "image/x-icon"
                    return r.content, ct
            except Exception:
                continue
    return None, None


@app.get("/api/icon")
async def icon(url: str, _=Depends(current_user)):
    p = urlparse(url)
    if p.scheme not in ("http", "https") or not p.netloc:
        raise HTTPException(400)
    key = hashlib.sha1(f"{p.scheme}://{p.netloc}".encode()).hexdigest()
    os.makedirs(ICON_DIR, exist_ok=True)
    path, meta = os.path.join(ICON_DIR, key), os.path.join(ICON_DIR, key + ".type")
    headers = {"Cache-Control": "private, max-age=86400"}
    if os.path.exists(meta):
        ct = open(meta).read()
        fresh = time.time() - os.path.getmtime(meta) < (7 * 86400 if ct else 3600)
        if fresh:
            if not ct:
                raise HTTPException(404)
            return FileResponse(path, media_type=ct, headers=headers)
    content, ct = await fetch_icon(url)
    if not content:
        open(meta, "w").write("")
        raise HTTPException(404)
    with open(path, "wb") as f:
        f.write(content)
    with open(meta, "w") as f:
        f.write(ct)
    return Response(content, media_type=ct, headers=headers)


# ---------------------------------------------------------------- status checker

async def check_one(client, link):
    t0 = time.monotonic()
    try:
        r = await client.get(link["url"])
        res = {"online": r.status_code < 500, "code": r.status_code}
    except Exception as e:
        res = {"online": False, "code": None, "error": type(e).__name__}
    res["ms"] = int((time.monotonic() - t0) * 1000)
    res["checked"] = int(time.time())
    status_cache[link["id"]] = res


async def check_links(links):
    async with httpx.AsyncClient(verify=False, timeout=6, follow_redirects=True,
                                 headers={"User-Agent": UA}) as client:
        await asyncio.gather(*(check_one(client, l) for l in links if l["url"].startswith("http")))


async def status_loop():
    while True:
        try:
            links = db.q("SELECT * FROM links WHERE section IN ('admin','selfhosted') AND check_status=1")
            ids = {l["id"] for l in links}
            for k in list(status_cache):
                if k not in ids:
                    status_cache.pop(k, None)
            await check_links(links)
        except Exception as e:
            print("[status]", e, flush=True)
        await asyncio.sleep(STATUS_INTERVAL)


@app.on_event("startup")
async def startup():
    db.conn()
    db.ensure_admin(os.environ.get("ADMIN_USER", "admin"), os.environ.get("ADMIN_PASSWORD", "admin"))
    asyncio.create_task(status_loop())
    if pve.CONFIGURED:
        asyncio.create_task(pve.loop())


# ---------------------------------------------------------------- static

@app.get("/")
def index():
    return FileResponse(os.path.join(STATIC, "index.html"), headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=STATIC), name="static")

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=PORT, proxy_headers=True, forwarded_allow_ips="*")
