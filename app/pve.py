"""Proxmox-VE-Anbindung (nur lesend) für den Monitoring-Bereich.

Benötigt einen API-Token mit Rolle PVEAuditor (Datacenter -> Permissions).
Konfiguration über Umgebungsvariablen: PVE_URL, PVE_TOKEN_ID, PVE_TOKEN_SECRET, PVE_VERIFY_TLS.
"""
import asyncio
import os
import time

import httpx

PVE_URL = os.environ.get("PVE_URL", "").strip().rstrip("/")
PVE_TOKEN_ID = os.environ.get("PVE_TOKEN_ID", "").strip()
PVE_TOKEN_SECRET = os.environ.get("PVE_TOKEN_SECRET", "").strip()
PVE_VERIFY_TLS = os.environ.get("PVE_VERIFY_TLS", "false").lower() == "true"
PVE_INTERVAL = max(5, int(os.environ.get("PVE_INTERVAL", "15")))

CONFIGURED = bool(PVE_URL and PVE_TOKEN_ID and PVE_TOKEN_SECRET)

state: dict = {"ok": False, "error": "noch nicht abgefragt", "updated": 0,
               "nodes": [], "guests": [], "storage": []}


def parse(resources: list[dict]) -> dict:
    nodes, guests, storage, seen_shared = [], [], [], set()
    for r in resources:
        t = r.get("type")
        if t == "node":
            nodes.append({
                "name": r.get("node"), "online": r.get("status") == "online",
                "cpu": r.get("cpu") or 0, "maxcpu": r.get("maxcpu") or 0,
                "mem": r.get("mem") or 0, "maxmem": r.get("maxmem") or 0,
                "disk": r.get("disk") or 0, "maxdisk": r.get("maxdisk") or 0,
                "uptime": r.get("uptime") or 0,
            })
        elif t in ("qemu", "lxc") and not r.get("template"):
            guests.append({
                "vmid": r.get("vmid"), "name": r.get("name") or str(r.get("vmid")), "type": t,
                "node": r.get("node"), "running": r.get("status") == "running",
            })
        elif t == "storage" and r.get("maxdisk"):
            if r.get("shared"):
                if r.get("storage") in seen_shared:
                    continue
                seen_shared.add(r.get("storage"))
            storage.append({
                "name": r.get("storage"), "node": r.get("node"), "shared": bool(r.get("shared")),
                "disk": r.get("disk") or 0, "maxdisk": r.get("maxdisk") or 0,
                "ok": r.get("status") in (None, "available"),
            })
    nodes.sort(key=lambda n: n["name"] or "")
    guests.sort(key=lambda g: (g["vmid"] or 0))
    storage.sort(key=lambda s: (s["name"] or "", s["node"] or ""))
    return {"nodes": nodes, "guests": guests, "storage": storage}


async def poll_once():
    headers = {"Authorization": f"PVEAPIToken={PVE_TOKEN_ID}={PVE_TOKEN_SECRET}"}
    try:
        async with httpx.AsyncClient(verify=PVE_VERIFY_TLS, timeout=8, headers=headers) as c:
            r = await c.get(f"{PVE_URL}/api2/json/cluster/resources")
            if r.status_code in (401, 403):
                raise RuntimeError("Zugriff verweigert (Token oder Rolle PVEAuditor prüfen)")
            r.raise_for_status()
            data = parse(r.json().get("data") or [])
        state.update(data, ok=True, error=None, updated=int(time.time()))
    except Exception as e:
        msg = str(e) or type(e).__name__
        state.update(ok=False, error=msg[:160], updated=int(time.time()))


async def loop():
    while True:
        await poll_once()
        await asyncio.sleep(PVE_INTERVAL)
