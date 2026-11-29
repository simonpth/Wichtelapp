// Wichtel-App: Server für Linux/Docker (oder jeden Rechner mit Node.js 22.13+).
// Liefert die statischen Seiten aus, stellt eine kleine JSON-API bereit und speichert
// alles in einer SQLite-Datei. Keine externen Abhängigkeiten.

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

// ---------- Konfiguration ----------

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
// Zwei getrennte Ports: PORT bedient alles inklusive Admin-Konsole, PUBLIC_PORT nur die Teilnehmer-Seiten.
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_PORT = Number(process.env.PUBLIC_PORT || 3001);
// Der Admin-Port ist ohne weitere Angabe nur lokal erreichbar. Im Container setzt das Dockerfile 0.0.0.0.
const ADMIN_HOST = process.env.ADMIN_HOST || "127.0.0.1";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
// Öffentliche Adresse, z. B. https://wichtel.deine-domain.de (wird in der Admin-Konsole angezeigt).
const PUBLIC_URL = (process.env.PUBLIC_URL || "").replace(/\/+$/, "");

const MAX_WISHES = 3;
const MAX_NAME_LENGTH = 40;
const MAX_WISH_LENGTH = 100;
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 200;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
// Teilnehmer bleiben bis nach Weihnachten angemeldet.
const PARTICIPANT_TTL_MS = 60 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;
const LOGIN_BLOCK_MS = 1000;

if (ADMIN_PASSWORD.length < 8) {
  console.error("Fehler: ADMIN_PASSWORD ist nicht gesetzt oder kürzer als 8 Zeichen.");
  process.exit(1);
}

// ---------- Datenbank ----------

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, "wichtel.db"));

db.exec(`
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS participants (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND ${MAX_NAME_LENGTH}),
    wishes        TEXT NOT NULL DEFAULT '[]',
    password_hash TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS participants_name_key
    ON participants (name COLLATE NOCASE);

  CREATE TABLE IF NOT EXISTS exclusions (
    giver_id    TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    receiver_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    PRIMARY KEY (giver_id, receiver_id),
    CHECK (giver_id <> receiver_id)
  );

  CREATE TABLE IF NOT EXISTS assignments (
    giver_id    TEXT PRIMARY KEY REFERENCES participants(id) ON DELETE CASCADE,
    receiver_id TEXT NOT NULL UNIQUE REFERENCES participants(id) ON DELETE CASCADE
  );

  -- Anmeldungen der Teilnehmer. Gespeichert wird nur der Hash des Cookie-Werts.
  CREATE TABLE IF NOT EXISTS participant_sessions (
    token_hash     TEXT PRIMARY KEY,
    participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    expires_at     INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

db.prepare("DELETE FROM participant_sessions WHERE expires_at <= ?").run(Date.now());

const getSetting = (key) =>
  db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value ?? null;
const setSetting = (key, value) =>
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"
  ).run(key, value);

// Geheimer Schlüssel für das Zugangs-Cookie. Bleibt über Neustarts erhalten.
if (!getSetting("secret")) setSetting("secret", crypto.randomBytes(32).toString("hex"));
const SECRET = getSetting("secret");

// Gemeinsames Zugangspasswort, das alle Teilnehmer von der Organisation bekommen. Wird in der
// Admin-Konsole festgelegt und dort auch angezeigt, deshalb im Klartext (alle Teilnehmer kennen es).
// Solange keins gesetzt ist, kann sich niemand anlegen oder anmelden.
let accessPassword = getSetting("access_password");

const stmt = {
  allParticipants: db.prepare(
    "SELECT id, name, wishes, password_hash IS NOT NULL AS has_password " +
    "FROM participants ORDER BY name COLLATE NOCASE"
  ),
  loginCandidates: db.prepare("SELECT id, name, password_hash FROM participants"),
  participantRow: db.prepare("SELECT name, wishes FROM participants WHERE id = ?"),
  excludesOf: db.prepare("SELECT receiver_id FROM exclusions WHERE giver_id = ?"),
  assignmentOf: db.prepare("SELECT receiver_id FROM assignments WHERE giver_id = ?"),
  anyAssignment: db.prepare("SELECT 1 AS found FROM assignments LIMIT 1"),
  allExclusions: db.prepare("SELECT giver_id, receiver_id FROM exclusions"),
  allAssignments: db.prepare("SELECT giver_id, receiver_id FROM assignments"),
  participantById: db.prepare("SELECT id FROM participants WHERE id = ?"),
  insertParticipant: db.prepare(
    "INSERT INTO participants (id, name, wishes, password_hash) VALUES (?, ?, ?, ?)"
  ),
  deleteParticipant: db.prepare("DELETE FROM participants WHERE id = ?"),
  updateWishes: db.prepare("UPDATE participants SET wishes = ? WHERE id = ?"),
  updatePassword: db.prepare("UPDATE participants SET password_hash = ? WHERE id = ?"),
  deleteExclusionsOf: db.prepare("DELETE FROM exclusions WHERE giver_id = ?"),
  insertExclusion: db.prepare("INSERT INTO exclusions (giver_id, receiver_id) VALUES (?, ?)"),
  clearAssignments: db.prepare("DELETE FROM assignments"),
  insertAssignment: db.prepare("INSERT INTO assignments (giver_id, receiver_id) VALUES (?, ?)"),
  insertSession: db.prepare(
    "INSERT INTO participant_sessions (token_hash, participant_id, expires_at) VALUES (?, ?, ?)"
  ),
  sessionParticipant: db.prepare(
    "SELECT p.id, p.name, p.wishes FROM participant_sessions s " +
    "JOIN participants p ON p.id = s.participant_id " +
    "WHERE s.token_hash = ? AND s.expires_at > ?"
  ),
  deleteSession: db.prepare("DELETE FROM participant_sessions WHERE token_hash = ?"),
  deleteSessionsOf: db.prepare("DELETE FROM participant_sessions WHERE participant_id = ?"),
};

function inTransaction(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Vollständiger Zustand für das Admin-Frontend.
function loadState() {
  const exclusionsByGiver = new Map();
  for (const row of stmt.allExclusions.all()) {
    if (!exclusionsByGiver.has(row.giver_id)) exclusionsByGiver.set(row.giver_id, []);
    exclusionsByGiver.get(row.giver_id).push(row.receiver_id);
  }

  const participants = stmt.allParticipants.all().map((p) => ({
    id: p.id,
    name: p.name,
    wishes: JSON.parse(p.wishes),
    excludes: exclusionsByGiver.get(p.id) ?? [],
    hasPassword: Boolean(p.has_password),
  }));

  const assignments = {};
  for (const row of stmt.allAssignments.all()) {
    assignments[row.giver_id] = row.receiver_id;
  }

  return { participants, assignments, publicUrl: PUBLIC_URL, accessPassword };
}

function clearDraw() {
  stmt.clearAssignments.run();
}

const isDrawn = () => Boolean(stmt.anyAssignment.get());

// ---------- Passwörter ----------

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored || "").split("$");
  if (scheme !== "scrypt") {
    // Gleiche Rechenzeit wie bei einem echten Vergleich, damit man unbekannte Namen nicht erkennt.
    crypto.scryptSync(String(password), "dummy-salt", 32);
    return false;
  }
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Gut lesbar und abzutippen: ohne 0/o, 1/l/i.
function generatePassword() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const part = () =>
    Array.from({ length: 5 }, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
  return `${part()}-${part()}`;
}

function cleanPassword(value) {
  if (typeof value !== "string" || value.length < MIN_PASSWORD_LENGTH || value.length > MAX_PASSWORD_LENGTH) {
    throw new HttpError(400, `Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben.`);
  }
  return value;
}

// Vergleich in konstanter Zeit, unabhängig von der Länge.
function safeEqual(input, expected) {
  const a = crypto.createHash("sha256").update(String(input)).digest();
  const b = crypto.createHash("sha256").update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

// ---------- Auslosung ----------

function shuffle(array) {
  const a = [...array];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Perfekte Zuordnung über Kuhn-Algorithmus auf zufällig sortierten Listen.
// Liefert { assignments: { giverId: receiverId } } oder, wenn keine gültige Auslosung
// existiert, { blocked: { giverIds, receiverIds } }: Diese Schenkenden haben zusammen
// weniger mögliche Beschenkte, als sie brauchen.
function drawAssignments(participants) {
  const givers = shuffle(participants);
  const options = new Map();
  for (const giver of givers) {
    const candidates = participants
      .filter((r) => r.id !== giver.id && !giver.excludes.includes(r.id))
      .map((r) => r.id);
    options.set(giver.id, shuffle(candidates));
  }

  const giverOfReceiver = new Map();

  function tryAssign(giverId, visited) {
    for (const receiverId of options.get(giverId)) {
      if (visited.has(receiverId)) continue;
      visited.add(receiverId);
      const current = giverOfReceiver.get(receiverId);
      if (current === undefined || tryAssign(current, visited)) {
        giverOfReceiver.set(receiverId, giverId);
        return true;
      }
    }
    return false;
  }

  for (const giver of givers) {
    const visited = new Set();
    if (!tryAssign(giver.id, visited)) {
      const receiverIds = [...visited];
      const giverIds = [giver.id, ...receiverIds.map((id) => giverOfReceiver.get(id))];
      return { blocked: { giverIds, receiverIds } };
    }
  }

  const assignments = {};
  for (const [receiverId, giverId] of giverOfReceiver) {
    assignments[giverId] = receiverId;
  }
  return { assignments };
}

// Verständliche Begründung, warum nicht ausgelost werden kann.
function explainBlocked(participants, { giverIds, receiverIds }) {
  const names = (ids) =>
    participants.filter((p) => ids.includes(p.id)).map((p) => p.name).join(", ");

  const unreachable = participants.filter((r) =>
    participants.every((g) => g.id === r.id || g.excludes.includes(r.id))
  );
  let reason;
  if (unreachable.length) {
    reason = `Niemand darf ${unreachable.map((p) => p.name).join(" bzw. ")} beschenken.`;
  } else if (receiverIds.length === 0) {
    reason = `${names(giverIds)} darf niemanden beschenken.`;
  } else {
    reason =
      `Diese ${giverIds.length} Personen (${names(giverIds)}) dürfen zusammen nur ` +
      `${receiverIds.length} beschenken (${names(receiverIds)}).`;
  }
  return `Keine gültige Auslosung möglich. ${reason} Bitte Ausschlüsse entfernen.`;
}

// ---------- Cookies & Anmeldung ----------

function getCookie(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

// Admin- und Teilnehmer-Cookies haben verschiedene Namen, weil Browser Cookies nicht nach
// Port trennen (localhost:3000 und localhost:3001 teilen sich Cookies).
// "Secure" nur hinter HTTPS (Caddy setzt X-Forwarded-Proto). Die Admin-Konsole läuft über
// http://localhost, dort speichern manche Browser keine Secure-Cookies.
// Läuft die Seite unter einem Unterpfad, schickt Caddy ihn als X-Forwarded-Prefix (z. B. /wichtel),
// und die Cookies gelten nur dort.
function cookie(req, name, value, maxAgeMs) {
  const prefix = String(req.headers["x-forwarded-prefix"] || "");
  const parts = [
    `${name}=${value}`,
    `Path=${/^(\/[\w-]+)+$/.test(prefix) ? prefix : "/"}`,
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (req.headers["x-forwarded-proto"] === "https") parts.push("Secure");
  return parts.join("; ");
}

// Admin-Sitzungen liegen nur im Speicher, ein Neustart meldet ab.
const adminSessions = new Map(); // token -> Ablaufzeitpunkt

function isAdmin(req) {
  const token = getCookie(req, "wichtel_session");
  if (!token) return false;
  const expires = adminSessions.get(token);
  if (!expires) return false;
  if (expires < Date.now()) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

// Zugangs-Cookie: abgeleitet vom Zugangspasswort. Ändert sich das Passwort, wird es ungültig.
const accessCookieValue = () =>
  crypto.createHmac("sha256", SECRET).update(`access\0${accessPassword}`).digest("hex");

function hasAccess(req) {
  const value = getCookie(req, "wichtel_access");
  return Boolean(accessPassword && value) && safeEqual(value, accessCookieValue());
}

function requireAccess(req) {
  if (!hasAccess(req)) throw new HttpError(403, "Bitte zuerst das Zugangspasswort eingeben.");
}

function currentParticipant(req) {
  const token = getCookie(req, "wichtel_me");
  if (!token) return null;
  return stmt.sessionParticipant.get(sha256(token), Date.now()) ?? null;
}

function requireParticipant(req) {
  const p = currentParticipant(req);
  if (!p) throw new HttpError(401, "Bitte melde dich an.");
  return p;
}

function createParticipantSession(id) {
  const token = crypto.randomBytes(32).toString("hex");
  stmt.insertSession.run(sha256(token), id, Date.now() + PARTICIPANT_TTL_MS);
  return token;
}

// Nach einem Fehlversuch ist dieselbe Anmeldung kurz gesperrt (auch parallele Versuche).
const blockedUntil = new Map(); // Schlüssel -> Zeitpunkt

function assertNotBlocked(key) {
  if ((blockedUntil.get(key) ?? 0) > Date.now()) {
    throw new HttpError(429, "Zu viele Versuche. Bitte kurz warten.");
  }
}

function block(key) {
  const now = Date.now();
  if (blockedUntil.size > 1000) {
    for (const [k, until] of blockedUntil) if (until <= now) blockedUntil.delete(k);
  }
  blockedUntil.set(key, now + LOGIN_BLOCK_MS);
}

// ---------- HTTP-Hilfen ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (!String(req.headers["content-type"] || "").includes("application/json")) {
    throw new HttpError(415, "Erwartet Content-Type application/json.");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Anfrage ist zu groß.");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Ungültiges JSON.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Erwartet ein JSON-Objekt.");
  }
  return body;
}

function requireAdmin(req) {
  if (!isAdmin(req)) throw new HttpError(401, "Nicht angemeldet.");
}

function cleanName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, `Name muss 1 bis ${MAX_NAME_LENGTH} Zeichen haben.`);
  }
  return name;
}

function participantExists(id) {
  return Boolean(stmt.participantById.get(id));
}

// SQLite vergleicht nur ASCII ohne Groß-/Kleinschreibung, deshalb zusätzlich hier (Änne = änne).
const nameKey = (n) => n.normalize("NFC").toLocaleLowerCase("de");

function findByName(name) {
  return stmt.loginCandidates.all().find((p) => nameKey(p.name) === nameKey(name));
}

// Legt eine Person an. Aufrufer kümmert sich um die Transaktion.
function insertParticipant(name, wishes, password) {
  if (findByName(name)) throw new HttpError(409, `„${name}“ gibt es schon.`);
  const id = crypto.randomUUID();
  stmt.insertParticipant.run(id, name, JSON.stringify(wishes), hashPassword(password));
  return id;
}

// ---------- Wünsche & Ausschlüsse ----------

function parseWishes(input) {
  if (!Array.isArray(input) || input.length > MAX_WISHES) {
    throw new HttpError(400, `Bitte höchstens ${MAX_WISHES} Wünsche angeben.`);
  }
  return input
    .map((w) => {
      if (typeof w !== "string") throw new HttpError(400, "Wünsche müssen Text sein.");
      const t = w.trim();
      if (t.length > MAX_WISH_LENGTH) {
        throw new HttpError(400, `Ein Wunsch darf höchstens ${MAX_WISH_LENGTH} Zeichen haben.`);
      }
      return t;
    })
    .filter(Boolean);
}

function parseExcludes(input, giverId) {
  if (!Array.isArray(input)) throw new HttpError(400, "excludes muss eine Liste sein.");
  const receivers = [...new Set(input)];
  for (const rid of receivers) {
    if (typeof rid !== "string" || rid === giverId || !participantExists(rid)) {
      throw new HttpError(400, "Ungültiger Ausschluss.");
    }
  }
  return receivers;
}

// Schutz vor dem Überschreiben fremder Änderungen: Der Client schickt mit, welchen Stand
// er geändert hat ("previous"). Weicht der gespeicherte Stand davon ab, wird abgelehnt.
function assertUnchanged(previous, current, { unordered = false } = {}) {
  if (!Array.isArray(previous)) throw new HttpError(400, "previous muss eine Liste sein.");
  const key = (list) => JSON.stringify(unordered ? [...list].sort() : list);
  if (key(previous) !== key(current)) {
    throw new HttpError(409, "Die Daten wurden inzwischen an anderer Stelle geändert.");
  }
}

function currentWishes(id) {
  return JSON.parse(stmt.participantRow.get(id).wishes);
}

function currentExcludes(id) {
  return stmt.excludesOf.all(id).map((r) => r.receiver_id);
}

function replaceExcludes(id, receivers) {
  stmt.deleteExclusionsOf.run(id);
  for (const rid of receivers) stmt.insertExclusion.run(id, rid);
}

// ---------- Teilnehmer-Ansicht ----------

// Was eine Teilnehmerin / ein Teilnehmer sehen darf: eigene Daten und nur die eigene Ziehung.
function participantView(id) {
  const self = stmt.participantRow.get(id);
  const others = stmt.allParticipants.all()
    .filter((q) => q.id !== id)
    .map((q) => ({ id: q.id, name: q.name }));
  const assignment = stmt.assignmentOf.get(id);

  let target = null;
  if (assignment) {
    const t = stmt.participantRow.get(assignment.receiver_id);
    target = { name: t.name, wishes: JSON.parse(t.wishes) };
  }

  return {
    name: self.name,
    wishes: JSON.parse(self.wishes),
    others,
    excludes: currentExcludes(id),
    locked: isDrawn(),
    target,
  };
}

// ---------- API: Teilnehmer ----------

const PARTICIPANT_API = new Set([
  "/api/p/status",
  "/api/p/access",
  "/api/p/register",
  "/api/p/login",
  "/api/p/logout",
  "/api/p/me",
  "/api/p/me/wishes",
  "/api/p/me/excludes",
]);

// Wichtig bei allen Routen mit Body: erst die Daten empfangen, dann prüfen und speichern.
// Zwischen Prüfung und Speichern darf kein "await" liegen, sonst könnte dazwischen ausgelost werden.
async function handleParticipantApi(req, res, pathname) {
  const method = req.method;
  const route = `${method} ${pathname}`;

  if (route === "GET /api/p/status") {
    return sendJson(res, 200, {
      access: hasAccess(req),
      loggedIn: Boolean(currentParticipant(req)),
      registrationOpen: !isDrawn(),
    });
  }

  if (route === "POST /api/p/access") {
    const body = await readJson(req);
    if (!accessPassword) {
      throw new HttpError(423, "Die Anmeldung ist noch nicht freigeschaltet. Bitte wende dich an die Organisation.");
    }
    assertNotBlocked("access");
    if (!safeEqual(body.password, accessPassword)) {
      block("access");
      throw new HttpError(401, "Falsches Zugangspasswort.");
    }
    return sendJson(res, 200, { ok: true }, {
      "Set-Cookie": cookie(req, "wichtel_access", accessCookieValue(), PARTICIPANT_TTL_MS),
    });
  }

  if (route === "POST /api/p/register") {
    const body = await readJson(req);
    requireAccess(req);
    if (isDrawn()) {
      throw new HttpError(423,
        "Die Auslosung ist schon erfolgt, neue Anmeldungen sind nicht mehr möglich. " +
        "Bitte wende dich an die Organisation.");
    }
    const name = cleanName(body.name);
    const wishes = parseWishes(body.wishes ?? []);
    const password = cleanPassword(body.password);
    if (findByName(name)) {
      throw new HttpError(409, `„${name}“ gibt es schon. Falls du das bist, melde dich an.`);
    }
    const id = insertParticipant(name, wishes, password);
    const token = createParticipantSession(id);
    return sendJson(res, 200, participantView(id), {
      "Set-Cookie": cookie(req, "wichtel_me", token, PARTICIPANT_TTL_MS),
    });
  }

  // Anmelden braucht kein Zugangspasswort: Name und eigenes Passwort reichen.
  if (route === "POST /api/p/login") {
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const p = name ? findByName(name) : undefined;
    const key = `login:${p ? p.id : nameKey(name)}`;
    assertNotBlocked(key);
    if (!verifyPassword(body.password, p?.password_hash)) {
      block(key);
      throw new HttpError(401, "Name oder Passwort falsch.");
    }
    const token = createParticipantSession(p.id);
    return sendJson(res, 200, participantView(p.id), {
      "Set-Cookie": cookie(req, "wichtel_me", token, PARTICIPANT_TTL_MS),
    });
  }

  if (route === "POST /api/p/logout") {
    const token = getCookie(req, "wichtel_me");
    if (token) stmt.deleteSession.run(sha256(token));
    return sendJson(res, 200, { ok: true }, {
      "Set-Cookie": cookie(req, "wichtel_me", "", 0),
    });
  }

  if (route === "GET /api/p/me") {
    return sendJson(res, 200, participantView(requireParticipant(req).id));
  }

  if (route === "PUT /api/p/me/wishes") {
    const body = await readJson(req);
    const p = requireParticipant(req);
    const wishes = parseWishes(body.wishes);
    assertUnchanged(body.previous, currentWishes(p.id));
    stmt.updateWishes.run(JSON.stringify(wishes), p.id);
    return sendJson(res, 200, participantView(p.id));
  }

  if (route === "PUT /api/p/me/excludes") {
    const body = await readJson(req);
    const p = requireParticipant(req);
    // Nach der Auslosung sind Ausschlüsse gesperrt, sonst würde die Ziehung ungültig.
    if (isDrawn()) {
      throw new HttpError(423, "Die Auslosung ist schon erfolgt. Ausschlüsse können nicht mehr geändert werden.");
    }
    const receivers = parseExcludes(body.excludes, p.id);
    const others = stmt.allParticipants.all().length - 1;
    if (receivers.length > 0 && receivers.length >= others) {
      throw new HttpError(400, "Du kannst nicht alle ausschließen. Mindestens eine Person muss übrig bleiben.");
    }
    assertUnchanged(body.previous, currentExcludes(p.id), { unordered: true });
    inTransaction(() => replaceExcludes(p.id, receivers));
    return sendJson(res, 200, participantView(p.id));
  }

  throw new HttpError(PARTICIPANT_API.has(pathname) ? 405 : 404,
    PARTICIPANT_API.has(pathname) ? "Methode nicht erlaubt." : "Nicht gefunden.");
}

// ---------- API: Admin ----------

async function handleApi(req, res, pathname) {
  const method = req.method;

  if (pathname.startsWith("/api/p/")) {
    return handleParticipantApi(req, res, pathname);
  }

  if (pathname === "/api/session" && method === "GET") {
    return sendJson(res, 200, { authenticated: isAdmin(req) });
  }

  if (pathname === "/api/login" && method === "POST") {
    const body = await readJson(req);
    assertNotBlocked("admin");
    if (!safeEqual(body.password, ADMIN_PASSWORD)) {
      block("admin");
      throw new HttpError(401, "Falsches Passwort.");
    }
    const token = crypto.randomBytes(32).toString("hex");
    adminSessions.set(token, Date.now() + SESSION_TTL_MS);
    return sendJson(res, 200, { ok: true }, {
      "Set-Cookie": cookie(req, "wichtel_session", token, SESSION_TTL_MS),
    });
  }

  if (pathname === "/api/logout" && method === "POST") {
    const token = getCookie(req, "wichtel_session");
    if (token) adminSessions.delete(token);
    return sendJson(res, 200, { ok: true }, {
      "Set-Cookie": cookie(req, "wichtel_session", "", 0),
    });
  }

  // Ab hier nur mit Anmeldung
  requireAdmin(req);

  if (pathname === "/api/state" && method === "GET") {
    return sendJson(res, 200, loadState());
  }

  // Zugangspasswort setzen oder ändern. Wer schon angemeldet ist, bleibt angemeldet,
  // alle anderen brauchen das neue Passwort.
  if (pathname === "/api/access-password" && method === "PUT") {
    const body = await readJson(req);
    const password = typeof body.password === "string" ? body.password.trim() : "";
    cleanPassword(password);
    if (safeEqual(password, ADMIN_PASSWORD)) {
      throw new HttpError(400, "Das Zugangspasswort muss sich vom Admin-Passwort unterscheiden.");
    }
    setSetting("access_password", password);
    accessPassword = password;
    blockedUntil.delete("access");
    return sendJson(res, 200, loadState());
  }

  // Person für jemanden anlegen (z. B. ohne Handy). Das Passwort wird einmalig angezeigt.
  if (pathname === "/api/participants" && method === "POST") {
    const body = await readJson(req);
    const name = cleanName(body.name);
    const password = generatePassword();
    inTransaction(() => {
      insertParticipant(name, [], password);
      clearDraw();
    });
    return sendJson(res, 200, { ...loadState(), password });
  }

  const participantMatch = pathname.match(/^\/api\/participants\/([0-9a-f-]{36})(\/wishes|\/excludes|\/password)?$/);
  if (participantMatch) {
    const [, id, sub] = participantMatch;
    const assertExists = () => {
      if (!participantExists(id)) throw new HttpError(404, "Teilnehmer nicht gefunden.");
    };
    assertExists();

    if (!sub && method === "DELETE") {
      inTransaction(() => {
        stmt.deleteParticipant.run(id);
        clearDraw();
      });
      return sendJson(res, 200, loadState());
    }

    // Neues Passwort erzeugen. Die Person wird überall abgemeldet, die Auslosung bleibt.
    if (sub === "/password" && method === "POST") {
      const password = generatePassword();
      inTransaction(() => {
        stmt.updatePassword.run(hashPassword(password), id);
        stmt.deleteSessionsOf.run(id);
      });
      blockedUntil.delete(`login:${id}`);
      return sendJson(res, 200, { ...loadState(), password });
    }

    if (sub === "/wishes" && method === "PUT") {
      const body = await readJson(req);
      assertExists();
      const wishes = parseWishes(body.wishes);
      assertUnchanged(body.previous, currentWishes(id));
      stmt.updateWishes.run(JSON.stringify(wishes), id);
      return sendJson(res, 200, loadState());
    }

    if (sub === "/excludes" && method === "PUT") {
      const body = await readJson(req);
      assertExists();
      const receivers = parseExcludes(body.excludes, id);
      assertUnchanged(body.previous, currentExcludes(id), { unordered: true });
      inTransaction(() => {
        replaceExcludes(id, receivers);
        clearDraw();
      });
      return sendJson(res, 200, loadState());
    }
  }

  if (pathname === "/api/draw" && method === "POST") {
    const state = loadState();
    if (state.participants.length < 2) {
      throw new HttpError(400, "Bitte mindestens 2 Teilnehmer anlegen.");
    }
    const { assignments, blocked } = drawAssignments(state.participants);
    if (blocked) throw new HttpError(422, explainBlocked(state.participants, blocked));
    inTransaction(() => {
      clearDraw();
      for (const [giverId, receiverId] of Object.entries(assignments)) {
        stmt.insertAssignment.run(giverId, receiverId);
      }
    });
    return sendJson(res, 200, loadState());
  }

  if (pathname === "/api/draw" && method === "DELETE") {
    clearDraw();
    return sendJson(res, 200, loadState());
  }

  throw new HttpError(404, "Nicht gefunden.");
}

// ---------- Statische Dateien ----------

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// Alles, was über den öffentlichen Port erreichbar ist. Der Rest ist dort 404.
const PUBLIC_PATHS = new Set(["/", "/app.js", "/styles.css"]);
const isPublicPath = (pathname) => PUBLIC_PATHS.has(pathname) || PARTICIPANT_API.has(pathname);

function serveStatic(res, pathname, isPublic) {
  const aliases = { "/": isPublic ? "/index.html" : "/admin.html", "/admin": "/admin.html" };
  const requested = aliases[pathname] || pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, requested));

  // Nur Dateien unterhalb von public/ ausliefern.
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    throw new HttpError(404, "Nicht gefunden.");
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new HttpError(404, "Nicht gefunden.");
  }

  const type = CONTENT_TYPES[path.extname(filePath)] || "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": type,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  fs.createReadStream(filePath).pipe(res);
}

// ---------- Server ----------

function createServer({ isPublic }) {
  return http.createServer(async (req, res) => {
    try {
      // Bewusst ohne URL-Dekodierung: Alle gültigen Pfade bestehen aus einfachen Zeichen.
      const pathname = req.url.split("?")[0];

      if (isPublic && !isPublicPath(pathname)) {
        throw new HttpError(404, "Nicht gefunden.");
      }
      if (pathname.startsWith("/api/")) {
        await handleApi(req, res, pathname);
      } else if (req.method === "GET" || req.method === "HEAD") {
        serveStatic(res, pathname, isPublic);
      } else {
        throw new HttpError(405, "Methode nicht erlaubt.");
      }
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        console.error(err);
        sendJson(res, 500, { error: "Interner Fehler." });
      }
    }
  });
}

createServer({ isPublic: false }).listen(PORT, ADMIN_HOST, () => {
  console.log(`Admin-Konsole: ${ADMIN_HOST}:${PORT}`);
});
createServer({ isPublic: true }).listen(PUBLIC_PORT, () => {
  console.log(`Teilnehmer-Seiten: Port ${PUBLIC_PORT}`);
});

// Beim Stoppen des Containers die Datenbank sauber schließen und sofort beenden.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    db.close();
    process.exit(0);
  });
}
