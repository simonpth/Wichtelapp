// Tests für den Server. Aufruf: node --test test/app.test.mjs
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server.js");
const PASSWORD = "test-passwort-123";
const ACCESS = "zugang-456";

let server, dataDir, admin, pub, adminCookie, accessCookie;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// Startet den Server. Löst mit { child, admin, pub } auf, oder mit { exitCode, stderr },
// wenn er sich gleich wieder beendet.
async function startServer(envOverrides = {}, dir = dataDir) {
  const [port, publicPort] = [await freePort(), await freePort()];
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      DATA_DIR: dir,
      PORT: String(port),
      PUBLIC_PORT: String(publicPort),
      ADMIN_HOST: "127.0.0.1",
      ADMIN_PASSWORD: PASSWORD,
      ...envOverrides,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  return new Promise((resolve) => {
    child.on("exit", (exitCode) => resolve({ exitCode, stderr }));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("Admin-Konsole") && output.includes("Teilnehmer-Seiten")) {
        resolve({ child, admin: `http://127.0.0.1:${port}`, pub: `http://127.0.0.1:${publicPort}` });
      }
    });
  });
}

async function stopServer(child) {
  const exited = new Promise((r) => child.once("exit", r));
  child.kill();
  await exited;
}

async function call(base, method, url, body, headers = {}) {
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(base + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* keine JSON-Antwort */ }
  return { status: res.status, data, headers: res.headers };
}

const cookieOf = (res) => res.headers.get("set-cookie")?.split(";")[0];

const asAdmin = (method, url, body) => call(admin, method, url, body, { Cookie: adminCookie });
const state = async () => (await asAdmin("GET", "/api/state")).data;
const byName = async (name) => (await state()).participants.find((p) => p.name === name);

// Ein Teilnehmer-Client: schickt Zugangs-Cookie und (falls angemeldet) das eigene Cookie mit.
function client(meCookie) {
  const cookies = [accessCookie, meCookie].filter(Boolean).join("; ");
  return (method, url, body) => call(pub, method, url, body, { Cookie: cookies });
}

async function register(name, { password = `pw-${name}-123`, wishes = [] } = {}) {
  const res = await client()("POST", "/api/p/register", { name, password, wishes });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const me = cookieOf(res);
  return { me, as: client(me), password, data: res.data };
}

async function registerAll(...names) {
  const people = {};
  for (const name of names) people[name] = await register(name);
  for (const p of (await state()).participants) people[p.name].id = p.id;
  return people;
}

const login = (name, password) => client()("POST", "/api/p/login", { name, password });

const exclude = (giverId, ids, previous = []) =>
  asAdmin("PUT", `/api/participants/${giverId}/excludes`, { excludes: ids, previous });

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wichtel-test-"));
  ({ child: server, admin, pub } = await startServer());
  adminCookie = cookieOf(await call(admin, "POST", "/api/login", { password: PASSWORD }));
  assert.equal((await asAdmin("PUT", "/api/access-password", { password: ACCESS })).status, 200);
  accessCookie = cookieOf(await call(pub, "POST", "/api/p/access", { password: ACCESS }));
  assert.ok(adminCookie && accessCookie);
});

after(async () => {
  await stopServer(server);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await asAdmin("DELETE", "/api/draw");
  for (const p of (await state()).participants) {
    await asAdmin("DELETE", `/api/participants/${p.id}`);
  }
});

describe("Start des Servers", () => {
  it("verweigert den Start ohne Admin-Passwort", async () => {
    const { exitCode, stderr } = await startServer({ ADMIN_PASSWORD: "kurz" });
    assert.equal(exitCode, 1);
    assert.match(stderr, /ADMIN_PASSWORD/);
  });

  it("ohne gesetztes Zugangspasswort kann sich niemand anlegen", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wichtel-leer-"));
    const fresh = await startServer({}, dir);
    try {
      const access = await call(fresh.pub, "POST", "/api/p/access", { password: "" });
      assert.equal(access.status, 423);
      assert.match(access.data.error, /noch nicht freigeschaltet/);
      assert.equal((await call(fresh.pub, "GET", "/api/p/status")).data.access, false);
      const reg = await call(fresh.pub, "POST", "/api/p/register", { name: "Anna", password: "geheim-1" });
      assert.equal(reg.status, 403);
      const login = await call(fresh.admin, "POST", "/api/login", { password: PASSWORD });
      const st = await call(fresh.admin, "GET", "/api/state", undefined, { Cookie: cookieOf(login) });
      assert.equal(st.data.accessPassword, null);
    } finally {
      await stopServer(fresh.child);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Zugangspasswort in der Admin-Konsole", () => {
  // Am Ende jedes Tests wieder auf das Standard-Zugangspasswort zurück.
  const restore = async () => {
    await asAdmin("PUT", "/api/access-password", { password: ACCESS });
    accessCookie = cookieOf(await call(pub, "POST", "/api/p/access", { password: ACCESS }));
  };

  it("wird angezeigt", async () => {
    assert.equal((await state()).accessPassword, ACCESS);
  });

  it("prüft Länge und Unterschied zum Admin-Passwort", async () => {
    const set = (password) => asAdmin("PUT", "/api/access-password", { password });
    assert.equal((await set("kurz")).status, 400);
    assert.equal((await set("      ")).status, 400);
    assert.equal((await set(42)).status, 400);
    assert.equal((await set("x".repeat(201))).status, 400);
    const same = await set(PASSWORD);
    assert.equal(same.status, 400);
    assert.match(same.data.error, /Admin-Passwort/);
    assert.equal((await state()).accessPassword, ACCESS);
  });

  it("nur mit Admin-Anmeldung und nicht über den öffentlichen Port", async () => {
    assert.equal((await call(admin, "PUT", "/api/access-password", { password: "neu-123456" })).status, 401);
    const viaPub = await call(pub, "PUT", "/api/access-password", { password: "neu-123456" },
      { Cookie: adminCookie });
    assert.equal(viaPub.status, 404);
    // Teilnehmer sehen das Zugangspasswort nirgends
    const { as } = await register("Anna");
    assert.doesNotMatch(JSON.stringify((await as("GET", "/api/p/me")).data), new RegExp(ACCESS));
    assert.equal((await state()).accessPassword, ACCESS);
  });

  it("ändern: neues gilt, altes nicht mehr, Angemeldete bleiben angemeldet", async () => {
    const { as } = await register("Anna", { password: "geheim-anna" });
    try {
      const res = await asAdmin("PUT", "/api/access-password", { password: "  Neues-Zugang-1  " });
      assert.equal(res.status, 200);
      assert.equal(res.data.accessPassword, "Neues-Zugang-1");

      // altes Zugangs-Cookie gilt nicht mehr: kein Anlegen. Angemeldete bleiben angemeldet.
      assert.equal((await client()("GET", "/api/p/status")).data.access, false);
      const reg = await client()("POST", "/api/p/register", { name: "Ben", password: "geheim-ben" });
      assert.equal(reg.status, 403);
      assert.equal((await as("GET", "/api/p/me")).status, 200);

      assert.equal((await call(pub, "POST", "/api/p/access", { password: ACCESS })).status, 401);
      await wait(1100);
      const ok = await call(pub, "POST", "/api/p/access", { password: "Neues-Zugang-1" });
      assert.equal(ok.status, 200);
      const reg2 = await call(pub, "POST", "/api/p/register", { name: "Ben", password: "geheim-ben" },
        { Cookie: cookieOf(ok) });
      assert.equal(reg2.status, 200);
    } finally {
      await restore();
    }
  });

  it("nach dem Ändern ist die Sperre durch Fehlversuche aufgehoben", async () => {
    try {
      assert.equal((await call(pub, "POST", "/api/p/access", { password: "falsch" })).status, 401);
      await asAdmin("PUT", "/api/access-password", { password: "Anderes-Zugang-2" });
      assert.equal((await call(pub, "POST", "/api/p/access", { password: "Anderes-Zugang-2" })).status, 200);
    } finally {
      await restore();
    }
  });
});

describe("Trennung der Ports", () => {
  it("öffentlicher Port liefert nur die Teilnehmer-Seiten", async () => {
    const { as } = await register("Anna");
    for (const url of ["/", "/app.js", "/styles.css", "/api/p/status", "/api/p/me"]) {
      assert.equal((await as("GET", url)).status, 200, url);
    }
    const blocked = [
      "/admin", "/admin.html", "/admin.js", "/admin.css", "/index.html",
      "/api/state", "/api/session", "/api/p/../state", "/api/p/%2e%2e/state",
    ];
    for (const url of blocked) {
      // auch mit gültiger Admin-Sitzung nicht erreichbar
      assert.equal((await call(pub, "GET", url, undefined, { Cookie: adminCookie })).status, 404, url);
    }
    assert.equal((await call(pub, "POST", "/api/login", { password: PASSWORD })).status, 404);
    assert.equal((await call(pub, "POST", "/api/participants", { name: "X" }, { Cookie: adminCookie })).status, 404);
  });

  it("Pfade mit .. verlassen auch roh gesendet nicht den erlaubten Bereich", async () => {
    const status = (base, rawPath) => new Promise((resolve, reject) => {
      const { hostname, port } = new URL(base);
      http.get({ hostname, port, path: rawPath }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on("error", reject);
    });
    assert.equal(await status(pub, "/../admin.html"), 404);
    assert.equal(await status(admin, "/../server.js"), 404);
    assert.equal(await status(admin, "/%2e%2e/server.js"), 404);
    assert.equal(await status(admin, "//["), 404);
  });

  it("Admin-API verlangt eine Anmeldung", async () => {
    assert.equal((await call(admin, "GET", "/api/state")).status, 401);
    assert.equal((await call(admin, "POST", "/api/draw")).status, 401);
    assert.equal((await call(admin, "GET", "/admin")).status, 200);
  });

  it("Teilnehmer-Cookies gelten nicht für die Admin-API", async () => {
    const { me } = await register("Anna");
    const res = await call(admin, "GET", "/api/state", undefined, { Cookie: `${accessCookie}; ${me}` });
    assert.equal(res.status, 401);
  });
});

describe("Zugangspasswort", () => {
  it("ohne Zugang kann man sich nicht anlegen", async () => {
    const reg = await call(pub, "POST", "/api/p/register", { name: "Anna", password: "geheim-1" });
    assert.equal(reg.status, 403);
    assert.equal((await state()).participants.length, 0);
    const status = (await call(pub, "GET", "/api/p/status")).data;
    assert.deepEqual(status, { access: false, loggedIn: false, registrationOpen: true });
  });

  it("Anmelden geht auch ohne Zugang, aber nur mit richtigem Passwort", async () => {
    await register("Anna", { password: "geheim-anna" });
    const wrong = await call(pub, "POST", "/api/p/login", { name: "Anna", password: "falsch-123" });
    assert.equal(wrong.status, 401);
    await wait(1100);
    const ok = await call(pub, "POST", "/api/p/login", { name: "Anna", password: "geheim-anna" });
    assert.equal(ok.status, 200);
    const me = await call(pub, "GET", "/api/p/me", undefined, { Cookie: cookieOf(ok) });
    assert.equal(me.data.name, "Anna");
  });

  it("falsches Zugangspasswort wird abgelehnt und gebremst", async () => {
    const wrong = await call(pub, "POST", "/api/p/access", { password: "falsch" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get("set-cookie"), null);
    // direkt danach ist auch das richtige kurz gesperrt
    assert.equal((await call(pub, "POST", "/api/p/access", { password: ACCESS })).status, 429);
    await wait(1100);
    assert.equal((await call(pub, "POST", "/api/p/access", { password: ACCESS })).status, 200);
  });

  it("gefälschtes Zugangs-Cookie wird nicht akzeptiert", async () => {
    const res = await call(pub, "POST", "/api/p/register",
      { name: "Anna", password: "geheim-1" }, { Cookie: "wichtel_access=" + "0".repeat(64) });
    assert.equal(res.status, 403);
  });

  it("richtiges Zugangspasswort öffnet Anlegen und Anmelden", async () => {
    const status = (await client()("GET", "/api/p/status")).data;
    assert.deepEqual(status, { access: true, loggedIn: false, registrationOpen: true });
  });

  it("Cookies sind HttpOnly und hinter HTTPS zusätzlich Secure", async () => {
    const plain = await call(pub, "POST", "/api/p/access", { password: ACCESS });
    assert.match(plain.headers.get("set-cookie"), /HttpOnly/);
    assert.doesNotMatch(plain.headers.get("set-cookie"), /Secure/);
    const https = await call(pub, "POST", "/api/p/access", { password: ACCESS },
      { "X-Forwarded-Proto": "https" });
    assert.match(https.headers.get("set-cookie"), /Secure/);
  });

  it("unter einem Unterpfad gelten die Cookies nur dort", async () => {
    const at = (prefix) => call(pub, "POST", "/api/p/access", { password: ACCESS },
      prefix === undefined ? {} : { "X-Forwarded-Prefix": prefix });
    assert.match((await at(undefined)).headers.get("set-cookie"), /Path=\/;/);
    assert.match((await at("/wichtel")).headers.get("set-cookie"), /Path=\/wichtel;/);
    // ungültige Werte fallen auf / zurück
    for (const bad of ["wichtel", "/wichtel/", "/a;b", "/../x"]) {
      assert.match((await at(bad)).headers.get("set-cookie"), /Path=\/;/, bad);
    }
  });
});

describe("Anlegen", () => {
  it("legt Person mit Wünschen an und meldet sie gleich an", async () => {
    const { as, data } = await register("Anna", { wishes: ["Buch", " ", "Tee "] });
    assert.equal(data.name, "Anna");
    assert.deepEqual(data.wishes, ["Buch", "Tee"]);
    assert.equal(data.target, null);
    const status = (await as("GET", "/api/p/status")).data;
    assert.equal(status.loggedIn, true);
    const p = await byName("Anna");
    assert.equal(p.hasPassword, true);
    assert.deepEqual(p.wishes, ["Buch", "Tee"]);
  });

  it("Passwort wird nicht im Klartext gespeichert oder ausgegeben", async () => {
    await register("Anna", { password: "mein-geheimes-pw" });
    assert.doesNotMatch(JSON.stringify(await state()), /mein-geheimes-pw|password_hash|scrypt/);
    const db = fs.readFileSync(path.join(dataDir, "wichtel.db"));
    assert.ok(!db.includes("mein-geheimes-pw"));
  });

  it("Namen sind eindeutig, auch bei Groß-/Kleinschreibung und Umlauten", async () => {
    await register("Änne");
    const res = await client()("POST", "/api/p/register", { name: " änne ", password: "geheim-1" });
    assert.equal(res.status, 409);
    assert.match(res.data.error, /melde dich an/);
  });

  it("prüft Name, Passwort und Wünsche", async () => {
    const reg = (body) => client()("POST", "/api/p/register", body);
    assert.equal((await reg({ name: "", password: "geheim-1" })).status, 400);
    assert.equal((await reg({ name: "x".repeat(41), password: "geheim-1" })).status, 400);
    assert.equal((await reg({ name: "Anna", password: "kurz" })).status, 400);
    assert.equal((await reg({ name: "Anna" })).status, 400);
    assert.equal((await reg({ name: "Anna", password: "geheim-1", wishes: ["a", "b", "c", "d"] })).status, 400);
    assert.equal((await reg({ name: "Anna", password: "geheim-1", wishes: ["x".repeat(101)] })).status, 400);
    assert.equal((await state()).participants.length, 0);
  });

  it("ist nach der Auslosung geschlossen", async () => {
    await registerAll("Anna", "Ben");
    assert.equal((await asAdmin("POST", "/api/draw")).status, 200);
    const res = await client()("POST", "/api/p/register", { name: "Cara", password: "geheim-1" });
    assert.equal(res.status, 423);
    assert.equal((await client()("GET", "/api/p/status")).data.registrationOpen, false);
    assert.equal((await state()).participants.length, 2);
  });
});

describe("Anmelden", () => {
  it("mit Name und Passwort, Name ohne Rücksicht auf Groß-/Kleinschreibung", async () => {
    await register("Anna", { password: "geheim-anna", wishes: ["Buch"] });
    const res = await login("  anna ", "geheim-anna");
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.wishes, ["Buch"]);
    const me = cookieOf(res);
    assert.equal((await client(me)("GET", "/api/p/me")).data.name, "Anna");
  });

  it("falsches Passwort oder unbekannter Name ergeben dieselbe Meldung", async () => {
    await register("Anna", { password: "geheim-anna" });
    const wrong = await login("Anna", "falsch-123");
    const unknown = await login("Niemand", "falsch-123");
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.data.error, unknown.data.error);
    assert.equal(wrong.headers.get("set-cookie"), null);
  });

  it("bremst Fehlversuche pro Person, andere bleiben unberührt", async () => {
    await register("Anna", { password: "geheim-anna" });
    await register("Ben", { password: "geheim-ben" });
    const results = await Promise.all(Array.from({ length: 20 }, () => login("Anna", "falsch-123")));
    assert.equal(results.filter((r) => r.status === 401).length, 1);
    assert.equal(results.filter((r) => r.status === 429).length, 19);
    assert.equal((await login("Anna", "geheim-anna")).status, 429);
    assert.equal((await login("Ben", "geheim-ben")).status, 200);
    await wait(1100);
    assert.equal((await login("Anna", "geheim-anna")).status, 200);
  });

  it("ohne Anmeldung keine eigenen Daten", async () => {
    await register("Anna");
    const as = client();
    assert.equal((await as("GET", "/api/p/me")).status, 401);
    assert.equal((await as("PUT", "/api/p/me/wishes", { wishes: ["x"], previous: [] })).status, 401);
    assert.equal((await as("PUT", "/api/p/me/excludes", { excludes: [], previous: [] })).status, 401);
    const fake = client("wichtel_me=" + "a".repeat(64));
    assert.equal((await fake("GET", "/api/p/me")).status, 401);
  });

  it("Abmelden beendet die Sitzung", async () => {
    const { as, me } = await register("Anna");
    const res = await as("POST", "/api/p/logout");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("set-cookie"), /wichtel_me=;.*Max-Age=0/);
    // auch wer das alte Cookie aufgehoben hat, kommt nicht mehr hinein
    assert.equal((await client(me)("GET", "/api/p/me")).status, 401);
  });

  it("mehrere Geräte gleichzeitig angemeldet", async () => {
    const { as, password } = await register("Anna");
    const second = client(cookieOf(await login("Anna", password)));
    assert.equal((await as("GET", "/api/p/me")).status, 200);
    assert.equal((await second("GET", "/api/p/me")).status, 200);
  });
});

describe("Eigene Seite", () => {
  it("Wünsche ändern", async () => {
    const { as } = await register("Anna", { wishes: ["Buch"] });
    const res = await as("PUT", "/api/p/me/wishes", { wishes: ["Buch", "Tee"], previous: ["Buch"] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.wishes, ["Buch", "Tee"]);
    assert.deepEqual((await byName("Anna")).wishes, ["Buch", "Tee"]);
  });

  it("zeigt nur Namen der anderen, keine fremden Wünsche vor der Auslosung", async () => {
    await register("Ben", { wishes: ["Geheimwunsch"] });
    const { as } = await register("Anna");
    const me = (await as("GET", "/api/p/me")).data;
    assert.deepEqual(me.others.map((o) => o.name), ["Ben"]);
    assert.doesNotMatch(JSON.stringify(me), /Geheimwunsch/);
  });

  it("Ausschlüsse setzen, aber nicht alle anderen", async () => {
    const p = await registerAll("Anna", "Ben", "Cara");
    const ok = await p.Anna.as("PUT", "/api/p/me/excludes", { excludes: [p.Ben.id], previous: [] });
    assert.equal(ok.status, 200);
    assert.deepEqual((await byName("Anna")).excludes, [p.Ben.id]);
    const all = await p.Anna.as("PUT", "/api/p/me/excludes", {
      excludes: [p.Ben.id, p.Cara.id], previous: [p.Ben.id],
    });
    assert.equal(all.status, 400);
    const self = await p.Anna.as("PUT", "/api/p/me/excludes", { excludes: [p.Anna.id], previous: [p.Ben.id] });
    assert.equal(self.status, 400);
  });
});

describe("Nach der Auslosung", () => {
  it("jeder sieht seine Ziehung mit deren Wünschen, nur die eigene", async () => {
    const p = await registerAll("Anna", "Ben", "Cara");
    await p.Ben.as("PUT", "/api/p/me/wishes", { wishes: ["Socken"], previous: [] });
    await p.Cara.as("PUT", "/api/p/me/wishes", { wishes: ["Schal"], previous: [] });
    await p.Anna.as("PUT", "/api/p/me/wishes", { wishes: ["Buch"], previous: [] });
    const { assignments } = (await asAdmin("POST", "/api/draw")).data;
    const nameOf = Object.fromEntries(Object.values(p).map((x) => [x.id, x]));
    const wishesOf = { Anna: ["Buch"], Ben: ["Socken"], Cara: ["Schal"] };

    for (const [name, person] of Object.entries(p)) {
      const me = (await person.as("GET", "/api/p/me")).data;
      const targetName = Object.keys(p).find((n) => p[n].id === assignments[person.id]);
      assert.equal(me.target.name, targetName);
      assert.deepEqual(me.target.wishes, wishesOf[targetName]);
      assert.equal(me.locked, true);
      // keine Hinweise auf die anderen Ziehungen
      assert.equal(JSON.stringify(me).includes("assignments"), false);
      assert.ok(nameOf[assignments[person.id]], name);
    }
  });

  it("eigene Wünsche bleiben änderbar, der Schenkende sieht die neuen", async () => {
    const p = await registerAll("Anna", "Ben");
    await asAdmin("POST", "/api/draw");
    // bei zwei Personen beschenken sie sich gegenseitig
    const res = await p.Ben.as("PUT", "/api/p/me/wishes", { wishes: ["Neuer Wunsch"], previous: [] });
    assert.equal(res.status, 200);
    assert.deepEqual((await p.Anna.as("GET", "/api/p/me")).data.target.wishes, ["Neuer Wunsch"]);
  });

  it("Ausschlüsse sind für Teilnehmer gesperrt", async () => {
    const p = await registerAll("Anna", "Ben", "Cara");
    await asAdmin("POST", "/api/draw");
    const res = await p.Anna.as("PUT", "/api/p/me/excludes", { excludes: [p.Ben.id], previous: [] });
    assert.equal(res.status, 423);
  });

  it("Ausschlüsse sind gesperrt, auch wenn während der Übertragung ausgelost wird", async () => {
    const p = await registerAll("Anna", "Ben", "Cara", "Dora");
    const { port } = new URL(pub);
    const body = JSON.stringify({ excludes: [p.Ben.id], previous: [] });
    const status = await new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1", port, method: "PUT", path: "/api/p/me/excludes",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          Cookie: `${accessCookie}; ${p.Anna.me}`,
        },
      }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on("error", reject);
      req.write(body.slice(0, 5));
      setTimeout(async () => {
        await asAdmin("POST", "/api/draw");
        req.end(body.slice(5));
      }, 150);
    });
    assert.equal(status, 423);
    assert.deepEqual((await byName("Anna")).excludes, []);
  });

  it("Anmelden geht weiterhin", async () => {
    const p = await registerAll("Anna", "Ben");
    await asAdmin("POST", "/api/draw");
    const res = await login("Anna", p.Anna.password);
    assert.equal(res.status, 200);
    assert.equal(res.data.target.name, "Ben");
  });
});

describe("Admin-Konsole", () => {
  it("Passwort zurücksetzen: altes ungültig, neues gilt, alle Geräte abgemeldet, Auslosung bleibt", async () => {
    const p = await registerAll("Anna", "Ben");
    await asAdmin("POST", "/api/draw");
    const res = await asAdmin("POST", `/api/participants/${p.Anna.id}/password`);
    assert.equal(res.status, 200);
    const { password } = res.data;
    assert.match(password, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
    assert.equal(Object.keys(res.data.assignments).length, 2);

    assert.equal((await p.Anna.as("GET", "/api/p/me")).status, 401);
    const fresh = await login("Anna", password);
    assert.equal(fresh.status, 200);
    assert.equal(fresh.data.target.name, "Ben");
    assert.equal((await login("Anna", p.Anna.password)).status, 401);
    // andere Personen bleiben angemeldet
    assert.equal((await p.Ben.as("GET", "/api/p/me")).status, 200);
  });

  it("Person für jemanden anlegen liefert ein Passwort zum Weitergeben", async () => {
    const res = await asAdmin("POST", "/api/participants", { name: "Oma" });
    assert.equal(res.status, 200);
    assert.equal(res.data.participants[0].hasPassword, true);
    const log = await login("Oma", res.data.password);
    assert.equal(log.status, 200);
    assert.deepEqual(log.data.wishes, []);
    assert.equal((await asAdmin("POST", "/api/participants", { name: "oma" })).status, 409);
  });

  it("sieht und ändert Wünsche und Ausschlüsse aller", async () => {
    const p = await registerAll("Anna", "Ben", "Cara");
    const w = await asAdmin("PUT", `/api/participants/${p.Anna.id}/wishes`, { wishes: ["Tee"], previous: [] });
    assert.equal(w.status, 200);
    assert.deepEqual((await p.Anna.as("GET", "/api/p/me")).data.wishes, ["Tee"]);
    assert.equal((await exclude(p.Anna.id, [p.Ben.id])).status, 200);
    assert.deepEqual((await p.Anna.as("GET", "/api/p/me")).data.excludes, [p.Ben.id]);
  });

  it("Ausschluss ändern löscht die Auslosung", async () => {
    const p = await registerAll("Anna", "Ben", "Cara");
    await asAdmin("POST", "/api/draw");
    const res = await exclude(p.Anna.id, [p.Ben.id]);
    assert.deepEqual(res.data.assignments, {});
  });

  it("Person entfernen meldet sie ab und löscht die Auslosung", async () => {
    const p = await registerAll("Anna", "Ben", "Cara");
    await asAdmin("POST", "/api/draw");
    const res = await asAdmin("DELETE", `/api/participants/${p.Anna.id}`);
    assert.deepEqual(res.data.assignments, {});
    assert.equal((await p.Anna.as("GET", "/api/p/me")).status, 401);
    assert.equal((await login("Anna", p.Anna.password)).status, 401);
  });

  it("Auslosung löschen öffnet das Anlegen wieder", async () => {
    await registerAll("Anna", "Ben");
    await asAdmin("POST", "/api/draw");
    await asAdmin("DELETE", "/api/draw");
    assert.equal((await client()("GET", "/api/p/status")).data.registrationOpen, true);
  });

  it("Auslosung braucht mindestens 2 Personen", async () => {
    await register("Anna");
    assert.equal((await asAdmin("POST", "/api/draw")).status, 400);
  });
});

describe("Anfragen", () => {
  it("fehlerhafte Eingaben ergeben 400 statt 500", async () => {
    assert.equal((await call(admin, "POST", "/api/login", null)).status, 400);
    assert.equal((await asAdmin("POST", "/api/participants", [])).status, 400);
    assert.equal((await client()("POST", "/api/p/login", [])).status, 400);
    assert.equal((await client()("POST", "/api/p/register", "text")).status, 400);
    assert.equal((await call(admin, "GET", "/%E0%A4%A")).status, 404);
    assert.equal((await client()("DELETE", "/api/p/me")).status, 405);
  });
});

describe("Gleichzeitige Änderungen", () => {
  it("veralteter Stand überschreibt keine Wünsche", async () => {
    const { as, id } = (await registerAll("Anna")).Anna;
    assert.equal((await as("PUT", "/api/p/me/wishes", { wishes: ["Buch"], previous: [] })).status, 200);
    const stale = await asAdmin("PUT", `/api/participants/${id}/wishes`, { wishes: ["Tee"], previous: [] });
    assert.equal(stale.status, 409);
    assert.deepEqual((await byName("Anna")).wishes, ["Buch"]);
  });

  it("veralteter Stand überschreibt keine Ausschlüsse", async () => {
    const p = await registerAll("Anna", "Ben", "Cara");
    assert.equal((await exclude(p.Anna.id, [p.Ben.id])).status, 200);
    const stale = await p.Anna.as("PUT", "/api/p/me/excludes", { excludes: [p.Cara.id], previous: [] });
    assert.equal(stale.status, 409);
  });
});

describe("Auslosung", () => {
  it("hält alle Regeln ein", async () => {
    const p = await registerAll("Anna", "Ben", "Cara", "Dora", "Emil");
    await exclude(p.Anna.id, [p.Ben.id]);
    await exclude(p.Ben.id, [p.Anna.id]);
    for (let i = 0; i < 100; i++) {
      const { assignments, participants } = (await asAdmin("POST", "/api/draw")).data;
      assert.equal(new Set(Object.values(assignments)).size, participants.length);
      for (const q of participants) {
        assert.notEqual(assignments[q.id], q.id);
        assert.ok(!q.excludes.includes(assignments[q.id]));
      }
    }
  });

  it("nennt Personen, die niemanden beschenken dürfen", async () => {
    const p = await registerAll("Anna", "Ben", "Cara");
    await exclude(p.Anna.id, [p.Ben.id, p.Cara.id]);
    const res = await asAdmin("POST", "/api/draw");
    assert.equal(res.status, 422);
    assert.match(res.data.error, /Anna darf niemanden beschenken/);
  });

  it("nennt Personen, die niemand beschenken darf", async () => {
    const p = await registerAll("Anna", "Ben", "Cara");
    await exclude(p.Anna.id, [p.Cara.id]);
    await exclude(p.Ben.id, [p.Cara.id]);
    assert.match((await asAdmin("POST", "/api/draw")).data.error, /Niemand darf Cara beschenken/);
  });

  it("nennt Gruppen mit zu wenigen Möglichkeiten", async () => {
    const p = await registerAll("Anna", "Ben", "Cara", "Dora");
    // Anna und Ben dürfen beide nur Cara beschenken.
    await exclude(p.Anna.id, [p.Ben.id, p.Dora.id]);
    await exclude(p.Ben.id, [p.Anna.id, p.Dora.id]);
    const { error } = (await asAdmin("POST", "/api/draw")).data;
    assert.match(error, /2 Personen \(Anna, Ben\) dürfen zusammen nur 1 beschenken \(Cara\)/);
  });
});

describe("Admin-Login", () => {
  it("bremst parallele Fehlversuche", async () => {
    const results = await Promise.all(Array.from({ length: 50 }, () =>
      call(admin, "POST", "/api/login", { password: "falsch" })));
    assert.equal(results.filter((r) => r.status === 401).length, 1);
    assert.equal(results.filter((r) => r.status === 429).length, 49);
    await wait(1100);
    const ok = await call(admin, "POST", "/api/login", { password: PASSWORD });
    assert.equal(ok.status, 200);
    assert.doesNotMatch(ok.headers.get("set-cookie"), /Secure/);
  });
});

// Steht am Ende, weil der Server neu gestartet wird.
describe("Neustart", () => {
  it("Teilnehmer bleiben angemeldet, Zugang und Daten bleiben erhalten", async () => {
    const p = await registerAll("Anna", "Ben");
    await asAdmin("POST", "/api/draw");
    await stopServer(server);
    ({ child: server, admin, pub } = await startServer());
    adminCookie = cookieOf(await call(admin, "POST", "/api/login", { password: PASSWORD }));

    const me = await p.Anna.as("GET", "/api/p/me");
    assert.equal(me.status, 200);
    assert.equal(me.data.target.name, "Ben");
    assert.equal((await client()("GET", "/api/p/status")).data.access, true);
  });

  it("Zugangspasswort bleibt erhalten", async () => {
    assert.equal((await state()).accessPassword, ACCESS);
  });
});
