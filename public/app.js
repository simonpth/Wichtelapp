(() => {
  "use strict";

  const STORAGE_KEY = "wichtel-app-v1";
  const MAX_WISHES = 3;
  const MIN_PARTICIPANTS = 2;

  // ---------- State ----------

  /**
   * state = {
   *   participants: [{ id, name, wishes: [string x3], excludes: [id, ...] }],
   *   result: null | { assignments: { giverId: receiverId } }
   * }
   */
  let state = load();

  // ---------- DOM ----------

  const $ = (id) => document.getElementById(id);
  const addForm = $("add-form");
  const newName = $("new-name");
  const formError = $("form-error");
  const list = $("participant-list");
  const emptyHint = $("empty-hint");
  const drawBtn = $("draw-btn");
  const drawError = $("draw-error");
  const resetBtn = $("reset-btn");
  const resultSection = $("result-section");
  const whoSelect = $("who-select");
  const showBtn = $("show-btn");
  const reveal = $("reveal");

  // ---------- Helpers ----------

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "text") node.textContent = value;
      else node.setAttribute(key, value);
    }
    for (const child of children) {
      if (child == null) continue;
      node.append(child);
    }
    return node;
  }

  function randomInt(n) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % n;
  }

  function shuffle(array) {
    const a = [...array];
    for (let i = a.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function newId() {
    return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + randomInt(1e9);
  }

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.participants)) return parsed;
      }
    } catch (_) {
      /* ignore broken data, start fresh */
    }
    return { participants: [], result: null };
  }

  function findParticipant(id) {
    return state.participants.find((p) => p.id === id);
  }

  function invalidateResult() {
    state.result = null;
    reveal.hidden = true;
    reveal.replaceChildren();
    drawError.hidden = true;
  }

  // ---------- Auslosung ----------

  /**
   * Perfect matching between givers and receivers (bipartite), using Kuhn's
   * augmenting-path algorithm on randomized adjacency lists. Returns
   * { giverId: receiverId } or null if no valid assignment exists.
   * Guarantees: nobody draws themselves, no excluded person is drawn,
   * everybody gives and receives exactly once.
   */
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

    const assignments = {};
    for (const [receiverId, giverId] of giverOfReceiver) {
      assignments[giverId] = receiverId;
    }
    return assignments;
  }

  // ---------- Rendering ----------

  function renderParticipants() {
    emptyHint.hidden = state.participants.length > 0;

    list.replaceChildren(...state.participants.map(renderParticipant));
  }

  function renderParticipant(p) {
    const others = state.participants.filter((q) => q.id !== p.id);

    const wishInputs = p.wishes.map((value, i) =>
      el("input", {
        class: "wish-input",
        type: "text",
        maxlength: "100",
        placeholder: `Wunsch ${i + 1}`,
        value,
        "aria-label": `${p.name}, Wunsch ${i + 1}`,
        oninput: (e) => {
          p.wishes[i] = e.target.value;
          save();
        },
      })
    );

    const excludeBoxes = others.length
      ? others.map((q) =>
          el(
            "label",
            {},
            el("input", {
              type: "checkbox",
              checked: p.excludes.includes(q.id) ? "checked" : null,
              onchange: (e) => {
                if (e.target.checked) {
                  if (!p.excludes.includes(q.id)) p.excludes.push(q.id);
                } else {
                  p.excludes = p.excludes.filter((x) => x !== q.id);
                }
                invalidateResult();
                renderResult();
                save();
              },
            }),
            " " + q.name
          )
        )
      : [el("p", { class: "muted", text: "Füge weitere Teilnehmer hinzu, um Ausschlüsse festzulegen." })];

    return el(
      "li",
      { class: "participant" },
      el(
        "div",
        { class: "participant-head" },
        el("h3", { text: p.name }),
        el("button", {
          type: "button",
          class: "secondary small",
          text: "Entfernen",
          onclick: () => removeParticipant(p.id),
        })
      ),
      el(
        "fieldset",
        {},
        el("legend", { text: `Wünsche (max. ${MAX_WISHES})` }),
        ...wishInputs
      ),
      el(
        "fieldset",
        {},
        el("legend", { text: "Darf nicht beschenken" }),
        el("div", { class: "exclude-list" }, ...excludeBoxes)
      )
    );
  }

  function renderResult() {
    const ready = state.result && state.participants.length >= MIN_PARTICIPANTS;
    resultSection.hidden = !ready;
    if (!ready) return;

    const previous = whoSelect.value;
    whoSelect.replaceChildren(
      el("option", { value: "", text: "– Name auswählen –" }),
      ...state.participants
        .filter((p) => state.result.assignments[p.id])
        .map((p) => el("option", { value: p.id, text: p.name }))
    );
    if ([...whoSelect.options].some((o) => o.value === previous)) {
      whoSelect.value = previous;
    }
  }

  function showResultFor(giverId) {
    const giver = findParticipant(giverId);
    const receiverId = state.result && state.result.assignments[giverId];
    const receiver = receiverId && findParticipant(receiverId);

    if (!giver || !receiver) {
      reveal.hidden = true;
      return;
    }

    const wishes = receiver.wishes.map((w) => w.trim()).filter(Boolean);

    reveal.replaceChildren(
      el("p", { class: "muted", text: `Hallo ${giver.name}!` }),
      el("p", { text: "Du beschenkst:" }),
      el("div", { class: "target", text: receiver.name }),
      el("p", { class: "muted", text: "Wünsche:" }),
      wishes.length
        ? el("ul", {}, ...wishes.map((w) => el("li", { text: w })))
        : el("p", { class: "muted", text: "Keine Wünsche angegeben." }),
      el("p", {
        class: "budget",
        text: "💶 Maximaler Betrag: ±15 €",
      }),
      el("p", {}, el("button", {
        type: "button",
        class: "secondary small",
        text: "Schließen",
        onclick: () => {
          reveal.hidden = true;
          reveal.replaceChildren();
          whoSelect.value = "";
        },
      }))
    );
    reveal.hidden = false;
  }

  // ---------- Actions ----------

  function addParticipant(name) {
    const trimmed = name.trim();
    if (!trimmed) return showFormError("Bitte einen Namen eingeben.");

    const exists = state.participants.some(
      (p) => p.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (exists) return showFormError(`„${trimmed}“ gibt es schon.`);

    state.participants.push({
      id: newId(),
      name: trimmed,
      wishes: Array.from({ length: MAX_WISHES }, () => ""),
      excludes: [],
    });
    invalidateResult();
    save();
    formError.hidden = true;
    newName.value = "";
    newName.focus();
    renderParticipants();
    renderResult();
  }

  function showFormError(message) {
    formError.textContent = message;
    formError.hidden = false;
    newName.focus();
  }

  function removeParticipant(id) {
    const p = findParticipant(id);
    if (!p || !confirm(`„${p.name}“ wirklich entfernen?`)) return;

    state.participants = state.participants.filter((x) => x.id !== id);
    for (const q of state.participants) {
      q.excludes = q.excludes.filter((x) => x !== id);
    }
    invalidateResult();
    save();
    renderParticipants();
    renderResult();
  }

  function draw() {
    drawError.hidden = true;

    if (state.participants.length < MIN_PARTICIPANTS) {
      drawError.textContent = `Bitte mindestens ${MIN_PARTICIPANTS} Teilnehmer hinzufügen.`;
      drawError.hidden = false;
      return;
    }

    if (state.result && !confirm("Es gibt bereits eine Auslosung. Neu auslosen?")) return;

    let assignments = null;
    // Mehrere Versuche, falls ein Durchlauf zufällig ungünstig liegt.
    for (let attempt = 0; attempt < 50 && !assignments; attempt++) {
      assignments = drawAssignments(state.participants);
    }

    if (!assignments) {
      drawError.textContent =
        "Keine gültige Auslosung möglich: Die Ausschlüsse sind zu streng. " +
        "Bitte mindestens einen Ausschluss entfernen.";
      drawError.hidden = false;
      return;
    }

    state.result = { assignments };
    save();
    renderResult();
    whoSelect.value = "";
    reveal.hidden = true;
    resultSection.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function resetAll() {
    if (!confirm("Alle Teilnehmer, Wünsche und Ausschlüsse löschen?")) return;
    state = { participants: [], result: null };
    save();
    newName.value = "";
    formError.hidden = true;
    drawError.hidden = true;
    renderParticipants();
    renderResult();
  }

  // ---------- Events ----------

  addForm.addEventListener("submit", (e) => {
    e.preventDefault();
    addParticipant(newName.value);
  });
  drawBtn.addEventListener("click", draw);
  resetBtn.addEventListener("click", resetAll);
  showBtn.addEventListener("click", () => {
    if (!whoSelect.value) return;
    showResultFor(whoSelect.value);
  });

  // ---------- Init ----------

  renderParticipants();
  renderResult();
})();
