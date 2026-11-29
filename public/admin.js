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

// ---------- State ----------

// Vom Server geliefert: { participants: [{id,name,wishes,excludes}], assignments: {giverId: receiverId} }
let state = { participants: [], assignments: {} };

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

// Führt eine Aktion aus und zeigt Fehler zentral an.
async function run(action) {
  showGlobalError("");
  try {
    await action();
  } catch (err) {
    if (err.status === 401) return showLogin("Sitzung abgelaufen. Bitte neu anmelden.");
    showGlobalError(err.message);
  }
}

function applyState(newState) {
  state = newState;
  state.participants.sort((a, b) => a.name.localeCompare(b.name, "de"));
  render();
}

// ---------- Rendering ----------

function render() {
  emptyHint.hidden = state.participants.length > 0;
  tbody.replaceChildren(...state.participants.map(renderRow));
  renderOverview();

  const count = Object.keys(state.assignments).length;
  statusText.textContent = count
    ? `Auslosung vorhanden (${count} Zuordnungen).`
    : "Noch keine Auslosung.";
  clearBtn.disabled = count === 0;
}

function renderRow(p) {
  const wishInputs = padWishes(p.wishes).map((value, i) =>
    el("input", {
      class: "wish-input",
      type: "text",
      maxlength: "100",
      placeholder: `Wunsch ${i + 1}`,
      value,
      "aria-label": `${p.name}, Wunsch ${i + 1}`,
      onchange: (e) => run(() => saveWishes(p, i, e.target.value)),
    })
  );

  const others = state.participants.filter((q) => q.id !== p.id);
  const excludeBoxes = others.map((q) =>
    el(
      "label",
      {},
      el("input", {
        type: "checkbox",
        checked: p.excludes.includes(q.id),
        onchange: (e) => run(() => toggleExclusion(p, q, e.target.checked)),
      }),
      " " + q.name
    )
  );

  const receiverId = state.assignments[p.id];

  return el(
    "tr",
    {},
    el("td", {}, el("strong", { text: p.name })),
    el("td", {}, ...wishInputs),
    el(
      "td",
      {},
      excludeBoxes.length
        ? el("div", { class: "exclude-list" }, ...excludeBoxes)
        : el("span", { class: "muted", text: "–" })
    ),
    el("td", { text: receiverId ? nameOf(receiverId) : "–" }),
    el("td", {}, el("button", {
      type: "button",
      class: "secondary small",
      text: "Entfernen",
      onclick: () => run(() => removeParticipant(p)),
    }))
  );
}

function renderOverview() {
  const rows = Object.entries(state.assignments)
    .map(([giverId, receiverId]) => ({
      giver: nameOf(giverId),
      receiver: findParticipant(receiverId),
    }))
    .sort((a, b) => a.giver.localeCompare(b.giver, "de"));

  overviewBody.replaceChildren(
    ...rows.map(({ giver, receiver }) => {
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

async function addParticipant() {
  addError.hidden = true;
  const name = newName.value.trim();
  if (!name) {
    addError.textContent = "Bitte einen Namen eingeben.";
    addError.hidden = false;
    return;
  }
  try {
    applyState(await api("POST", "/api/participants", { name }));
    newName.value = "";
  } catch (err) {
    addError.textContent = err.message;
    addError.hidden = false;
  }
}

async function removeParticipant(p) {
  if (!confirm(`„${p.name}“ wirklich entfernen? Wünsche und Ausschlüsse dieser Person gehen verloren.`)) return;
  applyState(await api("DELETE", `/api/participants/${p.id}`));
}

async function saveWishes(p, index, value) {
  const next = padWishes(p.wishes);
  next[index] = value.trim();
  applyState(await api("PUT", `/api/participants/${p.id}/wishes`, {
    wishes: next.filter(Boolean),
  }));
}

async function toggleExclusion(giver, receiver, checked) {
  const excludes = new Set(giver.excludes);
  if (checked) excludes.add(receiver.id);
  else excludes.delete(receiver.id);
  applyState(await api("PUT", `/api/participants/${giver.id}/excludes`, {
    excludes: [...excludes],
  }));
}

async function draw() {
  if (Object.keys(state.assignments).length &&
      !confirm("Es gibt bereits eine Auslosung. Neu auslosen?")) {
    return;
  }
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
  loginError.textContent = message;
  loginError.hidden = !message;
}

async function enterAdmin() {
  const session = await api("GET", "/api/session");
  if (!session.authenticated) return showLogin();

  loginSection.hidden = true;
  adminSection.hidden = false;
  logoutBtn.hidden = false;
  await run(async () => applyState(await api("GET", "/api/state")));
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
  state = { participants: [], assignments: {} };
  showLogin();
});

// ---------- Events ----------

addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  addParticipant();
});
drawBtn.addEventListener("click", () => run(draw));
clearBtn.addEventListener("click", () => run(clearDrawAction));

// ---------- Start ----------

enterAdmin().catch((err) => showLogin(err.message));
