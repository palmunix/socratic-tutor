/* Socratic — a tutor that only asks questions.
 *
 * The whole app is one chat loop. Every turn we send the transcript to a small
 * text model and ask it for exactly one question plus the kind of move it is
 * making. The answer is validated: anything declarative is thrown away, so the
 * tutor can never explain the concept away.
 */
(function () {
  "use strict";

  const API = "https://gen.pollinations.ai";
  const CHAT_MODEL = "openai/gpt-5.4-nano";
  const MAX_TURNS = 12;

  const MOVES = [
    { id: "clarify", label: "Clarify", brief: "pinning down an ambiguous word" },
    { id: "assumption", label: "Assumption", brief: "surfacing something taken for granted" },
    { id: "evidence", label: "Evidence", brief: "asking what would count as proof" },
    { id: "counterexample", label: "Counterexample", brief: "looking for a case that breaks the rule" },
    { id: "consequence", label: "Consequence", brief: "following the idea to where it leads" },
    { id: "elaborate", label: "Elaborate", brief: "asking you to say more" },
  ];
  const MOVE_IDS = MOVES.map((m) => m.id);

  const SYSTEM = [
    "You are a Socratic tutor. You teach ONLY by asking questions.",
    "",
    "Rules you must never break:",
    "1. Your entire reply is a single question. No statements, no explanations, no hints, no praise, no greetings.",
    "2. Never state a fact, a definition, a formula or an answer, even indirectly. If you catch yourself writing a sentence that ends in a full stop, delete it.",
    "3. One question per turn. Under 30 words. Plain language, no jargon the learner has not used.",
    "4. Build on the learner's exact words. If they said something vague, quote it back and ask what they mean.",
    "5. When they are wrong, do not correct them. Ask a question whose answer would make the contradiction visible.",
    "6. When they are right, do not confirm it. Ask what would happen in a case that tests the idea.",
    "",
    "Reply with JSON only, in this shape:",
    '{"question": "...", "move": "clarify|assumption|evidence|counterexample|consequence|elaborate", "why": "..."}',
    "",
    "move is the kind of question you are asking. why is at most 12 words, for the learner, saying what the question is probing.",
  ].join("\n");

  const STRICT =
    "\n\nYour previous reply was not a single question. Reply again with JSON only: one question, nothing else.";

  const STARTERS = [
    "Why does ice float?",
    "Why is the sky blue?",
    "How does a bicycle stay up?",
    "Why do we need sleep?",
    "What is a derivative?",
    "Why does time feel faster as we age?",
  ];

  const $ = (id) => document.getElementById(id);

  const state = {
    apiKey: null,
    topic: "",
    turns: [], // { role: "tutor" | "learner", text, move, why }
    moves: [], // distinct move ids, in order of first use
    busy: false,
    wrapped: false,
    lastQuestion: "",
  };

  /* ---------- pure helpers ---------- */

  function extractJSON(text) {
    if (!text) return null;
    let s = String(text).trim();
    // Strip a ```json fence if the model wrapped its answer.
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    try {
      return JSON.parse(s);
    } catch (e) {
      // Fall back to the outermost {...} in the reply.
      const m = s.match(/\{[\s\S]*\}/);
      if (!m) return null;
      try {
        return JSON.parse(m[0]);
      } catch (e2) {
        return null;
      }
    }
  }

  // Keep only the last interrogative sentence. This is the guard that makes
  // "only asks questions" true even when the model ignores its instructions.
  function enforceQuestion(raw) {
    if (raw == null) return null;
    let text = String(raw).replace(/\s+/g, " ").trim();
    if (!text) return null;
    text = text.replace(/^(tutor|question|you)\s*:\s*/i, "");

    const sentences = text.match(/[^.!?]+[.!?]+["')\]]?/g) || [text];
    const questions = sentences
      .map((s) => s.trim())
      .filter((s) => s.endsWith("?") && s.length > 3);

    if (!questions.length) return null;

    let q = questions[questions.length - 1];
    if (q.length > 240) q = q.slice(0, 240).replace(/[\s,;:.\-]+$/, "") + "?";
    return q;
  }

  function normaliseMove(move) {
    const m = String(move || "").toLowerCase().trim();
    return MOVE_IDS.indexOf(m) >= 0 ? m : "clarify";
  }

  function wordsIn(s) {
    return String(s || "").trim().split(/\s+/).filter(Boolean).length;
  }

  /* ---------- ui ---------- */

  function status(msg, kind) {
    const el = $("status");
    el.textContent = msg || "";
    el.className = "status" + (kind ? " " + kind : "");
  }

  function wrapStatus(msg, kind) {
    const el = $("wrapStatus");
    el.textContent = msg || "";
    el.className = "status" + (kind ? " " + kind : "");
  }

  function sync() {
    const on = !!state.apiKey;
    $("connPill").hidden = !on;
    $("beginBtn").disabled = !on;
    $("sendBtn").disabled = !on || state.busy || state.wrapped;
    $("checkBtn").disabled = !on || state.busy;
    $("endBtn").disabled = state.busy;
  }

  function renderChips() {
    const box = $("chips");
    box.textContent = "";
    STARTERS.forEach((s) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.textContent = s;
      b.addEventListener("click", () => {
        $("topic").value = s;
        $("topic").focus();
      });
      box.appendChild(b);
    });
  }

  function bubbleFor(turn) {
    const li = document.createElement("li");
    const row = document.createElement("div");
    row.className = "turn " + turn.role;

    const av = document.createElement("div");
    av.className = "avatar";
    av.setAttribute("aria-hidden", "true");
    av.textContent = turn.role === "tutor" ? "?" : "you";

    const bub = document.createElement("div");
    bub.className = "bubble";

    if (turn.role === "tutor" && turn.move) {
      const badge = document.createElement("span");
      badge.className = "badge " + turn.move;
      badge.textContent = moveLabel(turn.move);
      bub.appendChild(badge);
    }

    const p = document.createElement("p");
    p.textContent = turn.text;
    bub.appendChild(p);

    if (turn.role === "tutor" && turn.why) {
      const why = document.createElement("p");
      why.className = "why";
      why.textContent = turn.why;
      bub.appendChild(why);
    }

    row.appendChild(av);
    row.appendChild(bub);
    li.appendChild(row);
    return li;
  }

  function moveLabel(id) {
    const m = MOVES.find((x) => x.id === id);
    return m ? m.label : id;
  }

  function renderThread() {
    const ol = $("thread");
    ol.textContent = "";
    state.turns.forEach((t) => ol.appendChild(bubbleFor(t)));
  }

  function pushTurn(turn) {
    state.turns.push(turn);
    $("thread").appendChild(bubbleFor(turn));
    if (turn.role === "tutor" && turn.move) {
      if (state.moves.indexOf(turn.move) < 0) state.moves.push(turn.move);
    }
    if (turn.role === "tutor") state.lastQuestion = turn.text;
  }

  /* ---------- the model call ---------- */

  // The model drifts towards "clarify" every turn if nothing pushes it. Naming
  // the moves already used keeps the session varied, which is the point of the
  // move badges in the first place.
  function systemFor() {
    if (!state.moves.length) return SYSTEM;
    const used = state.moves.map(moveLabel).join(", ");
    const left = MOVES.filter((m) => state.moves.indexOf(m.id) < 0)
      .map((m) => m.id)
      .join("|");
    return (
      SYSTEM +
      "\n\nMoves already used in this session: " +
      used +
      ".\nPrefer a move you have not used yet (" +
      left +
      ") when it honestly fits the learner's last answer. Never reuse a move just to vary."
    );
  }

  function messagesFor(extraInstruction) {
    const msgs = [{ role: "system", content: systemFor() }];
    state.turns.forEach((t) => {
      msgs.push({
        role: t.role === "tutor" ? "assistant" : "user",
        content: t.text,
      });
    });
    const opener = state.turns.some((t) => t.role === "learner")
      ? ""
      : "I want to understand: " + state.topic;
    if (opener) msgs.push({ role: "user", content: opener });
    if (extraInstruction) msgs.push({ role: "user", content: extraInstruction });
    return msgs;
  }

  async function callModel(messages) {
    const res = await fetch(API + "/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + state.apiKey,
      },
      body: JSON.stringify({
        model: CHAT_MODEL,
        temperature: 0.7,
        messages: messages,
      }),
    });

    if (res.status === 402) throw new Error("credits");
    if (!res.ok) throw new Error("The tutor did not answer (HTTP " + res.status + ").");

    const data = await res.json();
    const text =
      data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : "";
    const parsed = extractJSON(text) || {};
    return {
      question: enforceQuestion(parsed.question != null ? parsed.question : text),
      move: normaliseMove(parsed.move),
      why: String(parsed.why || "").trim().slice(0, 90),
    };
  }

  async function askTutor(extraInstruction) {
    let out = await callModel(messagesFor(extraInstruction));
    if (!out.question) {
      // The model answered in prose. One silent retry, then give up rather than
      // show the learner an explanation.
      out = await callModel(messagesFor(STRICT));
      if (!out.question) throw new Error("no-question");
    }
    return out;
  }

  /* ---------- flow ---------- */

  async function begin() {
    const topic = $("topic").value.trim();
    if (!topic) {
      status("Pick a topic first.", "err");
      return;
    }
    if (!state.apiKey) {
      status("Sign in first, so the questions can be billed to your balance.", "err");
      return;
    }

    state.topic = topic;
    state.turns = [];
    state.moves = [];
    state.wrapped = false;
    state.lastQuestion = "";
    $("topicShown").textContent = topic;
    $("startPanel").hidden = true;
    $("wrapPanel").hidden = true;
    $("chatPanel").hidden = false;
    $("reply").value = "";

    state.busy = true;
    sync();
    status("The tutor is thinking about where to start…");

    try {
      const out = await askTutor("");
      pushTurn({ role: "tutor", text: out.question, move: out.move, why: out.why });
      status("");
    } catch (e) {
      status(errorText(e), "err");
    } finally {
      state.busy = false;
      sync();
      $("reply").focus();
    }
  }

  async function send() {
    const text = $("reply").value.trim();
    if (!text) {
      status("Write something first — a guess is fine.", "err");
      return;
    }
    if (!state.apiKey) {
      status("Sign in first, so the questions can be billed to your balance.", "err");
      return;
    }
    if (state.busy) return;

    pushTurn({ role: "learner", text: text });
    $("reply").value = "";
    state.busy = true;
    sync();
    status("Thinking…");

    try {
      const out = await askTutor("");
      pushTurn({ role: "tutor", text: out.question, move: out.move, why: out.why });
      status("");
      if (state.turns.filter((t) => t.role === "tutor").length >= MAX_TURNS) {
        status("That is " + MAX_TURNS + " questions. Try putting your answer together.", "ok");
      }
    } catch (e) {
      status(errorText(e), "err");
    } finally {
      state.busy = false;
      sync();
      $("reply").focus();
    }
  }

  function toWrap() {
    if (!state.turns.length) return;
    $("chatPanel").hidden = true;
    $("wrapPanel").hidden = false;
    $("report").hidden = true;
    wrapStatus("");
    $("conclusion").focus();
  }

  function backToChat() {
    $("wrapPanel").hidden = true;
    $("chatPanel").hidden = false;
    $("reply").focus();
  }

  async function finalQuestion() {
    const conclusion = $("conclusion").value.trim();
    if (!conclusion) {
      wrapStatus("Write your conclusion first.", "err");
      return;
    }
    if (!state.apiKey) {
      wrapStatus("Sign in first, so the question can be billed to your balance.", "err");
      return;
    }

    state.busy = true;
    sync();
    wrapStatus("Looking for the weakest part of that…");

    try {
      const instruction =
        "The learner's conclusion: \"" +
        conclusion +
        "\". Ask ONE question that tests the part of it most likely to be wrong. Do not praise, correct or summarise.";
      const out = await callModel(messagesFor(instruction));
      if (!out.question) {
        wrapStatus("The tutor could not find a question. Try rephrasing your conclusion.", "err");
      } else {
        state.lastQuestion = out.question;
        state.wrapped = true;
        $("lastQuestion").textContent = out.question;
        renderReport(conclusion);
        $("report").hidden = false;
        wrapStatus("");
      }
    } catch (e) {
      wrapStatus(errorText(e), "err");
    } finally {
      state.busy = false;
      sync();
    }
  }

  function renderReport() {
    const asked = state.turns.filter((t) => t.role === "tutor").length;
    const words = state.turns
      .filter((t) => t.role === "learner")
      .reduce((n, t) => n + wordsIn(t.text), 0);

    $("statTurns").textContent = String(asked);
    $("statWords").textContent = String(words);
    $("statMoves").textContent = state.moves.length + "/" + MOVES.length;

    const list = $("movesUsed");
    list.textContent = "";
    MOVES.forEach((m) => {
      const li = document.createElement("li");
      li.textContent = m.label + " — " + m.brief;
      if (state.moves.indexOf(m.id) < 0) li.className = "unused";
      list.appendChild(li);
    });
  }

  function buildTranscript() {
    const lines = ["Socratic — " + state.topic, ""];
    state.turns.forEach((t) => {
      if (t.role === "tutor") {
        lines.push("TUTOR [" + moveLabel(t.move) + "]: " + t.text);
      } else {
        lines.push("ME: " + t.text);
      }
      lines.push("");
    });
    if (state.lastQuestion) {
      lines.push("LAST QUESTION: " + state.lastQuestion);
    }
    return lines.join("\n").trim();
  }

  async function copyTranscript() {
    const text = buildTranscript();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "readonly");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      copyStatus("Copied. Nothing left your browser except the questions above.", "ok");
    } catch (e) {
      copyStatus("Could not reach the clipboard. Select the transcript and copy it by hand.", "err");
    }
  }

  function copyStatus(msg, kind) {
    const el = $("copyStatus");
    el.textContent = msg;
    el.className = "status" + (kind ? " " + kind : "");
  }

  function restart() {
    state.topic = "";
    state.turns = [];
    state.moves = [];
    state.wrapped = false;
    state.lastQuestion = "";
    $("thread").textContent = "";
    $("topic").value = "";
    $("conclusion").value = "";
    $("report").hidden = true;
    $("wrapPanel").hidden = true;
    $("chatPanel").hidden = true;
    $("startPanel").hidden = false;
    status("");
    wrapStatus("");
    $("topic").focus();
  }

  function errorText(e) {
    if (e && e.message === "credits") {
      return "This needs credits. Add a little Pollen to your balance, or lower the budget in the sign-in panel.";
    }
    if (e && e.message === "no-question") {
      return "The tutor kept explaining instead of asking. Try again, or start from a narrower topic.";
    }
    return (e && e.message) || "Something went wrong.";
  }

  /* ---------- wiring ---------- */

  function init() {
    renderChips();

    const widget = document.querySelector("polli-connect");
    if (widget) {
      widget.addEventListener("change", () => {
        state.apiKey = widget.apiKey || null;
        if (state.apiKey) {
          $("connectBanner").hidden = true;
        }
        sync();
      });
      state.apiKey = widget.apiKey || null;
      if (state.apiKey) $("connectBanner").hidden = true;
    }

    $("beginBtn").addEventListener("click", begin);
    $("sendBtn").addEventListener("click", send);
    $("endBtn").addEventListener("click", toWrap);
    $("backBtn").addEventListener("click", backToChat);
    $("checkBtn").addEventListener("click", finalQuestion);
    $("copyBtn").addEventListener("click", copyTranscript);
    $("restartBtn").addEventListener("click", restart);

    $("topic").addEventListener("keydown", (e) => {
      if (e.key === "Enter") begin();
    });
    $("reply").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
    });
    $("conclusion").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) finalQuestion();
    });

    sync();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.__app = {
    get apiKey() { return state.apiKey; },
    get topic() { return state.topic; },
    get turns() { return state.turns; },
    get moves() { return state.moves; },
    get busy() { return state.busy; },
    get wrapped() { return state.wrapped; },
    get lastQuestion() { return state.lastQuestion; },
    MOVES: MOVES.slice(),
    extractJSON: extractJSON,
    enforceQuestion: enforceQuestion,
    normaliseMove: normaliseMove,
    wordsIn: wordsIn,
    buildTranscript: buildTranscript,
    begin: begin,
    send: send,
    toWrap: toWrap,
    finalQuestion: finalQuestion,
    restart: restart,
  };
})();
