import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createCalendarSync } from "./admin-shared.ts";

mock.timers.enable({ apis: ["setTimeout"] });

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A client whose function calls stay open until the test answers them. */
function setup(connected = true) {
  const answers: ((value: unknown) => void)[] = [];
  const client = { functions: { invoke: () => new Promise((resolve) => answers.push(resolve)) } };
  const toast = { textContent: "", dataset: {} as Record<string, string>, hidden: true };
  const sync = createCalendarSync(client as never, toast as never, connected);
  const answer = async (value: unknown = { data: { failed: [] }, error: null }) => {
    answers.shift()!(value);
    await settle();
  };
  return { sync, toast, answers, answer };
}

test("syncs at once and says when it is done", async () => {
  const { sync, toast, answers, answer } = setup();
  sync();
  assert.equal(answers.length, 1);
  assert.equal(toast.textContent, "Saved. Updating Google Calendar…");
  await answer();
  assert.equal(toast.textContent, "Google Calendar updated.");
});

test("saves made during a run are followed by exactly one more", async () => {
  const { sync, answers, answer } = setup();
  sync();
  sync();
  sync();
  assert.equal(answers.length, 1);
  await answer();
  assert.equal(answers.length, 1);
  await answer();
  assert.equal(answers.length, 0);
});

const response = (body: unknown) => ({ message: "non-2xx", context: new Response(JSON.stringify(body)) });

test("says why when the function fails", async () => {
  mock.method(console, "error", () => {});
  const { sync, toast, answer } = setup();
  sync();
  await answer({ data: null, error: response({ error: "GOOGLE_CALENDAR_ID is not set" }) });
  await settle();
  assert.equal(
    toast.textContent,
    "Saved, but Google Calendar couldn’t be updated (GOOGLE_CALENDAR_ID is not set). It will catch up after the next save.",
  );
  assert.equal(toast.dataset.state, "failed");
});

test("names the events Google would not take", async () => {
  mock.method(console, "error", () => {});
  const { sync, toast, answer } = setup();
  sync();
  await answer({ data: { failed: ["Bonfire", "Hike"] }, error: null });
  assert.equal(toast.textContent, "Saved, but Google Calendar wouldn’t take: Bonfire, Hike. Check those events.");
});

test("carries on while a long sync still has events left", async () => {
  const { sync, toast, answers, answer } = setup();
  sync();
  await answer({ data: { added: 200, updated: 0, removed: 0, failed: [], remaining: 50 }, error: null });
  assert.equal(answers.length, 1);
  await answer({ data: { added: 50, updated: 0, removed: 0, failed: [], remaining: 0 }, error: null });
  assert.equal(toast.textContent, "Google Calendar updated.");
});

test("does nothing until a Google calendar is connected", () => {
  const { sync, toast, answers } = setup(false);
  sync();
  assert.equal(answers.length, 0);
  assert.equal(toast.hidden, true);
});
