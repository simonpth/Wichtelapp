const MAX_WISHES = 3;

// Der Token steht am Ende des Pfads: /me/<token>
const token = location.pathname.split("/").filter(Boolean).pop();

const $ = (id) => document.getElementById(id);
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

// Überschreibt die Eingabefelder. Nur nach dem Laden und nach dem Speichern der Wünsche
// aufrufen, sonst gehen noch nicht gespeicherte Eingaben verloren.
function renderWishes() {
  for (let i = 0; i < MAX_WISHES; i++) {
    $(`wish-${i}`).value = me.wishes[i] ?? "";
  }
}

function renderResult() {
  $("greeting").textContent = `Hallo ${me.name}!`;

  // Ziehung (nur wenn die Auslosung schon gelaufen ist)
  $("result-card").hidden = !me.target;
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
  const wishes = Array.from({ length: MAX_WISHES }, (_, i) => $(`wish-${i}`).value.trim())
    .filter(Boolean);

  queue = queue.then(async () => {
    try {
      me = await api("PUT", `/api/me/${token}/wishes`, { wishes, previous: me.wishes });
      renderWishes();
      renderResult();
      showStatus("wish-status", "Gespeichert.");
    } catch (err) {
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
      me = await api("PUT", `/api/me/${token}/excludes`, {
        excludes: [...excludes],
        previous: me.excludes,
      });
      showStatus("exclude-status", "");
    } catch (err) {
      await reload();
      showStatus("exclude-status", err.message);
      renderExcludes(); // Häkchen mit dem Serverstand abgleichen
    }
  });
}

// Serverstand neu holen, ohne die Wunschfelder anzufassen.
async function reload() {
  try {
    me = await api("GET", `/api/me/${token}`);
    renderResult();
    renderExcludes();
  } catch (err) {
    showStatus("load-error", err.message);
  }
}

async function load() {
  try {
    me = await api("GET", `/api/me/${token}`);
    renderWishes();
    renderResult();
    renderExcludes();
    $("content").hidden = false;
  } catch (err) {
    showStatus("load-error", err.message);
  }
}

$("wish-form").addEventListener("submit", saveWishes);
$("wish-form").addEventListener("input", () => showStatus("wish-status", ""));
// Beim Zurückkehren zur Seite Ziehung und Sperre aktualisieren.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && me) queue = queue.then(reload);
});
load();
