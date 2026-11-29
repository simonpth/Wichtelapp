// Wichtel-App: Server für Raspberry Pi (oder jeden anderen Rechner mit Node.js 22.13+).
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
const PORT = Number(process.env.PORT || 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
// Auf 1 setzen, wenn die App hinter HTTPS läuft (Cookie nur über https).
const COOKIE_SECURE = process.env.COOKIE_SECURE === "1";

const MAX_WISHES = 3;
const MAX_NAME_LENGTH = 40;
const MAX_WISH_LENGTH = 100;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DRAW_ATTEMPTS = 50;
const MAX_BODY_BYTES = 64 * 1024;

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

const stmt = {
  allParticipants: db.prepare(
    "SELECT id, name, wishes FROM participants ORDER BY name COLLATE NOCASE"
  ),
  allExclusions: db.prepare("SELECT giver_id, receiver_id FROM exclusions"),
  allAssignments: db.prepare("SELECT giver_id, receiver_id FROM assignments"),
  participantById: db.prepare("SELECT id FROM participants WHERE id = ?"),
  insertParticipant: db.prepare("INSERT INTO participants (id, name) VALUES (?, ?)"),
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
  }));

  const assignments = {};
  for (const row of stmt.allAssignments.all()) {
    assignments[row.giver_id] = row.receiver_id;
  }

  return { participants, assignments };
}

function clearDraw() {
  stmt.clearAssignments.run();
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
// Liefert { giverId: receiverId } oder null, wenn keine gültige Auslosung existiert.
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
    if (!tryAssign(giver.id, new Set())) return null;
  }

  const result = {};
  for (const [receiverId, giverId] of giverOfReceiver) {
    result[giverId] = receiverId;
  }
  return result;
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

function sessionCookie(value, maxAgeSeconds) {
  const parts = [
    `wichtel_session=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (COOKIE_SECURE) parts.push("Secure");
  return parts.join("; ");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Ungültiges JSON.");
  }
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

// ---------- API-Routen ----------

async function handleApi(req, res, pathname) {
  const method = req.method;

  if (pathname === "/api/session" && method === "GET") {
    return sendJson(res, 200, { authenticated: isAuthenticated(req) });
  }

  if (pathname === "/api/login" && method === "POST") {
    const body = await readJson(req);
    if (!passwordMatches(body.password)) {
      await sleep(1000); // einfache Bremse gegen Passwort-Raten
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

  // Ab hier nur mit Anmeldung
  requireAuth(req);

  if (pathname === "/api/state" && method === "GET") {
    return sendJson(res, 200, loadState());
  }

  if (pathname === "/api/participants" && method === "POST") {
    const body = await readJson(req);
    const name = cleanName(body.name);
    const id = crypto.randomUUID();
    try {
      inTransaction(() => {
        stmt.insertParticipant.run(id, name);
        clearDraw();
      });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) {
        throw new HttpError(409, `„${name}“ gibt es schon.`);
      }
      throw err;
    }
    return sendJson(res, 200, loadState());
  }

  const participantMatch = pathname.match(/^\/api\/participants\/([0-9a-f-]{36})(\/wishes|\/excludes)?$/);
  if (participantMatch) {
    const [, id, sub] = participantMatch;
    if (!participantExists(id)) throw new HttpError(404, "Teilnehmer nicht gefunden.");

    if (!sub && method === "DELETE") {
      inTransaction(() => {
        stmt.deleteParticipant.run(id);
        clearDraw();
      });
      return sendJson(res, 200, loadState());
    }

    if (sub === "/wishes" && method === "PUT") {
      const body = await readJson(req);
      if (!Array.isArray(body.wishes) || body.wishes.length > MAX_WISHES) {
        throw new HttpError(400, `Bitte höchstens ${MAX_WISHES} Wünsche angeben.`);
      }
      const wishes = body.wishes.map((w) => {
        if (typeof w !== "string") throw new HttpError(400, "Wünsche müssen Text sein.");
        const t = w.trim();
        if (t.length > MAX_WISH_LENGTH) {
          throw new HttpError(400, `Ein Wunsch darf höchstens ${MAX_WISH_LENGTH} Zeichen haben.`);
        }
        return t;
      }).filter(Boolean);
      stmt.updateWishes.run(JSON.stringify(wishes), id);
      return sendJson(res, 200, loadState());
    }

    if (sub === "/excludes" && method === "PUT") {
      const body = await readJson(req);
      if (!Array.isArray(body.excludes)) throw new HttpError(400, "excludes muss eine Liste sein.");
      const receivers = [...new Set(body.excludes)];
      for (const rid of receivers) {
        if (typeof rid !== "string" || rid === id || !participantExists(rid)) {
          throw new HttpError(400, "Ungültiger Ausschluss.");
        }
      }
      inTransaction(() => {
        stmt.deleteExclusionsOf.run(id);
        for (const rid of receivers) stmt.insertExclusion.run(id, rid);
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
    let result = null;
    for (let i = 0; i < DRAW_ATTEMPTS && !result; i++) {
      result = drawAssignments(state.participants);
    }
    if (!result) {
      throw new HttpError(
        422,
        "Keine gültige Auslosung möglich: Die Ausschlüsse sind zu streng. " +
          "Bitte mindestens einen Ausschluss entfernen."
      );
    }
    inTransaction(() => {
      clearDraw();
      for (const [giverId, receiverId] of Object.entries(result)) {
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

const PAGE_ALIASES = { "/": "/index.html", "/admin": "/admin.html" };

function serveStatic(res, pathname) {
  const requested = PAGE_ALIASES[pathname] || pathname;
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
    "Referrer-Policy": "same-origin",
  });
  fs.createReadStream(filePath).pipe(res);
}

// ---------- Server ----------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const pathname = decodeURIComponent(url.pathname);

    if (pathname.startsWith("/api/")) {
      await handleApi(req, res, pathname);
    } else if (req.method === "GET" || req.method === "HEAD") {
      serveStatic(res, pathname);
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

server.listen(PORT, () => {
  console.log(`Wichtel-App läuft auf Port ${PORT}`);
});
