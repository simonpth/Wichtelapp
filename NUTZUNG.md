# Nutzung: So läuft das Wichteln

Diese Anleitung erklärt die Bedienung. Wie die App auf den Server kommt, steht in [ANLEITUNG.md](ANLEITUNG.md).

Platzhalter:

| Platzhalter | Bedeutung |
|---|---|
| `ADRESSE` | Teilnehmer-Seite, z. B. `https://wichtel.example.org/wichtel/` |
| `ZUGANGSPASSWORT` | gemeinsames Passwort, das du in der Admin-Konsole festlegst |

> Das Zugangspasswort nie ins Repository schreiben, es ist öffentlich.

---

## Überblick

1. Du legst in der Admin-Konsole ein `ZUGANGSPASSWORT` fest und schickst es allen zusammen mit der `ADRESSE`.
2. Jede Person legt sich selbst an: Name, bis zu 3 Wünsche, eigenes Passwort.
3. Du wartest, bis alle angelegt sind, und klickst in der Admin-Konsole auf **Auslosen**.
4. Alle melden sich auf der Startseite mit Name und Passwort an und sehen, wen sie beschenken, samt Wünschen.

---

## Für die Organisation

### 1. Admin-Konsole öffnen

Auf deinem Rechner in einem eigenen Terminal den Tunnel starten:

```bash
ssh -N -L 8080:127.0.0.1:8080 BENUTZER@SERVER
```

Dann <http://localhost:8080/admin> öffnen und mit dem Admin-Passwort aus der `.env` anmelden. Das Terminal bleibt offen, solange du die Konsole brauchst. Die Konsole lädt alle 15 Sekunden neu, neue Anmeldungen erscheinen also von selbst.

### 2. Zugangspasswort festlegen

Oben in der Konsole unter **Zugangspasswort** ein Passwort eintragen (mindestens 6 Zeichen, anders als das Admin-Passwort) und **Speichern**. Es darf merkbar sein, alle bekommen dasselbe. Solange keins gesetzt ist, kann sich niemand anlegen. Die Konsole zeigt das aktuelle Zugangspasswort jederzeit an.

### 3. Einladen

Schick allen die Adresse und das Zugangspasswort, z. B. mit dieser Nachricht:

> 🎁 **Wichteln 2026**
>
> Leg dich bis zum TT.MM. hier an: ADRESSE
> Zugangspasswort: ZUGANGSPASSWORT
>
> Trag deinen Namen, bis zu 3 Wünsche und ein eigenes Passwort ein. Später meldest du dich dort nur mit Name und Passwort an. Nach der Auslosung siehst du dort, wen du beschenkst.
> Maximaler Betrag: ±15 €.

Probier es vorher einmal selbst aus, am besten auf dem Handy.

### 4. Während der Anmeldung

In der Tabelle **Teilnehmer** siehst du alle Personen mit ihren Wünschen und Ausschlüssen.

| Aufgabe | So geht's |
|---|---|
| Jemanden ohne Handy anlegen | Oben Namen eingeben, **Hinzufügen**. Das Passwort wird einmal angezeigt. Kopier es und gib es der Person. |
| Wünsche für jemanden eintragen | Ins Wunschfeld schreiben und das Feld verlassen, dann wird gespeichert. |
| Ausschlüsse setzen | In der Spalte **Darf nicht beschenken** ankreuzen. Ein Häkchen gilt nur in eine Richtung: Soll ein Paar sich gegenseitig nicht ziehen, bei beiden ankreuzen. |
| Person entfernen | **Entfernen**. Wünsche und Ausschlüsse dieser Person sind dann weg. |

Teilnehmer können ihre Ausschlüsse bis zur Auslosung auch selbst ankreuzen.

### 5. Auslosen

Wenn alle angelegt sind: **Auslosen** klicken.

- Die Auslosung hält alle Regeln ein: Niemand zieht sich selbst oder eine ausgeschlossene Person, und jede Person beschenkt und wird genau einmal beschenkt.
- Geht das wegen zu vieler Ausschlüsse nicht, nennt die Meldung die betroffenen Personen. Entferne dort einen Ausschluss und lose erneut aus.
- Die Ergebnisse bleiben verborgen, damit du dir als Mitwichtel nichts verdirbst. Nur bei Bedarf **Ergebnisse anzeigen** klicken.

Dann allen Bescheid geben, dass ausgelost wurde.

### 6. Nach der Auslosung

- Neue Personen können sich nicht mehr selbst anlegen.
- Teilnehmer können ihre Ausschlüsse nicht mehr ändern, ihre Wünsche aber schon. Wer sie beschenkt, sieht die Änderung sofort.
- **Vorsicht:** Wenn du eine Person hinzufügst oder entfernst oder einen Ausschluss änderst, wird die Auslosung gelöscht. Die Konsole fragt vorher nach. Danach musst du neu auslosen, und alle ziehen neu.
- **Auslosung löschen** öffnet die Anmeldung wieder.

### 7. Passwort vergessen

Bei der Person auf **Passwort zurücksetzen** klicken und ihr das angezeigte neue Passwort geben. Das alte Passwort gilt dann nicht mehr, und die Person wird auf allen Geräten abgemeldet. Wünsche und Auslosung bleiben erhalten.

Du kannst die Passwörter nicht nachschauen, nur neu setzen.

### 8. Zugangspasswort ändern

In der Konsole unter **Zugangspasswort** ein neues eintragen und **Speichern**. Wer sich schon angelegt hat, meldet sich weiter mit Name und Passwort an. Nur zum Neu-Anlegen braucht man dann das neue Zugangspasswort.

---

## Für Teilnehmer

Diesen Teil kannst du so weiterschicken.

### Anlegen

1. `ADRESSE` öffnen.
2. Links unter **Neu hier?** das Zugangspasswort eingeben, das du von der Organisation bekommen hast, und auf **Weiter** tippen. (Auf dem Handy steht dieser Teil oben.)
3. Dann ausfüllen:
   - deinen Namen, so wie die anderen dich kennen
   - bis zu 3 Wünsche (kannst du später ändern)
   - ein eigenes Passwort mit mindestens 6 Zeichen, zweimal
4. **Anlegen** tippen. Du bist jetzt auf deiner Seite.
5. Unter **Darf nicht beschenken** kannst du Personen ankreuzen, die du nicht ziehen möchtest, z. B. deine Partnerin oder deinen Partner. Das geht nur bis zur Auslosung.

Merk dir deinen Namen und dein Passwort, damit kommst du später wieder hinein.

### Später wieder hineinschauen

- Auf demselben Gerät bleibst du angemeldet und landest direkt auf deiner Seite.
- Auf einem anderen Gerät: `ADRESSE` öffnen und unter **Schon angelegt? Anmelden** Name und Passwort eingeben. Das Zugangspasswort brauchst du dafür nicht. Groß- und Kleinschreibung beim Namen ist egal.
- **Abmelden** (oben rechts) brauchst du nur auf fremden Geräten.

### Nach der Auslosung

Auf deiner Seite steht oben **Deine Ziehung**: wen du beschenkst und welche Wünsche die Person hat. Verrat es niemandem!

Deine eigenen Wünsche kannst du weiterhin ändern. Nach dem Ändern auf **Wünsche speichern** tippen, dann sieht die Person, die dich beschenkt, die neuen Wünsche.

Maximaler Betrag: **±15 €**.

### Probleme

| Meldung | Was tun |
|---|---|
| „Falsches Zugangspasswort“ | Zugangspasswort genau so eingeben, wie du es bekommen hast. |
| „… gibt es schon. Falls du das bist, melde dich an.“ | Du hast dich schon angelegt: unten anmelden. Ist es jemand anderes mit gleichem Namen, häng z. B. den Anfangsbuchstaben des Nachnamens an. |
| „Name oder Passwort falsch“ | Name wie beim Anlegen schreiben. Passwort vergessen? Die Organisation setzt es zurück. |
| „Zu viele Versuche“ | Kurz warten und nochmal versuchen. |
| „Anmeldung geschlossen“ | Die Auslosung ist schon gelaufen. Melde dich bei der Organisation. |
