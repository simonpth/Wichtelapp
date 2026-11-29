# Anleitung: Wichtel-App auf deine VM bringen

Diese Anleitung geht davon aus, dass auf der VM **Ubuntu oder Debian** läuft und du dich per SSH anmelden kannst. Rechne mit etwa 20 bis 30 Minuten.

In den Befehlen ersetzt du:

| Platzhalter | Bedeutung | Beispiel |
|---|---|---|
| `BENUTZER` | dein SSH-Benutzer auf der VM | `root` oder `ubuntu` |
| `SERVER-IP` | öffentliche IP der VM | `203.0.113.10` |
| `DOMAIN` | Adresse, unter der die App laufen soll | `wichtel.example.org` |

Jeder Block sagt dazu, **wo** du ihn ausführst: auf deinem **Mac** oder auf der **VM**.

---

## 0. Vorab prüfen

**VM**, nach der Anmeldung mit `ssh BENUTZER@SERVER-IP`:

```bash
cat /etc/os-release            # Ubuntu oder Debian?
sudo -v                        # hast du sudo-Rechte? (als root nicht nötig)
sudo ss -tlnp | grep -E ':(80|443|8080) '
curl -4 https://ifconfig.me    # zeigt die öffentliche IPv4-Adresse
```

Der dritte Befehl sollte **nichts** ausgeben. Erscheint eine Zeile, belegt schon ein anderer Dienst den Port, siehe [Fehlersuche](#fehlersuche).

Bist du als `root` angemeldet und es gibt kein `sudo`, lass `sudo` in allen Befehlen einfach weg.

## 1. Domain einrichten

Die Teilnehmer brauchen eine Adresse mit HTTPS. Dafür muss ein Name auf deine VM zeigen.

**Mit eigener Domain:** Beim Domain-Anbieter in den DNS-Einstellungen einen Eintrag anlegen:

- Typ: `A`
- Name: `wichtel` (ergibt `wichtel.deine-domain.de`)
- Wert: `SERVER-IP`

Lege keinen `AAAA`-Eintrag an, außer die VM ist wirklich per IPv6 erreichbar.

**Ohne eigene Domain:** Bei [duckdns.org](https://www.duckdns.org) kannst du kostenlos eine Subdomain wie `meinwichteln.duckdns.org` anlegen und dort `SERVER-IP` eintragen.

**Mac**, zur Kontrolle (kann ein paar Minuten dauern):

```bash
dig +short DOMAIN
```

Es muss genau `SERVER-IP` erscheinen.

## 2. Docker installieren

**VM:**

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git
curl -fsSL https://get.docker.com | sudo sh
```

Nur wenn du **nicht** als `root` arbeitest:

```bash
sudo usermod -aG docker $USER
exit
```

Danach neu mit `ssh BENUTZER@SERVER-IP` anmelden.

**VM**, Kontrolle:

```bash
docker run --rm hello-world
docker compose version
```

## 3. Firewall öffnen

Nötig sind nur die Ports `22` (SSH), `80` und `443`. Port `8080` bleibt zu.

**Im Web-Panel deines Anbieters:** Falls es dort eine Firewall oder „Security Group“ gibt, die Ports 80 und 443 (TCP) für eingehende Verbindungen freigeben.

**Auf der VM** (empfohlen):

```bash
sudo apt install -y ufw
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

> ⚠️ Läuft dein SSH nicht auf Port 22, erlaube **vor** `ufw enable` den richtigen Port, z. B. `sudo ufw allow 2222/tcp`. Sonst sperrst du dich aus. Lass zur Sicherheit die offene SSH-Sitzung offen und teste in einem zweiten Terminal, ob eine neue Anmeldung klappt.

## 4. Projekt auf die VM holen

Der Code liegt öffentlich auf GitHub: <https://github.com/simonpth/Wichtelapp>

**VM:**

```bash
git clone https://github.com/simonpth/Wichtelapp.git ~/Wichtelapp
```

Damit liegt das Projekt auf der VM im Ordner `Wichtelapp` in deinem Home-Verzeichnis.

> ⚠️ Das Repository ist öffentlich. Passwörter gehören nur in die Datei `.env` auf der VM, nie in eine Datei im Repository. `.env` steht in `.gitignore`.

## 5. Einstellungen anlegen

**VM:**

```bash
cd ~/Wichtelapp
cp .env.example .env
openssl rand -base64 24      # erzeugt ein Passwort, kopieren
nano .env
```

Trage zwei Werte ein:

```
ADMIN_PASSWORD=das-gerade-erzeugte-passwort
DOMAIN=wichtel.deine-domain.de
```

- `DOMAIN` ohne `https://` und ohne Slash.
- Das Passwort ohne `$` und ohne Anführungszeichen. Speichere es in deinem Passwortmanager.
- Das Zugangspasswort für die Teilnehmer legst du später in der Admin-Konsole fest (Schritt 9).

In `nano` speicherst du mit `Strg+O`, `Enter` und beendest mit `Strg+X`. Dann die Datei schützen:

```bash
chmod 600 .env
```

## 6. Starten

**VM:**

```bash
cd ~/Wichtelapp
docker compose up -d --build
```

Der erste Start lädt Images herunter und dauert ein paar Minuten. Danach prüfen:

```bash
docker compose ps
docker compose logs wichtel
docker compose logs caddy
```

Erwartet:

- Beide Dienste haben den Status `running` bzw. `Up`.
- Bei `wichtel` stehen die Zeilen `Admin-Konsole: …` und `Teilnehmer-Seiten: Port 3001`.
- Bei `caddy` erscheint nach kurzer Zeit `certificate obtained successfully`.

## 7. Von außen prüfen

**Mac:**

```bash
curl -I https://DOMAIN/wichtel/                # erwartet: 200
curl https://DOMAIN/wichtel/api/p/status       # erwartet: {"access":false,...}
curl -I https://DOMAIN/wichtel/admin           # erwartet: 404
curl -I https://DOMAIN/wichtel/api/state       # erwartet: 404
curl -I https://DOMAIN/                        # erwartet: 404
curl -m 5 http://SERVER-IP:8080/   # erwartet: Fehler (keine Verbindung oder Zeitüberschreitung)
```

Wenn alle Ergebnisse passen, ist die Admin-Konsole von außen nicht erreichbar.

## 8. Admin-Konsole öffnen

**Mac**, in einem eigenen Terminalfenster:

```bash
ssh -N -L 8080:127.0.0.1:8080 BENUTZER@SERVER-IP
```

Das Fenster zeigt nichts an und bleibt „hängen“. Das ist richtig so. Öffne im Browser:

<http://localhost:8080/admin>

Melde dich mit dem Passwort aus der `.env` an. Zum Beenden im Terminal `Strg+C` drücken.

Ist Port 8080 auf deinem Mac belegt, nimm `-L 9090:127.0.0.1:8080` und öffne `http://localhost:9090/admin`.

## 9. Wichteln durchführen

1. In der Konsole unter **Zugangspasswort** ein Passwort festlegen, das alle bekommen (mindestens 6 Zeichen, darf merkbar sein). Vorher kann sich niemand anlegen.
2. Allen `https://DOMAIN/wichtel/` und das Zugangspasswort schicken.
3. Jede Person gibt das Zugangspasswort ein, legt sich mit Name, Wünschen und eigenem Passwort an und kann Ausschlüsse ankreuzen.
4. Probier es zuerst selbst aus, am besten auf dem Handy.
5. In der Konsole siehst du, wer sich angelegt hat. Ausschlüsse, die du schon kennst (z. B. Paare), kannst du dort selbst setzen. Soll es in beide Richtungen gelten, hake es bei beiden an.
6. Wenn alle angelegt sind: **Auslosen** klicken. Danach kann sich niemand mehr neu anlegen.
7. Den Teilnehmern Bescheid geben: Nach der Anmeldung mit Name und Passwort sehen sie jetzt, wen sie beschenken.

Gut zu wissen:

- Die Ergebnisse bleiben verborgen, bis du auf **Ergebnisse anzeigen** klickst.
- Nach der Auslosung möglichst keine Personen oder Ausschlüsse mehr ändern. Das löscht die Auslosung (die Konsole fragt vorher nach).
- Wünsche dürfen auch nach der Auslosung noch geändert werden.
- Hat jemand das Passwort vergessen, klick bei der Person auf **Passwort zurücksetzen** und gib ihr das angezeigte neue Passwort. Sie wird dabei auf allen Geräten abgemeldet.
- Wer kein Handy hat, kannst du oben in der Konsole selbst anlegen. Das Passwort wird einmal angezeigt.

---

## Betrieb

Alle Befehle auf der **VM** im Ordner `~/Wichtelapp`.

| Aufgabe | Befehl |
|---|---|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f` (Beenden mit `Strg+C`) |
| Neu starten | `docker compose restart` |
| Stoppen | `docker compose down` (Daten bleiben erhalten) |
| Starten | `docker compose up -d` |

Nach einem Neustart der VM startet die App von selbst wieder.

> ⚠️ `docker compose down -v` löscht alle Daten. Das `-v` nur verwenden, wenn du wirklich alles entfernen willst.

### Sichern

**VM**, am besten direkt nach der Auslosung:

```bash
cd ~/Wichtelapp
docker compose stop wichtel
docker compose cp wichtel:/data/wichtel.db ./wichtel-backup.db
docker compose start wichtel
```

**Mac**, Sicherung herunterladen:

```bash
scp BENUTZER@SERVER-IP:Wichtelapp/wichtel-backup.db ~/Downloads/
```

Die Datei enthält alle Ziehungen und Wünsche. Gib sie nicht weiter.

### Wiederherstellen

**VM** (überschreibt den aktuellen Stand):

```bash
cd ~/Wichtelapp
docker compose stop wichtel
docker compose run --rm --no-deps -u root -v "$PWD:/backup" wichtel \
  sh -c "cp /backup/wichtel-backup.db /data/wichtel.db && chown node:node /data/wichtel.db"
docker compose start wichtel
```

### Update nach Codeänderungen

Änderungen zuerst nach GitHub pushen (`main`). Dann auf der **VM**:

```bash
cd ~/Wichtelapp
git pull
docker compose up -d --build
docker compose restart caddy
```

Kommen neue Einstellungen dazu (siehe `.env.example`), trage sie vorher in `.env` ein. Sonst startet `docker compose` nicht und nennt den fehlenden Wert.

### Nach dem Wichteln aufräumen

**VM**, löscht die App samt Daten:

```bash
cd ~/Wichtelapp
docker compose down -v
```

Danach in der Firewall die Ports 80 und 443 wieder schließen.

---

## Fehlersuche

| Problem | Ursache und Lösung |
|---|---|
| `permission denied … docker.sock` | Nach `usermod` neu anmelden (Schritt 2). |
| `Bitte … in der Datei .env setzen` | `.env` fehlt oder ein Wert ist leer. Befehle im Ordner `~/Wichtelapp` ausführen. |
| `wichtel` startet ständig neu | `docker compose logs wichtel`. Meist ist `ADMIN_PASSWORD` kürzer als 8 Zeichen. |
| `port is already allocated` bzw. `address already in use` | Ein anderer Dienst nutzt den Port. Mit `sudo ss -tlnp` ansehen. Ein ungenutzter Webserver lässt sich mit `sudo systemctl disable --now nginx` (oder `apache2`) abschalten. Wird er gebraucht, kann Caddy nicht parallel laufen. Dann muss die Konfiguration angepasst werden, sodass der vorhandene Webserver an den Teilnehmer-Port 3001 weiterleitet. |
| Kein Zertifikat, Browser meldet Verbindungsfehler | `docker compose logs caddy`. Prüfen: Zeigt `dig +short DOMAIN` auf die VM? Sind 80 und 443 beim Anbieter und in `ufw` offen? Ein falscher `AAAA`-Eintrag? Danach `docker compose restart caddy`. Nicht viele Male hintereinander versuchen, Let's Encrypt begrenzt Fehlversuche. |
| `http://localhost:8080/admin` lädt nicht | Läuft der SSH-Tunnel noch? Läuft die App (`docker compose ps`)? |
| `Falsches Passwort` | Wert in `.env` prüfen. Nach Änderungen `docker compose up -d` ausführen. |
| „Falsches Zugangspasswort“ | In der Admin-Konsole unter **Zugangspasswort** nachsehen. |
| „Die Anmeldung ist noch nicht freigeschaltet“ | In der Admin-Konsole ein Zugangspasswort festlegen. |
| „Name oder Passwort falsch“ | Name so schreiben wie beim Anlegen (Groß-/Kleinschreibung egal). Sonst in der Konsole **Passwort zurücksetzen**. |
| „Keine gültige Auslosung möglich“ | Die Meldung nennt die betroffenen Personen. Bei ihnen Ausschlüsse entfernen. |
