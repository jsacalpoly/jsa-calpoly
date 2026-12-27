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

test("says so when the function fails or Google rejects an event", async () => {
  const failed = "Saved, but Google Calendar couldn’t be updated. It will catch up after the next save.";
  for (const value of [
    { data: null, error: { message: "boom" } },
    { data: { failed: ["Bad"] }, error: null },
  ]) {
    const { sync, toast, answer } = setup();
    mock.method(console, "error", () => {});
    sync();
    await answer(value);
    assert.equal(toast.textContent, failed);
    assert.equal(toast.dataset.state, "failed");
  }
});

test("does nothing until a Google calendar is connected", () => {
  const { sync, toast, answers } = setup(false);
  sync();
  assert.equal(answers.length, 0);
  assert.equal(toast.hidden, true);
});
