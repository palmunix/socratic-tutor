# Socratic — a tutor that only asks questions

[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

A tutor that never tells you the answer. You name something you want to understand, and it replies with
exactly one question. You answer, it asks the next one. When you think you have it, you write your
conclusion in your own words and the tutor asks one last question aimed at the weakest part of it.

Nothing is stored except in your own browser, and Pollinations is the only backend.

## Why questions only

Reading an explanation feels like learning and usually is not. The tutor here is built around the
opposite constraint: it is not allowed to state anything. Its system prompt forbids statements, and
the code enforces the rule on the way out — `enforceQuestion()` keeps only the last interrogative
sentence of the model's reply, so a model that ignores its instructions still cannot slip an
explanation onto the screen.

The idea is borrowed from Jane Street's
[Socratic Tutor skill](https://github.com/janestreet/agent_skills/blob/master/socratic-tutor/SKILL.md).

## The six moves

Each question is tagged with the kind of move it is making, shown as a small badge above the
question, so you can see *why* you are being asked this and not something else:

| Move | What it probes |
| --- | --- |
| Clarify | pinning down an ambiguous word |
| Assumption | surfacing something you took for granted |
| Evidence | asking what would count as proof |
| Counterexample | looking for a case that breaks the rule |
| Consequence | following the idea to where it leads |
| Elaborate | asking you to say more |

The wrap-up panel counts how many distinct moves the tutor used. A session that only ever clarifies
never got past your vocabulary.

## How it works

1. You type a topic (or pick one of six starters) and press **Start thinking**.
2. The app sends the topic to `POST https://gen.pollinations.ai/v1/chat/completions` with
   `openai/gpt-5.4-nano` and asks for JSON: `{"question": "...", "move": "...", "why": "..."}`.
3. `extractJSON()` tolerates a bare object, a fenced block or a reply with prose around it.
4. `enforceQuestion()` throws away anything that is not the final question, and rejects replies that
   contain no question at all. When that happens the same turn is retried once with a stricter
   instruction; if the model still explains, the app says so instead of showing the explanation.
5. Your answers go back as the conversation history, so each question builds on your exact words. Once
   a move has been used, the system prompt lists the moves still unused and asks the tutor to prefer
   one of them when it honestly fits, so a session does not stay on *Clarify* forever.
6. **I think I've got it** opens the wrap-up. Your conclusion is sent with an instruction to find its
   weakest part and ask one question about it. The tutor does not confirm or correct the conclusion.

One question is one chat call — a fraction of a cent.

## Running it

No build step, no dependencies. Serve the directory over HTTP (the module needs a real origin):

```sh
python3 -m http.server 8135
# open http://127.0.0.1:8135/
```

Opening `index.html` directly from disk will not work, because `fetch` to the API needs an origin.

## Payment

Sign in with the Pollinations widget in the page:

```html
<polli-connect budget="3" expiry="7" label="Learn with Socratic"></polli-connect>
```

The learner's own balance is billed, in Pollen credits, for the questions they ask. The default
experience needs no paid-only model. If the balance runs out the API answers `402` and the app shows
"Add a little Pollen to your balance" rather than failing silently. See
[BRING_YOUR_OWN_POLLEN.md](https://github.com/pollinations/pollinations/blob/main/BRING_YOUR_OWN_POLLEN.md).

## Privacy

The transcript lives in memory for the length of the page. Nothing is written to `localStorage`,
no analytics, no third-party scripts beyond the Pollinations widget. **Copy the transcript** puts the
whole session on your clipboard if you want to keep it.

## Accessibility

- The question list is an `ol` with `aria-live="polite"`, so new questions are announced.
- Status messages use `role="status"` with `aria-live="polite"`.
- Every control is reachable by keyboard; `Enter` starts a topic and `Ctrl`/`Cmd`+`Enter` sends an answer.
- Visible `:focus-visible` ring on buttons, inputs and textareas.
- Moves are labelled in words, not only by badge colour.
- No horizontal overflow down to 320 px.

## Tests

`build-harness.mjs` produces `test-harness.html`: it swaps the CDN widget for a stub, replaces `fetch`
with a scripted tutor (six scripted questions, one per learner turn) and inlines `app.js`, so the
shipped code runs end to end without an account. It also exposes fixtures for a model that answers in
prose (`window.__proseChat`), one that is flaky (`window.__flakyChat`), one that mixes a statement
with a question (`window.__mixedChat`) and one that returns 402 (`window.__failChat`).

`page-tests.js` runs **104 assertions** covering the wiring before sign-in, the pure helpers, the
statement-stripping guard, the empty-input paths that must not call the model, the full exchange, move
tracking, the move-rotation instruction, the retry, the 402 path, the wrap-up report and the transcript.

```sh
node build-harness.mjs
# then open test-harness.html and inject <script src="page-tests.js"></script>
```

## License

MIT.
