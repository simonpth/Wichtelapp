# Wichtel-Auslosung

Selbst gehostete Wichtel-Auslosung mit Ausschlüssen (z. B. Paare oder Ehepartner). Läuft auf einem Linux-Server (VM) in Docker.

Ablauf:

1. Die Organisation legt in der Admin-Konsole ein gemeinsames **Zugangspasswort** fest und gibt es allen zusammen mit der Adresse. Ohne das kann sich niemand anlegen.
2. Jede Person legt sich selbst an: Name, bis zu 3 Wünsche und ein **eigenes Passwort**.
3. Mit Name und eigenem Passwort meldet sie sich später direkt auf der Startseite an und kann Wünsche und Ausschlüsse ändern.
4. Die Organisation lost in der Admin-Konsole aus. Danach sieht jede Person, wen sie beschenkt, samt deren Wünschen. Die eigenen Wünsche bleiben änderbar.
5. Passwort vergessen? Die Organisation setzt es in der Admin-Konsole zurück und gibt das neue weiter.

## Struktur

| Datei | Zweck |
|---|---|
| `server.js` | Node.js-Server: API, Login, Auslosung, SQLite-Datenbank, Auslieferung der Seiten. Keine Abhängigkeiten. |
| `public/index.html`, `app.js` | Teilnehmer-Seite: Zugang und Anlegen, Anmelden, eigene Seite |
| `public/admin.html`, `admin.js` | Admin-Konsole (`/admin`, nur über SSH-Tunnel) |
| `Caddyfile` | Öffentlicher Zugang: HTTPS und Weiterleitung an den Teilnehmer-Port |
| `Dockerfile`, `docker-compose.yml` | Container für den Server und Caddy |
| `test/app.test.mjs` | Tests für den Server |
| `ANLEITUNG.md` | Schritt für Schritt auf die VM |
| `NUTZUNG.md` | Bedienung für Organisation und Teilnehmer |

## Funktionen

- Gemeinsames Zugangspasswort für alle, in der Admin-Konsole festgelegt und änderbar. Danach legt sich jede Person selbst an
- Eigenes Passwort pro Person, Anmeldung mit Name und Passwort (bleibt 60 Tage angemeldet, auch über Neustarts)
- Pro Person bis zu 3 Wünsche und „Darf nicht beschenken“ (einseitig gemeint)
- Nach der Auslosung: eigene Ziehung mit deren Wünschen sehen, eigene Wünsche weiter ändern
- Nach der Auslosung sind Anlegen und Ausschlüsse für Teilnehmer gesperrt. Nur die Admin-Konsole kann Ausschlüsse dann noch ändern.
- Admin-Konsole: Passwort einer Person zurücksetzen (meldet sie überall ab) oder jemanden selbst anlegen
- Auslosung mit garantierter Gültigkeit (niemand zieht sich selbst, keine ausgeschlossene Person, jede Person beschenkt und wird genau einmal beschenkt)
- Ist keine Auslosung möglich, nennt die Meldung die betroffenen Personen
- Admin-Konsole mit Passwort-Login. Ziehungen werden erst auf Klick angezeigt
- Warnung, bevor eine Änderung die vorhandene Auslosung löscht
- Gleichzeitige Änderungen werden erkannt, statt sich gegenseitig zu überschreiben
- Hinweis auf den maximalen Betrag von ±15 €

## Zugriff

| Wer | Wie | Erreichbar über |
|---|---|---|
| Teilnehmer | `https://<domain>/wichtel/`: zum Anlegen mit Zugangspasswort, danach mit Name und eigenem Passwort | Internet, HTTPS über Caddy |
| Admin | `http://localhost:8080/admin` auf dem Server | nur per SSH-Tunnel |

Caddy leitet nur `/wichtel/…` an die App weiter (ohne das Präfix), alles andere auf der Domain ergibt 404. Der Unterpfad steht in `Caddyfile` und in `PUBLIC_URL` in `docker-compose.yml`. Die App selbst verwendet nur relative Pfade und bekommt das Präfix für die Cookies über `X-Forwarded-Prefix`.

Die App hat zwei getrennte Ports. Port `3001` liefert ausschließlich die Teilnehmer-Seiten, nur dorthin leitet Caddy weiter. Port `3000` mit der Admin-Konsole ist in Docker nur an `127.0.0.1:8080` des Servers gebunden.

## Einrichtung

Die vollständige Schritt-für-Schritt-Anleitung steht in [ANLEITUNG.md](ANLEITUNG.md). Kurzfassung auf einer VM mit Docker, wenn die Domain schon auf den Server zeigt und die Ports 80 und 443 offen sind:

```bash
git clone https://github.com/simonpth/Wichtelapp.git ~/Wichtelapp
cd ~/Wichtelapp
cp .env.example .env      # ADMIN_PASSWORD und DOMAIN eintragen
docker compose up -d --build
```

Update: `git pull && docker compose up -d --build`.

## Lokal ausprobieren

Mit Node.js 22.13 oder neuer, ohne Docker:

```bash
ADMIN_PASSWORD=zum-testen-123 node server.js
```

Admin-Konsole: `http://localhost:3000/admin` (dort zuerst ein Zugangspasswort festlegen), Teilnehmer-Seite: `http://localhost:3001/`.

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

## Teilnehmer einladen

Leg in der Admin-Konsole unter **Zugangspasswort** ein Passwort fest und schick es allen zusammen mit der Adresse `https://<domain>/wichtel/`. Wer kein Handy hat, den kannst du in der Admin-Konsole selbst anlegen. Das Passwort für diese Person wird dann einmal angezeigt.

## Betrieb

Befehle, Sicherung, Wiederherstellung, Updates und Fehlersuche stehen in [ANLEITUNG.md](ANLEITUNG.md#betrieb). Die Datenbank liegt im Docker-Volume `wichtel_data` als `/data/wichtel.db`.

## Anpassen

- Betrag: Hinweistext „±15 €“ in `public/admin.html` und `public/index.html`
- Anzahl Wünsche: `MAX_WISHES` in `server.js`, `public/app.js` und `public/admin.js` (und die Eingabefelder in `public/index.html`)
- Die Admin-Sitzung läuft nach 12 Stunden ab. Ein Neustart des Containers meldet ebenfalls ab.

## Sicherheit

- Die Admin-Konsole ist nicht aus dem Internet erreichbar und zusätzlich durch das Passwort geschützt.
- Ohne Zugangspasswort lässt sich niemand anlegen. Zum Anmelden reichen Name und eigenes Passwort. Das Zugangspasswort kennen alle Teilnehmer und es wird in der Admin-Konsole angezeigt, deshalb liegt es im Klartext in der Datenbank.
- Eigene Passwörter werden nur als scrypt-Hash gespeichert. Auch die Organisation kann sie nicht lesen, nur zurücksetzen.
- Nach einem falschen Passwort ist dieselbe Anmeldung für eine Sekunde gesperrt (Zugang, pro Person, Admin).
- Teilnehmer-Daten liegen unverschlüsselt in der SQLite-Datei auf dem Server. Wer Zugriff auf die VM hat, kann sie lesen.
- Das Admin-Passwort steht nur in `.env`, die Datei steht in `.gitignore`.
- Regelmäßige Updates der VM (`apt upgrade`) gehören dazu, weil die VM öffentlich erreichbar ist.
