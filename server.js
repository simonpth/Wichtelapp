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
// Öffentliche Adresse, z. B. https://wichtel.deine-domain.de (für die Teilnehmer-Links in der Admin-Konsole).
const PUBLIC_URL = (process.env.PUBLIC_URL || "").replace(/\/+$/, "");

const MAX_WISHES = 3;
const MAX_NAME_LENGTH = 40;
const MAX_WISH_LENGTH = 100;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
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
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND ${MAX_NAME_LENGTH}),
    wishes     TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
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
`);

// Migration: persönlicher Token pro Teilnehmer (für den Link der Person).
const participantColumns = db.prepare("PRAGMA table_info(participants)").all().map((c) => c.name);
if (!participantColumns.includes("token")) {
  db.exec("ALTER TABLE participants ADD COLUMN token TEXT");
}
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS participants_token_key ON participants (token)");
for (const row of db.prepare("SELECT id FROM participants WHERE token IS NULL").all()) {
  db.prepare("UPDATE participants SET token = ? WHERE id = ?").run(newToken(), row.id);
}

const stmt = {
  allParticipants: db.prepare(
    "SELECT id, name, wishes, token FROM participants ORDER BY name COLLATE NOCASE"
  ),
  participantByToken: db.prepare("SELECT id, name, wishes FROM participants WHERE token = ?"),
  updateToken: db.prepare("UPDATE participants SET token = ? WHERE id = ?"),
  participantRow: db.prepare("SELECT name, wishes FROM participants WHERE id = ?"),
  excludesOf: db.prepare("SELECT receiver_id FROM exclusions WHERE giver_id = ?"),
  assignmentOf: db.prepare("SELECT receiver_id FROM assignments WHERE giver_id = ?"),
  anyAssignment: db.prepare("SELECT 1 AS found FROM assignments LIMIT 1"),
  allExclusions: db.prepare("SELECT giver_id, receiver_id FROM exclusions"),
  allAssignments: db.prepare("SELECT giver_id, receiver_id FROM assignments"),
  participantById: db.prepare("SELECT id FROM participants WHERE id = ?"),
  insertParticipant: db.prepare("INSERT INTO participants (id, name, token) VALUES (?, ?, ?)"),
  deleteParticipant: db.prepare("DELETE FROM participants WHERE id = ?"),
  updateWishes: db.prepare("UPDATE participants SET wishes = ? WHERE id = ?"),
  deleteExclusionsOf: db.prepare("DELETE FROM exclusions WHERE giver_id = ?"),
  insertExclusion: db.prepare("INSERT INTO exclusions (giver_id, receiver_id) VALUES (?, ?)"),
  clearAssignments: db.prepare("DELETE FROM assignments"),
  insertAssignment: db.prepare("INSERT INTO assignments (giver_id, receiver_id) VALUES (?, ?)"),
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
    token: p.token,
  }));

  const assignments = {};
  for (const row of stmt.allAssignments.all()) {
    assignments[row.giver_id] = row.receiver_id;
  }

  return { participants, assignments, publicUrl: PUBLIC_URL };
}

function clearDraw() {
  stmt.clearAssignments.run();
}

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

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

// ---------- Sitzungen & Login ----------

const sessions = new Map(); // token -> Ablaufzeitpunkt

function createSession() {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  return token;
}

function getCookie(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function isAuthenticated(req) {
  const token = getCookie(req, "wichtel_session");
  if (!token) return false;
  const expires = sessions.get(token);
  if (!expires) return false;
  if (expires < Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

function passwordMatches(input) {
  // Beide Werte hashen, damit die Länge keine Rolle spielt (timingSafeEqual verlangt gleiche Länge).
  const a = crypto.createHash("sha256").update(String(input)).digest();
  const b = crypto.createHash("sha256").update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

// Ohne "Secure": Die Admin-Konsole wird nur über http://localhost (SSH-Tunnel) aufgerufen,
// und manche Browser speichern dort keine Secure-Cookies.
function sessionCookie(value, maxAgeSeconds) {
  return [
    `wichtel_session=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`,
  ].join("; ");
}

// Nach einem Fehlversuch sind weitere Anmeldungen kurz gesperrt (auch parallele).
let loginBlockedUntil = 0;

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

function requireAuth(req) {
  if (!isAuthenticated(req)) throw new HttpError(401, "Nicht angemeldet.");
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
function nameTaken(name) {
  const key = (n) => n.normalize("NFC").toLocaleLowerCase("de");
  return stmt.allParticipants.all().some((p) => key(p.name) === key(name));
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

// Was eine Teilnehmerin / ein Teilnehmer sehen darf: nur die eigene Ziehung.
function participantView(p) {
  const others = stmt.allParticipants.all()
    .filter((q) => q.id !== p.id)
    .map((q) => ({ id: q.id, name: q.name }));
  const excludes = stmt.excludesOf.all(p.id).map((r) => r.receiver_id);
  const assignment = stmt.assignmentOf.get(p.id);

  let target = null;
  if (assignment) {
    const t = stmt.participantRow.get(assignment.receiver_id);
    target = { name: t.name, wishes: JSON.parse(t.wishes) };
  }

  return {
    name: p.name,
    wishes: JSON.parse(p.wishes),
    others,
    excludes,
    locked: Boolean(stmt.anyAssignment.get()),
    target,
  };
}

// ---------- API-Routen ----------

async function handleApi(req, res, pathname) {
  const method = req.method;

  if (pathname === "/api/session" && method === "GET") {
    return sendJson(res, 200, { authenticated: isAuthenticated(req) });
  }

  if (pathname === "/api/login" && method === "POST") {
    const body = await readJson(req);
    if (Date.now() < loginBlockedUntil) {
      throw new HttpError(429, "Zu viele Versuche. Bitte kurz warten.");
    }
    if (!passwordMatches(body.password)) {
      loginBlockedUntil = Date.now() + LOGIN_BLOCK_MS;
      throw new HttpError(401, "Falsches Passwort.");
    }
    const token = createSession();
    return sendJson(res, 200, { ok: true }, {
      "Set-Cookie": sessionCookie(token, SESSION_TTL_MS / 1000),
    });
  }

  if (pathname === "/api/logout" && method === "POST") {
    const token = getCookie(req, "wichtel_session");
    if (token) sessions.delete(token);
    return sendJson(res, 200, { ok: true }, {
      "Set-Cookie": sessionCookie("", 0),
    });
  }

  // Teilnehmer-Routen: Zugriff nur mit persönlichem Token im Pfad
  const meMatch = pathname.match(ME_API);
  if (meMatch) {
    const [, token, sub] = meMatch;
    const lookup = () => {
      const p = stmt.participantByToken.get(token);
      if (!p) throw new HttpError(404, "Dieser Link ist ungültig.");
      return p;
    };
    lookup();

    if (!sub && method === "GET") {
      return sendJson(res, 200, participantView(lookup()));
    }

    // Erst die Daten empfangen, dann prüfen und speichern: Zwischen Prüfung und
    // Speichern darf kein "await" liegen, sonst könnte dazwischen ausgelost werden.
    if (sub === "/wishes" && method === "PUT") {
      const body = await readJson(req);
      const p = lookup();
      const wishes = parseWishes(body.wishes);
      assertUnchanged(body.previous, currentWishes(p.id));
      stmt.updateWishes.run(JSON.stringify(wishes), p.id);
      return sendJson(res, 200, participantView(lookup()));
    }

    if (sub === "/excludes" && method === "PUT") {
      const body = await readJson(req);
      const p = lookup();
      // Nach der Auslosung sind Ausschlüsse gesperrt, sonst würde die Ziehung ungültig.
      if (stmt.anyAssignment.get()) {
        throw new HttpError(423, "Die Auslosung ist schon erfolgt. Ausschlüsse können nicht mehr geändert werden.");
      }
      const receivers = parseExcludes(body.excludes, p.id);
      const others = stmt.allParticipants.all().length - 1;
      if (receivers.length > 0 && receivers.length >= others) {
        throw new HttpError(400, "Du kannst nicht alle ausschließen. Mindestens eine Person muss übrig bleiben.");
      }
      assertUnchanged(body.previous, currentExcludes(p.id), { unordered: true });
      inTransaction(() => replaceExcludes(p.id, receivers));
      return sendJson(res, 200, participantView(p));
    }

    throw new HttpError(405, "Methode nicht erlaubt.");
  }

  // Ab hier nur mit Anmeldung
  requireAuth(req);

  if (pathname === "/api/state" && method === "GET") {
    return sendJson(res, 200, loadState());
  }

  if (pathname === "/api/participants" && method === "POST") {
    const body = await readJson(req);
    const name = cleanName(body.name);
    if (nameTaken(name)) throw new HttpError(409, `„${name}“ gibt es schon.`);
    inTransaction(() => {
      stmt.insertParticipant.run(crypto.randomUUID(), name, newToken());
      clearDraw();
    });
    return sendJson(res, 200, loadState());
  }

  const participantMatch = pathname.match(/^\/api\/participants\/([0-9a-f-]{36})(\/wishes|\/excludes|\/token)?$/);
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

    // Neuer persönlicher Link, der alte wird ungültig. Die Auslosung bleibt bestehen.
    if (sub === "/token" && method === "POST") {
      stmt.updateToken.run(newToken(), id);
      return sendJson(res, 200, loadState());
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

const ME_API = /^\/api\/me\/([0-9a-f]{64})(\/wishes|\/excludes)?$/;
const ME_PAGE = /^\/me\/[0-9a-f]{64}$/;

// Alles, was über den öffentlichen Port erreichbar ist. Der Rest ist dort 404.
const PUBLIC_PATHS = new Set(["/", "/me.js", "/styles.css"]);
const isPublicPath = (pathname) =>
  PUBLIC_PATHS.has(pathname) || ME_PAGE.test(pathname) || ME_API.test(pathname);

function serveStatic(res, pathname, isPublic) {
  const aliases = { "/": isPublic ? "/index.html" : "/admin.html", "/admin": "/admin.html" };
  const requested = ME_PAGE.test(pathname) ? "/me.html" : aliases[pathname] || pathname;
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
