// Teilnehmer-Seite. Startseite: links Zugangspasswort -> anlegen, rechts anmelden. Danach eigene Seite.
// Alle Pfade relativ, damit die Seite auch unter einem Unterpfad (z. B. /wichtel/) läuft.
const MAX_WISHES = 3;
const MIN_PASSWORD_LENGTH = 6;

const $ = (id) => document.getElementById(id);
const views = ["start-view", "me-view"];
let me = null;
// Änderungen werden nacheinander gespeichert, damit schnelle Klicks nicht verloren gehen.
let queue = Promise.resolve();

async function api(method, url, body) {
  const options = { method, headers: {} };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || `Fehler ${res.status}`);
    error.status = res.status;
    throw error;
  }
  return data;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function showStatus(id, message) {
  $(id).textContent = message;
  $(id).hidden = !message;
}

function showView(id) {
  for (const v of views) $(v).hidden = v !== id;
  $("logout-btn").hidden = id !== "me-view";
}

const readWishes = (prefix) =>
  Array.from({ length: MAX_WISHES }, (_, i) => $(`${prefix}${i}`).value.trim()).filter(Boolean);

// ---------- Ablauf ----------

// Fragt den Server, wo die Person gerade steht, und zeigt den passenden Schritt.
async function start() {
  try {
    const status = await api("GET", "api/p/status");
    if (status.loggedIn) return enterMe(await api("GET", "api/p/me"));
    $("access-step").hidden = !status.registrationOpen || status.access;
    $("register-step").hidden = !status.registrationOpen || !status.access;
    $("register-closed").hidden = status.registrationOpen;
    showView("start-view");
  } catch (err) {
    showStatus("load-error", err.message);
  }
}

function enterMe(data) {
  me = data;
  showStatus("load-error", "");
  renderWishes();
  renderResult();
  renderExcludes();
  showView("me-view");
}

// Sitzung abgelaufen oder Passwort zurückgesetzt: zurück zum Anfang.
function handleAuthError(err) {
  if (err.status !== 401) return false;
  me = null;
  start();
  return true;
}

$("access-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showStatus("access-error", "");
  try {
    await api("POST", "api/p/access", { password: $("access-password").value });
    $("access-password").value = "";
    await start();
  } catch (err) {
    showStatus("access-error", err.message);
  }
});

$("register-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showStatus("register-error", "");
  const password = $("register-password").value;
  if (password.length < MIN_PASSWORD_LENGTH) {
    return showStatus("register-error", `Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben.`);
  }
  if (password !== $("register-password2").value) {
    return showStatus("register-error", "Die beiden Passwörter stimmen nicht überein.");
  }
  try {
    const data = await api("POST", "api/p/register", {
      name: $("register-name").value,
      wishes: readWishes("register-wish-"),
      password,
    });
    $("register-form").reset();
    enterMe(data);
  } catch (err) {
    if (err.status === 403) return start(); // Zugang abgelaufen
    showStatus("register-error", err.message);
    if (err.status === 423) start(); // inzwischen ausgelost
  }
});

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showStatus("login-error", "");
  try {
    const data = await api("POST", "api/p/login", {
      name: $("login-name").value,
      password: $("login-password").value,
    });
    $("login-form").reset();
    enterMe(data);
  } catch (err) {
    showStatus("login-error", err.message);
  }
});

$("logout-btn").addEventListener("click", async () => {
  await api("POST", "api/p/logout").catch(() => {});
  me = null;
  start();
});

// ---------- Eigene Seite ----------

// Überschreibt die Eingabefelder. Nur nach dem Laden und nach dem Speichern der Wünsche
// aufrufen, sonst gehen noch nicht gespeicherte Eingaben verloren.
function renderWishes() {
  for (let i = 0; i < MAX_WISHES; i++) {
    $(`wish-${i}`).value = me.wishes[i] ?? "";
  }
}

function renderResult() {
  $("greeting").textContent = `Hallo ${me.name}!`;
  $("result-card").hidden = !me.target;
  $("waiting-card").hidden = Boolean(me.target);
  if (me.target) {
    $("target-name").textContent = me.target.name;
    const wishes = me.target.wishes.length ? me.target.wishes : ["Keine Wünsche angegeben."];
    $("target-wishes").replaceChildren(...wishes.map((w) => element("li", w)));
  }
}

function renderExcludes() {
  const list = $("exclude-list");
  if (me.others.length === 0) {
    list.replaceChildren(element("p", "Noch keine anderen Teilnehmer.", "muted"));
  } else {
    list.replaceChildren(...me.others.map((q) => {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = me.excludes.includes(q.id);
      input.disabled = me.locked;
      input.addEventListener("change", () => saveExcludes(q.id, input.checked));

      const label = document.createElement("label");
      label.append(input, " " + q.name);
      return label;
    }));
  }

  showStatus("locked-note", me.locked
    ? "Die Auslosung ist schon erfolgt, Ausschlüsse können nicht mehr geändert werden."
    : "");
}

function saveWishes(event) {
  event.preventDefault();
  const wishes = readWishes("wish-");

  queue = queue.then(async () => {
    try {
      me = await api("PUT", "api/p/me/wishes", { wishes, previous: me.wishes });
      renderWishes();
      renderResult();
      showStatus("wish-status", "Gespeichert.");
    } catch (err) {
      if (handleAuthError(err)) return;
      if (err.status !== 409) return showStatus("wish-status", err.message);
      // Eingaben stehen lassen. Erneutes Speichern überschreibt dann bewusst.
      await reload();
      showStatus("wish-status",
        `Deine Wünsche wurden inzwischen geändert (gespeichert ist: ${me.wishes.join(", ") || "nichts"}). ` +
        "Speichere erneut, um sie mit deiner Eingabe zu überschreiben.");
    }
  });
}

function saveExcludes(otherId, checked) {
  queue = queue.then(async () => {
    const excludes = new Set(me.excludes);
    if (checked) excludes.add(otherId);
    else excludes.delete(otherId);

    try {
      me = await api("PUT", "api/p/me/excludes", {
        excludes: [...excludes],
        previous: me.excludes,
      });
      showStatus("exclude-status", "");
    } catch (err) {
      if (handleAuthError(err)) return;
      await reload();
      showStatus("exclude-status", err.message);
      renderExcludes(); // Häkchen mit dem Serverstand abgleichen
    }
  });
}

// Serverstand neu holen, ohne die Wunschfelder anzufassen.
async function reload() {
  try {
    me = await api("GET", "api/p/me");
    renderResult();
    renderExcludes();
  } catch (err) {
    if (!handleAuthError(err)) showStatus("load-error", err.message);
  }
}

$("wish-form").addEventListener("submit", saveWishes);
$("wish-form").addEventListener("input", () => showStatus("wish-status", ""));
// Beim Zurückkehren zur Seite Ziehung und Sperre aktualisieren.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && me) queue = queue.then(reload);
});

start();
