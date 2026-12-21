import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { copyText, CLIPBOARD_TIMEOUT_MS } from "../src/clipboard.js";

// process.platform is configurable on node (own property, configurable: true),
// so tests can temporarily override it to exercise the non-darwin chain. The
// original value is restored after each test.
describe("copyText", () => {
  let originalPlatform;

  function setPlatform(platform) {
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
  }

  beforeEach(() => {
    originalPlatform = process.platform;
  });

  afterEach(() => {
    setPlatform(originalPlatform);
  });

  // Build an injectable exec whose failure set is the given command names.
  // Recorded calls carry the command, args and the input/timeout options.
  function makeExec({ fail = [] } = {}) {
    const failSet = new Set(fail);
    const calls = [];
    const exec = async (command, args, options) => {
      calls.push({ command, args: [...args], input: options && options.input, timeoutMs: options && options.timeoutMs });
      if (failSet.has(command)) throw new Error(`boom from ${command}`);
      return 0;
    };
    return { calls, exec };
  }

  test("darwin: pbcopy success resolves ok:true and passes the text via stdin", async () => {
    setPlatform("darwin");
    const { calls, exec } = makeExec();
    const result = await copyText("hello clipboard", exec);
    assert.deepStrictEqual(result, { ok: true });
    assert.strictEqual(calls.length, 1, "pbcopy attempted exactly once");
    assert.strictEqual(calls[0].command, "pbcopy");
    assert.deepStrictEqual(calls[0].args, []);
    assert.strictEqual(calls[0].input, "hello clipboard", "text is written to stdin");
    assert.strictEqual(calls[0].timeoutMs, CLIPBOARD_TIMEOUT_MS);
  });

  test("darwin: pbcopy failure resolves ok:false with the error, without falling through to other tools", async () => {
    setPlatform("darwin");
    const { calls, exec } = makeExec({ fail: ["pbcopy"] });
    const result = await copyText("hello", exec);
    assert.strictEqual(result.ok, false);
    assert(result.error.includes("boom from pbcopy"), `expected the pbcopy error, got ${result.error}`);
    assert.strictEqual(calls.length, 1, "no other command is attempted on darwin");
    assert.strictEqual(calls[0].command, "pbcopy");
  });

  test("non-darwin: xclip is tried first, then wl-copy, and the first success wins", async () => {
    setPlatform("linux");
    const { calls, exec } = makeExec({ fail: ["xclip"] });
    const result = await copyText("payload", exec);
    assert.deepStrictEqual(result, { ok: true });
    assert.strictEqual(calls.length, 2, "both xclip and wl-copy attempted");
    assert.strictEqual(calls[0].command, "xclip");
    assert.deepStrictEqual(calls[0].args, ["-selection", "clipboard"]);
    assert.strictEqual(calls[0].input, "payload");
    assert.strictEqual(calls[1].command, "wl-copy");
    assert.deepStrictEqual(calls[1].args, []);
  });

  test("non-darwin: xclip success stops the chain — wl-copy is not attempted", async () => {
    setPlatform("linux");
    const { calls, exec } = makeExec();
    const result = await copyText("payload", exec);
    assert.deepStrictEqual(result, { ok: true });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].command, "xclip");
  });

  test("non-darwin: xclip and wl-copy both failing gives up cleanly with ok:false", async () => {
    setPlatform("linux");
    const { calls, exec } = makeExec({ fail: ["xclip", "wl-copy"] });
    const result = await copyText("payload", exec);
    assert.strictEqual(result.ok, false);
    assert(result.error.includes("boom from wl-copy"), `expected the last failure, got ${result.error}`);
    assert.strictEqual(calls.length, 2, "both commands were attempted");
    assert.strictEqual(calls[0].command, "xclip");
    assert.strictEqual(calls[1].command, "wl-copy");
  });

  test("non-darwin: never throws even when the injected exec throws synchronously", async () => {
    setPlatform("linux");
    const exec = () => { throw new Error("sync boom"); };
    const result = await copyText("payload", exec);
    assert.strictEqual(result.ok, false);
    assert(typeof result.error === "string" && result.error.length > 0);
  });

  test("non-darwin: never throws when the injected exec throws with a non-Error value", async () => {
    setPlatform("linux");
    const exec = () => Promise.reject("plain string failure");
    const result = await copyText("payload", exec);
    assert.strictEqual(result.ok, false);
    assert(typeof result.error === "string" && result.error.length > 0);
  });

  test("empty text is still copied through the chain", async () => {
    setPlatform("darwin");
    const { calls, exec } = makeExec();
    const result = await copyText("", exec);
    assert.deepStrictEqual(result, { ok: true });
    assert.strictEqual(calls[0].input, "");
  });
});
