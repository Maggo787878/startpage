# Startpage

Persönliche Startseite im iOS-„Glass“-Look (hell / dunkel / automatisch), mehrbenutzerfähig.

| Bereich | Sichtbar für | Bearbeitbar von |
|---|---|---|
| **Administration** – Admin-Oberflächen (Proxmox, Firewall, …) | nur Administratoren | Administratoren |
| **Selbst gehostet** – eigene Dienste | alle Benutzer | Administratoren |
| **Favoriten** – eigene Links in frei benennbaren Kategorien | jeder nur seine eigenen | jeder Benutzer selbst |

Für Administration und Selbst gehostet wird der Online-Status jedes Dienstes geprüft (grüner/roter Punkt, alle `STATUS_INTERVAL` s).

## Start

```bash
cp .env.example .env      # Admin-Passwort setzen!
docker compose up -d --build
```

Dann `http://<host>:8090` öffnen und mit `ADMIN_USER` / `ADMIN_PASSWORD` anmelden.
Der Admin wird nur beim allerersten Start angelegt – danach Passwort über *Konto → Einstellungen* ändern.

## Bedienung

* **Stift-Symbol** oben rechts = Bearbeitungsmodus: Kacheln, Links und Kategorien per Drag & Drop sortieren,
  Links zwischen Kategorien verschieben, anklicken zum Bearbeiten.
* **Icons:** leer lassen = Favicon wird automatisch geladen (auch von internen Seiten, über den Server).
  Alternativ ein Name von [dashboardicons.com](https://dashboardicons.com) (z. B. `proxmox`, `nextcloud`), eine Bild-URL oder ein Emoji.
* **Suche:** `/` fokussiert. Filtert alle Bereiche; `Enter` öffnet den ersten Treffer, ohne Treffer (oder mit `Shift+Enter`)
  wird im Web gesucht. Domains wie `orf.at` werden direkt geöffnet.
* **Konto-Menü:** Einstellungen (Name, Theme, Suchmaschine, Hintergrundbild, Passwort), Benutzerverwaltung (Admins),
  Import/Export (JSON-Sicherung oder Browser-Lesezeichen als HTML – Ordner werden zu Kategorien).

## Daten & Update

Alles liegt in `./data` (SQLite-Datenbank `startpage.db` + Favicon-Cache). Sichern = diesen Ordner kopieren.

```bash
docker compose up -d --build   # nach Änderungen am Code
```

## Hinter einem Reverse Proxy (HTTPS)

Einfach auf `http://<host>:8090` weiterleiten und in der `.env` `COOKIE_SECURE=true` setzen.

## Passwort vergessen / ausgesperrt

```bash
sudo docker exec -it startpage python reset_password.py admin
```

Fragt das neue Passwort zweimal ab und meldet alle offenen Sitzungen dieses Benutzers ab.
