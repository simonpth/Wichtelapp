const MAX_WISHES = 3;

// ---------- DOM ----------

const $ = (id) => document.getElementById(id);
const loginSection = $("login-section");
const loginForm = $("login-form");
const loginError = $("login-error");
const adminSection = $("admin-section");
const logoutBtn = $("logout-btn");
const addForm = $("add-form");
const newName = $("new-name");
const addError = $("add-error");
const globalError = $("global-error");
const tbody = $("participant-rows");
const overviewBody = $("overview-rows");
const emptyHint = $("empty-hint");
const statusText = $("status");
const drawBtn = $("draw-btn");
const clearBtn = $("clear-btn");
const revealBtn = $("reveal-btn");
const overviewTable = $("overview-table");
const resultHeading = $("result-heading");
const publicUrlText = $("public-url-text");
const publicUrlLink = $("public-url");
const accessForm = $("access-form");
const accessInput = $("access-password");
const accessMissing = $("access-missing");
const accessStatus = $("access-status");

// ---------- State ----------

// Vom Server geliefert: { participants: [{id,name,wishes,excludes,hasPassword}], assignments: {giverId: receiverId},
//                        publicUrl, accessPassword }
const emptyState = () => ({ participants: [], assignments: {}, publicUrl: "", accessPassword: null });
let state = emptyState();
let revealed = false; // Ziehungen erst auf Klick zeigen (falls die Admin-Person selbst mitwichtelt)
let rows = new Map(); // id -> { wishInputs, boxes, resultCell, passwordNote, element }
let rowSignature = "";
let queue = Promise.resolve(); // Aktionen nacheinander ausführen
const REFRESH_MS = 15000;

// ---------- Helpers ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, value);
  }
  for (const child of children) {
    if (child != null) node.append(child);
  }
  return node;
}

function padWishes(wishes) {
  return Array.from({ length: MAX_WISHES }, (_, i) => wishes[i] ?? "");
}

function findParticipant(id) {
  return state.participants.find((p) => p.id === id);
}

function nameOf(id) {
  return findParticipant(id)?.name ?? "?";
}

function showGlobalError(message) {
  globalError.textContent = message;
  globalError.hidden = !message;
}

// Gemeinsame Fetch-Hilfe: JSON senden, Fehler als Exception werfen.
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

// Führt Aktionen nacheinander aus und zeigt Fehler zentral an.
function run(action, { background = false } = {}) {
  queue = queue.then(async () => {
    if (adminSection.hidden) return;
    if (!background) showGlobalError("");
    try {
      await action();
    } catch (err) {
      if (err.status === 401) return showLogin("Sitzung abgelaufen. Bitte neu anmelden.");
      if (!background) showGlobalError(err.message);
      if (err.status === 409 || err.status === 404) await refresh().catch(() => {});
      else render(); // z. B. Häkchen zurücksetzen
    }
  });
  return queue;
}

function applyState(newState) {
  state = newState;
  state.participants.sort((a, b) => a.name.localeCompare(b.name, "de"));
  render();
}

async function refresh() {
  applyState(await api("GET", "/api/state"));
}

const hasDraw = () => Object.keys(state.assignments).length > 0;

// Rückfrage, bevor eine Änderung die vorhandene Auslosung löscht.
function confirmDrawLoss() {
  return !hasDraw() || confirm(
    "Achtung: Diese Änderung löscht die vorhandene Auslosung. " +
    "Nach einer neuen Auslosung ziehen alle neu. Trotzdem fortfahren?"
  );
}

// ---------- Rendering ----------

function render() {
  emptyHint.hidden = state.participants.length > 0;
  publicUrlText.hidden = !state.publicUrl;
  publicUrlLink.href = state.publicUrl || "#";
  publicUrlLink.textContent = state.publicUrl;
  renderAccess();

  // Zeilen nur neu aufbauen, wenn sich die Teilnehmerliste ändert. Sonst werden sie
  // aktualisiert, damit Cursor und ungespeicherte Eingaben erhalten bleiben.
  const signature = JSON.stringify(state.participants.map((p) => [p.id, p.name]));
  if (signature !== rowSignature) {
    rowSignature = signature;
    rows = new Map(state.participants.map((p) => [p.id, buildRow(p)]));
    tbody.replaceChildren(...[...rows.values()].map((row) => row.element));
  }
  state.participants.forEach(updateRow);

  const count = Object.keys(state.assignments).length;
  if (!count) revealed = false;
  statusText.textContent = count
    ? `Auslosung vorhanden (${count} Zuordnungen).`
    : "Noch keine Auslosung.";
  clearBtn.disabled = count === 0;
  revealBtn.disabled = count === 0;
  revealBtn.textContent = revealed ? "Ergebnisse verbergen" : "Ergebnisse anzeigen";
  resultHeading.hidden = !revealed;
  overviewTable.hidden = !revealed;
  renderOverview();
}

// Wie bei den Wünschen: eine laufende Eingabe nicht durch das automatische Neuladen überschreiben.
function renderAccess() {
  const saved = state.accessPassword ?? "";
  accessMissing.hidden = Boolean(state.accessPassword);
  if (accessInput.value === (accessInput.dataset.saved ?? "")) accessInput.value = saved;
  accessInput.dataset.saved = saved;
}

function buildRow(p) {
  const wishInputs = Array.from({ length: MAX_WISHES }, (_, i) => {
    const input = el("input", {
      class: "wish-input",
      type: "text",
      maxlength: "100",
      placeholder: `Wunsch ${i + 1}`,
      "aria-label": `${p.name}, Wunsch ${i + 1}`,
    });
    input.dataset.saved = "";
    input.addEventListener("change", () => run(() => saveWishes(p.id, i, input)));
    return input;
  });

  const boxes = new Map();
  const labels = state.participants
    .filter((q) => q.id !== p.id)
    .map((q) => {
      const box = el("input", {
        type: "checkbox",
        onchange: (e) => {
          const { checked } = e.target;
          run(() => toggleExclusion(p.id, q.id, checked));
        },
      });
      boxes.set(q.id, box);
      return el("label", {}, box, " " + q.name);
    });

  const resultCell = el("td");
  const passwordNote = el("div", { class: "password-note", text: "kein Passwort" });
  const button = (text, onclick) =>
    el("button", { type: "button", class: "secondary small", text, onclick });

  const element = el(
    "tr",
    {},
    el("td", {}, el("strong", { text: p.name }), passwordNote),
    el("td", {}, ...wishInputs),
    el(
      "td",
      {},
      labels.length
        ? el("div", { class: "exclude-list" }, ...labels)
        : el("span", { class: "muted", text: "–" })
    ),
    resultCell,
    el(
      "td",
      {},
      el(
        "div",
        { class: "actions" },
        button("Passwort zurücksetzen", () => run(() => resetPassword(p.id))),
        button("Entfernen", () => run(() => removeParticipant(p.id)))
      )
    )
  );

  return { element, wishInputs, boxes, resultCell, passwordNote };
}

function updateRow(p) {
  const row = rows.get(p.id);
  padWishes(p.wishes).forEach((value, i) => {
    const input = row.wishInputs[i];
    if (input.value !== input.dataset.saved) return; // ungespeicherte Eingabe behalten
    input.dataset.saved = value;
    if (input.value !== value) input.value = value;
  });
  for (const [id, box] of row.boxes) box.checked = p.excludes.includes(id);
  row.passwordNote.hidden = p.hasPassword;

  const receiverId = state.assignments[p.id];
  row.resultCell.textContent = receiverId ? nameOf(receiverId) : "–";
  row.resultCell.hidden = !revealed;
}

function renderOverview() {
  const entries = (revealed ? Object.entries(state.assignments) : [])
    .map(([giverId, receiverId]) => ({
      giver: nameOf(giverId),
      receiver: findParticipant(receiverId),
    }))
    .sort((a, b) => a.giver.localeCompare(b.giver, "de"));

  overviewBody.replaceChildren(
    ...entries.map(({ giver, receiver }) => {
      const wishes = receiver?.wishes ?? [];
      return el(
        "tr",
        {},
        el("td", { text: giver }),
        el("td", {}, el("strong", { text: receiver?.name ?? "?" })),
        el("td", { text: wishes.length ? wishes.join(" · ") : "–" })
      );
    })
  );
}

// ---------- Aktionen ----------

// "entered" ist der Feldinhalt beim Absenden. Die Aktion läuft ggf. erst später.
async function addParticipant(entered) {
  addError.hidden = true;
  const name = entered.trim();
  if (!name) {
    addError.textContent = "Bitte einen Namen eingeben.";
    addError.hidden = false;
    return;
  }
  if (!confirmDrawLoss()) return;
  try {
    const { password, ...newState } = await api("POST", "/api/participants", { name });
    applyState(newState);
    // Inzwischen neu Getipptes stehen lassen.
    if (newName.value === entered) newName.value = "";
    showPassword(name, password);
  } catch (err) {
    if (err.status === 401) throw err;
    addError.textContent = err.message;
    addError.hidden = false;
  }
}

// Das Passwort wird nur dieses eine Mal angezeigt (im Eingabefeld, damit man es kopieren kann).
function showPassword(name, password) {
  prompt(`Passwort für „${name}“. Bitte kopieren und der Person geben, es wird nur jetzt angezeigt:`, password);
}

async function resetPassword(id) {
  const name = nameOf(id);
  if (!confirm(`Passwort von „${name}“ zurücksetzen? Das bisherige Passwort funktioniert dann nicht mehr. Wünsche und Auslosung bleiben erhalten.`)) return;
  const { password, ...newState } = await api("POST", `/api/participants/${id}/password`);
  applyState(newState);
  showPassword(name, password);
}

async function removeParticipant(id) {
  const warning = hasDraw() ? " Die vorhandene Auslosung wird dabei gelöscht." : "";
  if (!confirm(`„${nameOf(id)}“ wirklich entfernen? Wünsche und Ausschlüsse dieser Person gehen verloren.${warning}`)) return;
  applyState(await api("DELETE", `/api/participants/${id}`));
}

async function saveWishes(id, index, input) {
  const p = findParticipant(id);
  if (!p) return;
  const entered = input.value;
  const next = padWishes(p.wishes);
  next[index] = entered.trim();
  try {
    const newState = await api("PUT", `/api/participants/${id}/wishes`, {
      wishes: next.filter(Boolean),
      previous: p.wishes,
    });
    if (input.value === entered) input.dataset.saved = entered; // gilt als gespeichert
    applyState(newState);
  } catch (err) {
    if (err.status === 409) input.value = input.dataset.saved; // Serverstand anzeigen
    throw err;
  }
}

async function toggleExclusion(giverId, receiverId, checked) {
  const giver = findParticipant(giverId);
  if (!giver) return;
  if (!confirmDrawLoss()) return render();
  const excludes = new Set(giver.excludes);
  if (checked) excludes.add(receiverId);
  else excludes.delete(receiverId);
  applyState(await api("PUT", `/api/participants/${giverId}/excludes`, {
    excludes: [...excludes],
    previous: giver.excludes,
  }));
}

async function saveAccessPassword(entered) {
  accessStatus.hidden = true;
  const password = entered.trim();
  if (password === (state.accessPassword ?? "")) return;
  if (state.accessPassword && !confirm(
    "Zugangspasswort ändern? Wer noch nicht angemeldet ist, braucht dann das neue Passwort."
  )) return;
  applyState(await api("PUT", "/api/access-password", { password }));
  accessStatus.textContent = "Gespeichert. Gib das neue Zugangspasswort an alle weiter.";
  accessStatus.hidden = false;
}

async function draw() {
  if (hasDraw() && !confirm("Es gibt bereits eine Auslosung. Neu auslosen?")) return;
  revealed = false;
  applyState(await api("POST", "/api/draw"));
}

async function clearDrawAction() {
  if (!confirm("Auslosung wirklich löschen?")) return;
  applyState(await api("DELETE", "/api/draw"));
}

// ---------- Login / Session ----------

function showLogin(message = "") {
  loginSection.hidden = false;
  adminSection.hidden = true;
  logoutBtn.hidden = true;
  state = emptyState();
  revealed = false;
  rowSignature = "";
  rows = new Map();
  tbody.replaceChildren();
  accessInput.value = "";
  accessInput.dataset.saved = "";
  accessStatus.hidden = true;
  overviewBody.replaceChildren();
  loginError.textContent = message;
  loginError.hidden = !message;
}

async function enterAdmin() {
  const session = await api("GET", "/api/session");
  if (!session.authenticated) return showLogin();

  loginSection.hidden = true;
  adminSection.hidden = false;
  logoutBtn.hidden = false;
  await run(refresh);
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.hidden = true;
  const password = $("login-password").value;
  try {
    await api("POST", "/api/login", { password });
    $("login-password").value = "";
    await enterAdmin();
  } catch (err) {
    loginError.textContent = err.message;
    loginError.hidden = false;
  }
});

logoutBtn.addEventListener("click", async () => {
  await api("POST", "/api/logout").catch(() => {});
  showLogin();
});

// ---------- Events ----------

addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const entered = newName.value;
  run(() => addParticipant(entered));
});
accessForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const entered = accessInput.value;
  run(() => saveAccessPassword(entered));
});
drawBtn.addEventListener("click", () => run(draw));
clearBtn.addEventListener("click", () => run(clearDrawAction));
revealBtn.addEventListener("click", () => {
  revealed = !revealed;
  render();
});

// Eingaben der Teilnehmer regelmäßig nachladen.
const refreshQuietly = () => {
  if (!document.hidden) run(refresh, { background: true });
};
setInterval(refreshQuietly, REFRESH_MS);
window.addEventListener("focus", refreshQuietly);

// ---------- Start ----------

enterAdmin().catch((err) => showLogin(err.message));
