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

let child, dataDir, admin, pub, cookie;

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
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

const asAdmin = (method, url, body) => call(admin, method, url, body, { Cookie: cookie });
const state = async () => (await asAdmin("GET", "/api/state")).data;
const byName = async (name) => (await state()).participants.find((p) => p.name === name);

async function add(...names) {
  for (const name of names) {
    assert.equal((await asAdmin("POST", "/api/participants", { name })).status, 200);
  }
  return Object.fromEntries((await state()).participants.map((p) => [p.name, p]));
}

const exclude = (giver, ids, previous = []) =>
  asAdmin("PUT", `/api/participants/${giver.id}/excludes`, { excludes: ids, previous });

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wichtel-test-"));
  const [port, publicPort] = [await freePort(), await freePort()];
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      PUBLIC_PORT: String(publicPort),
      ADMIN_HOST: "127.0.0.1",
      ADMIN_PASSWORD: PASSWORD,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  await new Promise((resolve, reject) => {
    child.on("exit", (code) => reject(new Error(`Server beendet (${code})`)));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("Admin-Konsole") && output.includes("Teilnehmer-Seiten")) resolve();
    });
  });
  admin = `http://127.0.0.1:${port}`;
  pub = `http://127.0.0.1:${publicPort}`;
  const login = await call(admin, "POST", "/api/login", { password: PASSWORD });
  cookie = login.headers.get("set-cookie").split(";")[0];
});

after(() => {
  child.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const p of (await state()).participants) {
    await asAdmin("DELETE", `/api/participants/${p.id}`);
  }
});

describe("Trennung der Ports", () => {
  it("öffentlicher Port liefert nur die Teilnehmer-Seiten", async () => {
    const { Anna } = await add("Anna");
    for (const url of ["/", `/me/${Anna.token}`, "/me.js", "/styles.css", `/api/me/${Anna.token}`]) {
      assert.equal((await call(pub, "GET", url)).status, 200, url);
    }
    const blocked = [
      "/admin", "/admin.html", "/admin.js", "/api/state", "/api/session",
      "/me.html", "/me/..%2Fadmin.html", "/api/me/..%2Fstate",
    ];
    for (const url of blocked) {
      // auch mit gültiger Admin-Sitzung nicht erreichbar
      assert.equal((await call(pub, "GET", url, undefined, { Cookie: cookie })).status, 404, url);
    }
    assert.equal((await call(pub, "POST", "/api/login", { password: PASSWORD })).status, 404);
  });

  it("Pfade mit .. verlassen auch roh gesendet nicht den erlaubten Bereich", async () => {
    const status = (base, rawPath) => new Promise((resolve, reject) => {
      const { hostname, port } = new URL(base);
      http.get({ hostname, port, path: rawPath }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on("error", reject);
    });
    assert.equal(await status(pub, "/me/../admin.html"), 404);
    assert.equal(await status(admin, "/../server.js"), 404);
    assert.equal(await status(admin, "/%2e%2e/server.js"), 404);
    assert.equal(await status(admin, "//["), 404);
  });

  it("Admin-API verlangt eine Anmeldung", async () => {
    assert.equal((await call(admin, "GET", "/api/state")).status, 401);
    assert.equal((await call(admin, "GET", "/admin")).status, 200);
    assert.equal((await call(admin, "GET", "/")).status, 200);
  });
});

describe("Anfragen", () => {
  it("fehlerhafte Eingaben ergeben 400 statt 500", async () => {
    assert.equal((await call(admin, "POST", "/api/login", null)).status, 400);
    assert.equal((await asAdmin("POST", "/api/participants", [])).status, 400);
    assert.equal((await call(admin, "GET", "/%E0%A4%A")).status, 404);
  });

  it("Namen sind auch mit Umlauten eindeutig", async () => {
    await add("Änne");
    assert.equal((await asAdmin("POST", "/api/participants", { name: "änne" })).status, 409);
  });
});

describe("Gleichzeitige Änderungen", () => {
  it("veralteter Stand überschreibt keine Wünsche", async () => {
    const { Anna } = await add("Anna");
    const url = `/api/me/${Anna.token}/wishes`;
    assert.equal((await call(pub, "PUT", url, { wishes: ["Buch"], previous: [] })).status, 200);
    const stale = await asAdmin("PUT", `/api/participants/${Anna.id}/wishes`, {
      wishes: ["Tee"], previous: [],
    });
    assert.equal(stale.status, 409);
    assert.deepEqual((await byName("Anna")).wishes, ["Buch"]);
  });

  it("veralteter Stand überschreibt keine Ausschlüsse", async () => {
    const { Anna, Ben, Cara } = await add("Anna", "Ben", "Cara");
    assert.equal((await exclude(Anna, [Ben.id])).status, 200);
    const stale = await call(pub, "PUT", `/api/me/${Anna.token}/excludes`, {
      excludes: [Cara.id], previous: [],
    });
    assert.equal(stale.status, 409);
  });

  it("Ausschlüsse sind gesperrt, auch wenn während der Übertragung ausgelost wird", async () => {
    const { Anna, Ben } = await add("Anna", "Ben", "Cara", "Dora");
    const { port } = new URL(pub);
    const body = JSON.stringify({ excludes: [Ben.id], previous: [] });
    const status = await new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1", port, method: "PUT", path: `/api/me/${Anna.token}/excludes`,
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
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
});

describe("Teilnehmer", () => {
  it("können nicht alle anderen ausschließen", async () => {
    const { Anna, Ben, Cara } = await add("Anna", "Ben", "Cara");
    const res = await call(pub, "PUT", `/api/me/${Anna.token}/excludes`, {
      excludes: [Ben.id, Cara.id], previous: [],
    });
    assert.equal(res.status, 400);
  });

  it("neuer Link macht den alten ungültig und behält die Auslosung", async () => {
    const { Anna } = await add("Anna", "Ben");
    await asAdmin("POST", "/api/draw");
    const res = await asAdmin("POST", `/api/participants/${Anna.id}/token`);
    assert.equal(Object.keys(res.data.assignments).length, 2);
    const fresh = res.data.participants.find((p) => p.id === Anna.id).token;
    assert.notEqual(fresh, Anna.token);
    assert.equal((await call(pub, "GET", `/api/me/${Anna.token}`)).status, 404);
    assert.equal((await call(pub, "GET", `/api/me/${fresh}`)).data.target.name, "Ben");
  });
});

describe("Auslosung", () => {
  it("hält alle Regeln ein", async () => {
    const { Anna, Ben } = await add("Anna", "Ben", "Cara", "Dora", "Emil");
    await exclude(Anna, [Ben.id]);
    await exclude(Ben, [Anna.id]);
    for (let i = 0; i < 100; i++) {
      const { assignments, participants } = (await asAdmin("POST", "/api/draw")).data;
      assert.equal(new Set(Object.values(assignments)).size, participants.length);
      for (const p of participants) {
        assert.notEqual(assignments[p.id], p.id);
        assert.ok(!p.excludes.includes(assignments[p.id]));
      }
    }
  });

  it("nennt Personen, die niemanden beschenken dürfen", async () => {
    const { Anna, Ben, Cara } = await add("Anna", "Ben", "Cara");
    await exclude(Anna, [Ben.id, Cara.id]);
    const res = await asAdmin("POST", "/api/draw");
    assert.equal(res.status, 422);
    assert.match(res.data.error, /Anna darf niemanden beschenken/);
  });

  it("nennt Personen, die niemand beschenken darf", async () => {
    const { Anna, Ben, Cara } = await add("Anna", "Ben", "Cara");
    await exclude(Anna, [Cara.id]);
    await exclude(Ben, [Cara.id]);
    assert.match((await asAdmin("POST", "/api/draw")).data.error, /Niemand darf Cara beschenken/);
  });

  it("nennt Gruppen mit zu wenigen Möglichkeiten", async () => {
    const p = await add("Anna", "Ben", "Cara", "Dora");
    // Anna und Ben dürfen beide nur Cara beschenken.
    await exclude(p.Anna, [p.Ben.id, p.Dora.id]);
    await exclude(p.Ben, [p.Anna.id, p.Dora.id]);
    const { error } = (await asAdmin("POST", "/api/draw")).data;
    assert.match(error, /2 Personen \(Anna, Ben\) dürfen zusammen nur 1 beschenken \(Cara\)/);
  });
});

// Steht am Ende, weil danach die Anmeldung kurz gesperrt ist.
describe("Login", () => {
  it("bremst parallele Fehlversuche", async () => {
    const results = await Promise.all(Array.from({ length: 50 }, () =>
      call(admin, "POST", "/api/login", { password: "falsch" })));
    assert.equal(results.filter((r) => r.status === 401).length, 1);
    assert.equal(results.filter((r) => r.status === 429).length, 49);
    await new Promise((r) => setTimeout(r, 1100));
    const ok = await call(admin, "POST", "/api/login", { password: PASSWORD });
    assert.equal(ok.status, 200);
    assert.doesNotMatch(ok.headers.get("set-cookie"), /Secure/);
  });
});
