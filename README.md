# Wichtel-Auslosung

Selbst gehostete Wichtel-Auslosung mit Ausschlüssen (z. B. Paare oder Ehepartner). Läuft auf einem Linux-Server (VM) in Docker. Jede Teilnehmerin und jeder Teilnehmer bekommt einen persönlichen Link, über den sie Wünsche und Ausschlüsse eintragen und die eigene Ziehung sehen.

## Struktur

| Datei | Zweck |
|---|---|
| `server.js` | Node.js-Server: API, Login, Auslosung, SQLite-Datenbank, Auslieferung der Seiten. Keine Abhängigkeiten. |
| `public/me.html`, `me.js` | Persönliche Seite für Teilnehmer (`/me/<token>`) |
| `public/admin.html`, `admin.js` | Admin-Konsole (`/admin`, nur über SSH-Tunnel) |
| `public/index.html` | Hinweisseite auf `/` |
| `Caddyfile` | Öffentlicher Zugang: HTTPS und Weiterleitung an den Teilnehmer-Port |
| `Dockerfile`, `docker-compose.yml` | Container für den Server und Caddy |
| `test/app.test.mjs` | Tests für den Server |
| `ANLEITUNG.md` | Schritt für Schritt auf die VM |

## Funktionen

- Teilnehmerliste, pro Person bis zu 3 Wünsche
- Pro Person „Darf nicht beschenken“ (einseitig gemeint)
- Persönlicher Link pro Teilnehmer: Wünsche und Ausschlüsse eintragen, nach der Auslosung die eigene Ziehung sehen
- Nach der Auslosung sind Ausschlüsse für Teilnehmer gesperrt. Nur die Admin-Konsole kann sie dann noch ändern.
- Auslosung mit garantierter Gültigkeit (niemand zieht sich selbst, keine ausgeschlossene Person, jede Person beschenkt und wird genau einmal beschenkt)
- Ist keine Auslosung möglich, nennt die Meldung die betroffenen Personen
- Admin-Konsole mit Passwort-Login. Ziehungen werden erst auf Klick angezeigt
- Warnung, bevor eine Änderung die vorhandene Auslosung löscht
- Neuer persönlicher Link pro Person, falls ein Link in falsche Hände geraten ist
- Gleichzeitige Änderungen werden erkannt, statt sich gegenseitig zu überschreiben
- Hinweis auf den maximalen Betrag von ±15 €

## Zugriff

| Wer | Wie | Erreichbar über |
|---|---|---|
| Teilnehmer | persönlicher Link `https://<domain>/me/<token>` | Internet, HTTPS über Caddy |
| Admin | `http://localhost:8080/admin` auf dem Server | nur per SSH-Tunnel |

Die App hat zwei getrennte Ports. Port `3001` liefert ausschließlich die Teilnehmer-Seiten, nur dorthin leitet Caddy weiter. Port `3000` mit der Admin-Konsole ist in Docker nur an `127.0.0.1:8080` des Servers gebunden.

## Einrichtung

Die vollständige Schritt-für-Schritt-Anleitung steht in [ANLEITUNG.md](ANLEITUNG.md). Kurzfassung auf einer VM mit Docker, wenn die Domain schon auf den Server zeigt und die Ports 80 und 443 offen sind:

```bash
cp .env.example .env      # ADMIN_PASSWORD und DOMAIN eintragen
docker compose up -d --build
```

## Lokal ausprobieren

Mit Node.js 22.13 oder neuer, ohne Docker:

```bash
ADMIN_PASSWORD=zum-testen-123 node server.js
```

Admin-Konsole: `http://localhost:3000/admin`. Teilnehmer-Links laufen lokal auf demselben Port.

Tests:

```bash
node --test test/app.test.mjs
```

## Admin-Konsole öffnen

Die Konsole läuft nur auf dem Server. Von deinem Laptop aus per SSH-Tunnel:

```bash
ssh -L 8080:127.0.0.1:8080 <benutzer>@<server-ip>
```

Dann im Browser auf dem Laptop `http://localhost:8080/admin` öffnen, solange der Tunnel läuft.

## Links verteilen

In der Admin-Konsole bei jedem Teilnehmer auf **Link kopieren** klicken und den Link verschicken. Den Link nur an die jeweilige Person geben, denn wer ihn kennt, kann die Wünsche ändern und die eigene Ziehung sehen.

## Betrieb

Befehle, Sicherung, Wiederherstellung, Updates und Fehlersuche stehen in [ANLEITUNG.md](ANLEITUNG.md#betrieb). Die Datenbank liegt im Docker-Volume `wichtel_data` als `/data/wichtel.db`.

## Anpassen

- Betrag: Hinweistext „±15 €“ in `public/admin.html` und `public/me.html`
- Anzahl Wünsche: `MAX_WISHES` in `server.js`, `public/me.js` und `public/admin.js`
- Die Admin-Sitzung läuft nach 12 Stunden ab. Ein Neustart des Containers meldet ebenfalls ab.

## Sicherheit

- Die Admin-Konsole ist nicht aus dem Internet erreichbar und zusätzlich durch das Passwort geschützt.
- Die Teilnehmer-Links sind geheime Links. Wer sie kennt, handelt als diese Person. Der Token hat 256 Bit und ist nicht erratbar.
- Nach einem falschen Passwort sind Anmeldungen für eine Sekunde gesperrt.
- Teilnehmer-Daten liegen unverschlüsselt in der SQLite-Datei auf dem Server. Wer Zugriff auf die VM hat, kann sie lesen.
- Das Passwort steht nur in `.env`, die Datei steht in `.gitignore`.
- Regelmäßige Updates der VM (`apt upgrade`) gehören dazu, weil die VM öffentlich erreichbar ist.
