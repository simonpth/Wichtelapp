# Wichtel-Auslosung

Selbst gehostete Wichtel-Auslosung mit Ausschlüssen (z. B. Paare oder Ehepartner). Alles läuft auf einem Rechner im eigenen Netz, zum Beispiel einem Raspberry Pi: Server, Datenbank und Admin-Konsole in einem Container.

## Struktur

| Datei | Zweck |
|---|---|
| `server.js` | Node.js-Server: API, Login, Auslosung, Auslieferung der Seiten. Keine Abhängigkeiten. |
| `public/admin.html` | Admin-Konsole (Teilnehmer, Wünsche, Ausschlüsse, Auslosung, Übersicht) |
| `public/index.html` | Lokale Variante ohne Server, Daten nur im Browser (`localStorage`) |
| `Dockerfile`, `docker-compose.yml` | Container-Setup für den Pi |
| `data/` | SQLite-Datenbank (`wichtel.db`), wird beim Start angelegt |

## Funktionen

- Teilnehmerliste, pro Person bis zu 3 Wünsche
- Pro Person „Darf nicht beschenken“ (einseitig gemeint)
- Auslosung mit garantierter Gültigkeit (niemand zieht sich selbst, keine ausgeschlossene Person, jede Person beschenkt und wird genau einmal beschenkt). Die Auslosung läuft auf dem Server.
- Admin-Konsole mit Passwort-Login und Übersicht aller Ziehungen
- Hinweis auf den maximalen Betrag von ±15 €

## Auf dem Raspberry Pi starten

Voraussetzung: Raspberry Pi 4 oder 5 mit **64-Bit Raspberry Pi OS**.

1. Docker installieren:
   ```bash
   curl -fsSL https://get.docker.com | sh
   sudo usermod -aG docker $USER
   # danach einmal ab- und wieder anmelden
   ```

2. Projekt auf den Pi kopieren, z. B. per `git clone` oder `scp`.

3. Passwort festlegen:
   ```bash
   cp .env.example .env
   nano .env   # ADMIN_PASSWORD setzen (mind. 8 Zeichen)
   ```

4. Starten:
   ```bash
   docker compose up -d --build
   ```

5. Admin-Konsole aufrufen. Der Port ist absichtlich nur auf `127.0.0.1` gebunden, also nicht aus dem Heimnetz erreichbar:
   - Direkt auf dem Pi (Browser am Pi oder per Remote-Desktop): `http://localhost:8080/admin`
   - Von deinem Laptop aus per SSH-Tunnel:
     ```bash
     ssh -L 8080:localhost:8080 <benutzer>@<pi-ip>
     ```
     Danach im Browser auf dem Laptop `http://localhost:8080/admin` öffnen, solange der Tunnel läuft.

Die IP des Pi findest du mit `hostname -I`.

### Betrieb

| Aufgabe | Befehl |
|---|---|
| Logs ansehen | `docker compose logs -f` |
| Neu starten | `docker compose restart` |
| Update nach Codeänderung | `docker compose up -d --build` |
| Stoppen | `docker compose down` (Daten bleiben in `data/`) |

Die Datenbank liegt in `data/wichtel.db`. Sicherung ist so einfach wie eine Kopie dieser Datei, während der Container läuft am besten nach `docker compose stop`.

## Von außen erreichbar machen (optional)

Die Admin-Konsole ist nur auf dem Pi selbst erreichbar. Für den Zugriff von anderen Geräten gibt es nur den SSH-Tunnel aus Schritt 5. Einen Port ins Netz oder ins Internet freizugeben ist nicht vorgesehen.

Wer die Bindung in `docker-compose.yml` wieder auf `8080:3000` ändert, macht die Konsole für das ganze Heimnetz erreichbar. Das sollte nur mit einem davor geschalteten HTTPS-Zugang passieren.

## Anpassen

- Betrag: Hinweistexte in `public/index.html`, `public/admin.html` und in `public/admin.js`/`public/app.js` (Text „±15 €“).
- Anzahl Wünsche: `MAX_WISHES` in `server.js` und `public/admin.js`.
- Die Admin-Sitzung läuft nach 12 Stunden ab. Ein Neustart des Containers meldet ebenfalls ab.

## Hinweis zur Sicherheit

- Der Port hört nur auf `127.0.0.1`. Der Login schützt zusätzlich die Admin-Funktionen.
- Die Teilnehmerdaten liegen unverschlüsselt in der SQLite-Datei auf dem Pi. Wer Zugriff auf den Pi hat, kann sie lesen.
- Das Passwort steht nur in `.env`. Diese Datei wird nicht mit ins Repository übernommen (siehe `.gitignore`).
