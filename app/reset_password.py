"""Passwort eines Benutzers zurücksetzen (z. B. wenn man sich ausgesperrt hat).

    docker exec -it startpage python reset_password.py admin
"""
import getpass
import sys

import db

name = sys.argv[1] if len(sys.argv) > 1 else "admin"
u = db.one("SELECT id, is_admin FROM users WHERE username=?", (name,))
if not u:
    users = ", ".join(r["username"] for r in db.q("SELECT username FROM users ORDER BY username"))
    sys.exit(f"Benutzer '{name}' nicht gefunden. Vorhanden: {users}")
while True:
    pw = getpass.getpass(f"Neues Passwort für '{name}': ")
    if len(pw) < 6:
        print("Mindestens 6 Zeichen.")
        continue
    if pw != getpass.getpass("Wiederholen: "):
        print("Stimmt nicht überein, nochmal.")
        continue
    break
db.x("UPDATE users SET password_hash=? WHERE id=?", (db.hash_pw(pw), u["id"]))
db.x("DELETE FROM sessions WHERE user_id=?", (u["id"],))
print(f"Passwort für '{name}' gesetzt. Jetzt im Browser damit anmelden.")
