import { describe, test } from "node:test";
import assert from "node:assert";
import {
  findMatches,
  applySearchKey,
  nearestMatchIndex,
  matchCounter,
  nextMatchLine,
  prevMatchLine,
  searchArgumentFor,
  searchFlagsFor,
  searchScrollOffset,
} from "../src/search.js";
import { resolveSearchNavTarget } from "../src/session-helpers.js";

const CLOSED = { open: false, query: "", confirmedQuery: null, error: null };

function openState(overrides = {}) {
  return { open: true, query: "", confirmedQuery: null, error: null, ...overrides };
}

describe("findMatches", () => {
  test("returns empty matches for an empty or missing query", () => {
    for (const query of ["", null, undefined, 42, {}, []]) {
      const { ok, matches } = findMatches(["hello"], query);
      assert.strictEqual(ok, true, `ok for ${JSON.stringify(query)}`);
      assert.deepStrictEqual(matches, [], `matches for ${JSON.stringify(query)}`);
    }
  });

  test("returns empty matches for non-array lines", () => {
    for (const lines of [undefined, null, "hello", 42, {}]) {
      const { ok, matches } = findMatches(lines, "foo");
      assert.strictEqual(ok, true, `ok for ${JSON.stringify(lines)}`);
      assert.deepStrictEqual(matches, [], `matches for ${JSON.stringify(lines)}`);
    }
  });

  test("returns ok:false with an error for an invalid regex", () => {
    const { ok, error } = findMatches(["hello"], "(");
    assert.strictEqual(ok, false);
    assert.strictEqual(typeof error, "string");
    assert.notStrictEqual(error, "");
  });

  test("returns empty matches when no line matches", () => {
    const { ok, matches } = findMatches(["alpha", "beta"], "zzz");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, []);
  });

  test("finds matches across lines in lineIndex order", () => {
    const lines = ["alpha", "beta", "alpha again"];
    const { ok, matches } = findMatches(lines, "alpha");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 0, spans: [{ start: 0, end: 5 }] },
      { lineIndex: 2, spans: [{ start: 0, end: 5 }] },
    ]);
  });

  test("collects multiple spans per line in scan order", () => {
    const { ok, matches } = findMatches(["foo foo foo"], "foo");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      {
        lineIndex: 0,
        spans: [
          { start: 0, end: 3 },
          { start: 4, end: 7 },
          { start: 8, end: 11 },
        ],
      },
    ]);
  });

  test("skips lines whose sanitized text is empty", () => {
    const { ok, matches } = findMatches(["", "x", "\x1b[36m\x1b[0m"], "x");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 1, spans: [{ start: 0, end: 1 }] },
    ]);
  });

  test("non-string items inside the lines array are skipped", () => {
    const { ok, matches } = findMatches(["x", null, undefined, 42, "y"], "x");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 0, spans: [{ start: 0, end: 1 }] },
    ]);
  });

  test("zero-length matches are skipped (e.g. 'x*' on 'x')", () => {
    const { ok, matches } = findMatches(["x"], "x*");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 0, spans: [{ start: 0, end: 1 }] },
    ]);
  });

  test("a line with only a zero-length match does not appear", () => {
    // "x*" on "ax": the first match is zero-length at index 0, so the line is omitted.
    const { ok, matches } = findMatches(["ax"], "x*");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, []);
  });

  test("escaped-regex queries match literally", () => {
    const { ok, matches } = findMatches(["a.b.c"], "\\.");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      {
        lineIndex: 0,
        spans: [
          { start: 1, end: 2 },
          { start: 3, end: 4 },
        ],
      },
    ]);
  });

  test("UTF-8 content is matched by code unit", () => {
    // 😀 is two UTF-16 code units; the span offsets are code units.
    const { ok, matches } = findMatches(["a😀b"], "😀");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 0, spans: [{ start: 1, end: 3 }] },
    ]);
  });

  test("spans carry sanitized-visible coordinates through ANSI escapes", () => {
    const line = "● " + "\x1b[31mfoo bar\x1b[0m";
    const { ok, matches } = findMatches([line], "foo");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 0, spans: [{ start: 2, end: 5 }] },
    ]);
  });

  test("ANSI escapes alone inside lines are stripped before matching", () => {
    const line = "\x1b[36mbar\x1b[0m";
    const { ok, matches } = findMatches([line], "bar");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 0, spans: [{ start: 0, end: 3 }] },
    ]);
  });

  test("only lines with at least one span appear", () => {
    const lines = ["foo", "bar", "foofoo", "baz"];
    const { ok, matches } = findMatches(lines, "foo");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(
      matches.map((m) => m.lineIndex),
      [0, 2],
    );
  });
});

describe("applySearchKey", () => {
  test("closed + '/' opens the prompt with an empty query (no confirmed search)", () => {
    const { searchState, action } = applySearchKey(CLOSED, "/");
    assert.strictEqual(action, "open");
    assert.deepStrictEqual(searchState, { open: true, query: "", confirmedQuery: null, error: null });
  });

  test("closed + '/' pre-fills with the confirmed query and discards it", () => {
    const state = { open: false, query: "old", confirmedQuery: "old", error: null };
    const { searchState, action } = applySearchKey(state, "/");
    assert.strictEqual(action, "open");
    assert.deepStrictEqual(searchState, { open: true, query: "old", confirmedQuery: null, error: null });
  });

  test("closed + Escape variants clear the search", () => {
    for (const key of ["\x1b", "\x1b[3~", "\x1b[27;2u"]) {
      const state = { open: false, query: "q", confirmedQuery: "q", error: "boom" };
      const { searchState, action } = applySearchKey(state, key);
      assert.strictEqual(action, "cancel", `action for ${JSON.stringify(key)}`);
      assert.deepStrictEqual(searchState, { open: false, query: "", confirmedQuery: null, error: null });
    }
  });

  test("closed + anything else is ignored", () => {
    for (const key of ["j", "q", "Q", "n", "p", "\r", "\x7f", " ", "\x1b[A"]) {
      const { searchState, action } = applySearchKey(CLOSED, key);
      assert.strictEqual(action, "none", `action for ${JSON.stringify(key)}`);
      assert.deepStrictEqual(searchState, CLOSED, `closed state for ${JSON.stringify(key)}`);
    }
  });

  test("closed + non-string key is treated as no key", () => {
    for (const key of [null, undefined, 42, {}, []]) {
      const { searchState, action } = applySearchKey(CLOSED, key);
      assert.strictEqual(action, "none", `action for ${JSON.stringify(key)}`);
      assert.deepStrictEqual(searchState, CLOSED);
    }
  });

  test("missing searchState falls back to the empty state", () => {
    const { searchState, action } = applySearchKey(undefined, "/");
    assert.strictEqual(action, "open");
    assert.deepStrictEqual(searchState, { open: true, query: "", confirmedQuery: null, error: null });
  });

  test("open + printable key appends to the query", () => {
    const { searchState, action } = applySearchKey(openState({ query: "a" }), "b");
    assert.strictEqual(action, "none");
    assert.strictEqual(searchState.query, "ab");
    assert.strictEqual(searchState.open, true);
    assert.strictEqual(searchState.confirmedQuery, null);
  });

  test("open + multi-code-point printable key appends as typed", () => {
    const { searchState, action } = applySearchKey(openState(), "hé😀");
    assert.strictEqual(action, "none");
    assert.strictEqual(searchState.query, "hé😀");
  });

  test("open + backspace drops the last character (both variants)", () => {
    for (const key of ["\x7f", "\b"]) {
      const { searchState, action } = applySearchKey(openState({ query: "ab" }), key);
      assert.strictEqual(action, "none", `action for ${JSON.stringify(key)}`);
      assert.strictEqual(searchState.query, "a");
    }
  });

  test("open + backspace on an empty query is a no-op", () => {
    const { searchState, action } = applySearchKey(openState({ query: "" }), "\x7f");
    assert.strictEqual(action, "none");
    assert.strictEqual(searchState.query, "");
  });

  test("open + Enter on an empty query cancels and clears", () => {
    for (const key of ["\r", "\n"]) {
      const { searchState, action } = applySearchKey(openState({ query: "" }), key);
      assert.strictEqual(action, "cancel", `action for ${JSON.stringify(key)}`);
      assert.deepStrictEqual(searchState, { open: false, query: "", confirmedQuery: null, error: null });
    }
  });

  test("open + Enter on a valid query confirms and keeps the query", () => {
    for (const key of ["\r", "\n"]) {
      const { searchState, action } = applySearchKey(openState({ query: "foo" }), key);
      assert.strictEqual(action, "confirm", `action for ${JSON.stringify(key)}`);
      assert.deepStrictEqual(searchState, { open: false, query: "foo", confirmedQuery: "foo", error: null });
    }
  });

  test("open + Enter on an invalid query stays open with the error", () => {
    const { searchState, action } = applySearchKey(openState({ query: "(" }), "\r");
    assert.strictEqual(action, "none");
    assert.strictEqual(searchState.open, true);
    assert.strictEqual(searchState.query, "(");
    assert.strictEqual(searchState.confirmedQuery, null);
    assert.strictEqual(typeof searchState.error, "string");
    assert.notStrictEqual(searchState.error, "");
  });

  test("open + Escape variants cancel and clear", () => {
    for (const key of ["\x1b", "\x1b[3~", "\x1b[27;2u"]) {
      const { searchState, action } = applySearchKey(
        openState({ query: "hi", error: "boom" }),
        key,
      );
      assert.strictEqual(action, "cancel", `action for ${JSON.stringify(key)}`);
      assert.deepStrictEqual(searchState, { open: false, query: "", confirmedQuery: null, error: null });
    }
  });

  test("open + non-printable and unhandled keys are swallowed", () => {
    for (const key of ["\x1b[A", "\x1b[B", "\x1b[D", "\x03", "\t", "\x00", ""]) {
      const { searchState, action } = applySearchKey(openState({ query: "x" }), key);
      assert.strictEqual(action, "none", `action for ${JSON.stringify(key)}`);
      assert.strictEqual(searchState.query, "x", `query for ${JSON.stringify(key)}`);
      assert.strictEqual(searchState.open, true);
    }
  });

  test("open + 'n' and 'p' are typed into the query, not navigation", () => {
    for (const key of ["n", "p"]) {
      const { searchState, action } = applySearchKey(openState({ query: "" }), key);
      assert.strictEqual(action, "none");
      assert.strictEqual(searchState.query, key);
    }
  });

  test("open + non-string key is swallowed and state is preserved", () => {
    const state = openState({ query: "keep" });
    for (const key of [null, undefined, 42, {}]) {
      const { searchState, action } = applySearchKey(state, key);
      assert.strictEqual(action, "none", `action for ${JSON.stringify(key)}`);
      assert.deepStrictEqual(searchState, state);
    }
  });

  test("input state object is not mutated (immutability)", () => {
    const state = openState({ query: "ab", confirmedQuery: null, error: "boom" });
    const before = { ...state };
    applySearchKey(state, "c");
    applySearchKey(state, "\x7f");
    applySearchKey(state, "\r");
    applySearchKey(state, "\x1b");
    assert.deepStrictEqual(state, before);
  });
});

describe("nearestMatchIndex", () => {
  const matches = [
    { lineIndex: 2, spans: [{ start: 0, end: 1 }] },
    { lineIndex: 5, spans: [{ start: 0, end: 1 }] },
    { lineIndex: 9, spans: [{ start: 0, end: 1 }] },
  ];

  test("cursor exactly on a match line returns that match's position", () => {
    assert.strictEqual(nearestMatchIndex(matches, 2), 1);
    assert.strictEqual(nearestMatchIndex(matches, 5), 2);
    assert.strictEqual(nearestMatchIndex(matches, 9), 3);
  });

  test("cursor between matches lands on the at-or-above match", () => {
    assert.strictEqual(nearestMatchIndex(matches, 3), 1);
    assert.strictEqual(nearestMatchIndex(matches, 7), 2);
    assert.strictEqual(nearestMatchIndex(matches, 8), 2);
  });

  test("cursor above all matches lands on position 1", () => {
    assert.strictEqual(nearestMatchIndex(matches, 0), 1);
    assert.strictEqual(nearestMatchIndex(matches, 1), 1);
  });

  test("cursor below all matches lands on the last match", () => {
    assert.strictEqual(nearestMatchIndex(matches, 50), 3);
  });

  test("clamped cursor behaves defensively", () => {
    // Non-finite / non-integer cursors clamp to a finite, non-negative index.
    assert.strictEqual(nearestMatchIndex(matches, Number.NaN), 1);
    assert.strictEqual(nearestMatchIndex(matches, -5), 1);
    assert.strictEqual(nearestMatchIndex(matches, 5.9), 2); // floor(5.9) = 5
  });

  test("empty matches return 0", () => {
    assert.strictEqual(nearestMatchIndex([], 3), 0);
    assert.strictEqual(nearestMatchIndex(undefined, 3), 0);
  });

  test("invalid entries in the matches array are skipped", () => {
    const junk = [{ lineIndex: 2, spans: [] }, { lineIndex: "x", spans: [] }, { lineIndex: 5, spans: [] }];
    assert.strictEqual(nearestMatchIndex(junk, 5), 3);
  });
});

describe("matchCounter", () => {
  const matches = [
    { lineIndex: 2, spans: [{ start: 0, end: 1 }] },
    { lineIndex: 5, spans: [{ start: 0, end: 1 }] },
    { lineIndex: 9, spans: [{ start: 0, end: 1 }] },
  ];

  test("formats k/N with the nearest match position", () => {
    assert.strictEqual(matchCounter(matches, 5), "2/3");
    assert.strictEqual(matchCounter(matches, 0), "1/3");
    assert.strictEqual(matchCounter(matches, 50), "3/3");
  });

  test("empty matches render as 0/0", () => {
    assert.strictEqual(matchCounter([], 3), "0/0");
    assert.strictEqual(matchCounter(undefined, 3), "0/0");
  });
});

describe("nextMatchLine", () => {
  const matches = [
    { lineIndex: 2, spans: [{ start: 0, end: 1 }] },
    { lineIndex: 5, spans: [{ start: 0, end: 1 }] },
    { lineIndex: 9, spans: [{ start: 0, end: 1 }] },
  ];

  test("finds the match strictly below the cursor", () => {
    assert.strictEqual(nextMatchLine(matches, 0), 2);
    assert.strictEqual(nextMatchLine(matches, 3), 5);
    assert.strictEqual(nextMatchLine(matches, 8), 9);
  });

  test("skips the match the cursor is sitting on", () => {
    assert.strictEqual(nextMatchLine(matches, 2), 5);
    assert.strictEqual(nextMatchLine(matches, 5), 9);
    assert.strictEqual(nextMatchLine(matches, 9), 2); // wraps to the first match
  });

  test("wraps to the first match past the last one", () => {
    assert.strictEqual(nextMatchLine(matches, 100), 2);
  });

  test("empty matches return undefined", () => {
    assert.strictEqual(nextMatchLine([], 3), undefined);
    assert.strictEqual(nextMatchLine(undefined, 3), undefined);
  });

  test("invalid entries in the matches array are skipped", () => {
    const junk = [{ lineIndex: 2, spans: [] }, { lineIndex: "x", spans: [] }, { lineIndex: 5, spans: [] }];
    assert.strictEqual(nextMatchLine(junk, 2), 5);
  });
});

describe("prevMatchLine", () => {
  const matches = [
    { lineIndex: 2, spans: [{ start: 0, end: 1 }] },
    { lineIndex: 5, spans: [{ start: 0, end: 1 }] },
    { lineIndex: 9, spans: [{ start: 0, end: 1 }] },
  ];

  test("finds the match strictly above the cursor", () => {
    assert.strictEqual(prevMatchLine(matches, 10), 9);
    assert.strictEqual(prevMatchLine(matches, 3), 2);
    assert.strictEqual(prevMatchLine(matches, 8), 5);
  });

  test("skips the match the cursor is sitting on", () => {
    assert.strictEqual(prevMatchLine(matches, 2), 9); // wraps to the last match
    assert.strictEqual(prevMatchLine(matches, 5), 2);
    assert.strictEqual(prevMatchLine(matches, 9), 5);
  });

  test("wraps to the last match above the first one", () => {
    assert.strictEqual(prevMatchLine(matches, 0), 9);
  });

  test("empty matches return undefined", () => {
    assert.strictEqual(prevMatchLine([], 3), undefined);
    assert.strictEqual(prevMatchLine(undefined, 3), undefined);
  });
});

describe("searchArgumentFor", () => {
  test("returns null for a closed state with no confirmed query", () => {
    for (const state of [null, undefined, {}, CLOSED]) {
      assert.strictEqual(searchArgumentFor(["alpha", "beta"], 0, state), null, `state ${JSON.stringify(state)}`);
    }
  });

  test("returns null when open is falsy and confirmedQuery is null/empty", () => {
    for (const confirmedQuery of [null, "", undefined, 42, {}]) {
      const state = { open: false, query: "irrelevant", confirmedQuery, error: null };
      assert.strictEqual(searchArgumentFor(["alpha", "beta"], 0, state), null, `confirmedQuery ${JSON.stringify(confirmedQuery)}`);
    }
  });

  test("open state: matches and counter derive from the typed query", () => {
    const lines = ["alpha", "beta", "alpha again"];
    const state = { open: true, query: "alpha", confirmedQuery: null, error: null };
    const arg = searchArgumentFor(lines, 0, state);
    assert.strictEqual(arg.open, true);
    assert.strictEqual(arg.query, "alpha");
    assert.deepStrictEqual(arg.matches, [
      { lineIndex: 0, spans: [{ start: 0, end: 5 }] },
      { lineIndex: 2, spans: [{ start: 0, end: 5 }] },
    ]);
    assert.strictEqual(arg.counter, "1/2"); // cursor above all matches → position 1
  });

  test("open state: the confirmed query is ignored in favor of the typed query", () => {
    const lines = ["foo", "bar", "foo"];
    const state = { open: true, query: "foo", confirmedQuery: "bar", error: null };
    const arg = searchArgumentFor(lines, 0, state);
    assert.strictEqual(arg.query, "foo");
    assert.deepStrictEqual(arg.matches.map((m) => m.lineIndex), [0, 2]);
  });

  test("confirmed state: the typed query is ignored and confirmedQuery is used", () => {
    const lines = ["foo", "bar", "foo"];
    const state = { open: false, query: "zzz", confirmedQuery: "foo", error: null };
    const arg = searchArgumentFor(lines, 0, state);
    assert.strictEqual(arg.open, false);
    assert.strictEqual(arg.query, "foo");
    assert.deepStrictEqual(arg.matches.map((m) => m.lineIndex), [0, 2]);
    assert.strictEqual(arg.counter, "1/2");
  });

  test("error passes through from the state (default null)", () => {
    const openStateWithError = { open: true, query: "foo", confirmedQuery: null, error: "boom" };
    assert.strictEqual(searchArgumentFor(["foo"], 0, openStateWithError).error, "boom");
    const closedStateWithError = { open: false, query: "", confirmedQuery: "foo", error: "stored" };
    assert.strictEqual(searchArgumentFor(["foo"], 0, closedStateWithError).error, "stored");
    const closedStateNoError = { open: false, query: "", confirmedQuery: "foo", error: undefined };
    assert.strictEqual(searchArgumentFor(["foo"], 0, closedStateNoError).error, null);
  });

  test("invalid regex while typing yields matches [] and a 0/0 counter", () => {
    const state = { open: true, query: "(", confirmedQuery: null, error: "Invalid regular expression" };
    const arg = searchArgumentFor(["alpha", "beta"], 0, state);
    assert.deepStrictEqual(arg.matches, []);
    assert.strictEqual(arg.counter, "0/0");
    assert.strictEqual(arg.error, "Invalid regular expression");
  });

  test("empty-line array yields matches [] and a 0/0 counter", () => {
    const state = { open: false, query: "", confirmedQuery: "foo", error: null };
    const arg = searchArgumentFor([], 0, state);
    assert.deepStrictEqual(arg.matches, []);
    assert.strictEqual(arg.counter, "0/0");
  });

  test("the counter reflects the match at-or-above the cursor", () => {
    const lines = ["foo", "bar", "foo"];
    const state = { open: false, query: "", confirmedQuery: "foo", error: null };
    assert.strictEqual(searchArgumentFor(lines, 0, state).counter, "1/2");
    assert.strictEqual(searchArgumentFor(lines, 1, state).counter, "1/2");
    assert.strictEqual(searchArgumentFor(lines, 2, state).counter, "2/2");
  });
});

describe("searchScrollOffset", () => {
  test("returns 0 when the term fits at H=0 (the gutter is preserved)", () => {
    // span {0, 10}, cols 80 → end <= cols → 0
    assert.strictEqual(searchScrollOffset({ start: 0, end: 10 }, 80, 0), 0);
    // span {30, 40}, cols 80, maxOffset 60 → end <= cols → 0 (maxOffset ignored)
    assert.strictEqual(searchScrollOffset({ start: 30, end: 40 }, 80, 60), 0);
  });

  test("centers the term on a line longer than the window", () => {
    // span {50, 70}, cols 60: term 20 wide in a 60-col window →
    // start - floor((60 - 20) / 2) = 50 - 20 = 30
    assert.strictEqual(searchScrollOffset({ start: 50, end: 70 }, 60, 88), 30);
    // span {50, 70}, cols 80: end 70 <= cols 80 → the term fits at H=0 → 0
    assert.strictEqual(searchScrollOffset({ start: 50, end: 70 }, 80, 88), 0);
  });

  test("centers a term wider than the whole window (the centered window slides across the span)", () => {
    // span {30, 150}, cols 80: term 120 wide → 30 - floor((80 - 120) / 2) = 30 - (-20) = 50
    assert.strictEqual(searchScrollOffset({ start: 30, end: 150 }, 80, 100), 50);
  });

  test("clamps at maxOffset when the centered offset exceeds it", () => {
    // span {100, 120}, cols 30: desired = 100 - floor((30 - 20) / 2) = 100 - 5 = 95 → clamp to 10
    assert.strictEqual(searchScrollOffset({ start: 100, end: 120 }, 30, 10), 10);
  });

  test("clamps at 0 when the centered offset is below zero", () => {
    // Out-of-range start (negative) so the centered window would open at a
    // negative offset → the clamp drags it to 0. A normal span never lands
    // below zero (see the clamp-at-maxOffset test).
    // span {-10, 25}, cols 20: desired = -10 - floor((20 - 35) / 2) = -10 - (-8) = -2 → 0
    assert.strictEqual(searchScrollOffset({ start: -10, end: 25 }, 20, 100), 0);
  });

  test("returns 0 for maxOffset < 0 (nothing can pan)", () => {
    // span {0, 30}, cols 20: desired = 0 - floor((20 - 30) / 2) = 0 - (-5) = 5 → clamp to 0
    assert.strictEqual(searchScrollOffset({ start: 0, end: 30 }, 20, -1), 0);
  });

  test("returns 0 for a non-finite maxOffset", () => {
    // span {50, 70}, cols 60 → end 70 > cols 60, desired = 30 → clamped to 0
    assert.strictEqual(searchScrollOffset({ start: 50, end: 70 }, 60, Infinity), 0);
    assert.strictEqual(searchScrollOffset({ start: 50, end: 70 }, 60, NaN), 0);
  });

  test("returns 0 for missing or invalid spans", () => {
    assert.strictEqual(searchScrollOffset(), 0);
    assert.strictEqual(searchScrollOffset(null, 80, 0), 0);
    assert.strictEqual(searchScrollOffset(undefined, 80, 0), 0);
    assert.strictEqual(searchScrollOffset("span", 80, 0), 0);
    assert.strictEqual(searchScrollOffset({ start: 10, end: 10 }, 80, 0), 0); // start >= end
    assert.strictEqual(searchScrollOffset({ start: 20, end: 10 }, 80, 0), 0); // start > end
    assert.strictEqual(searchScrollOffset({ start: NaN, end: 10 }, 80, 0), 0);
    assert.strictEqual(searchScrollOffset({ start: 10, end: NaN }, 80, 0), 0);
    assert.strictEqual(searchScrollOffset({ start: Infinity, end: 200 }, 80, 0), 0);
    assert.strictEqual(searchScrollOffset({ start: "x", end: 10 }, 80, 0), 0);
    assert.strictEqual(searchScrollOffset({ start: 10 }, 80, 0), 0); // missing end
  });

  test("returns 0 for invalid cols", () => {
    assert.strictEqual(searchScrollOffset({ start: 0, end: 10 }, 0, 10), 0);
    assert.strictEqual(searchScrollOffset({ start: 0, end: 10 }, -5, 10), 0);
    assert.strictEqual(searchScrollOffset({ start: 0, end: 10 }, NaN, 10), 0);
    assert.strictEqual(searchScrollOffset({ start: 0, end: 10 }, Infinity, 10), 0);
    assert.strictEqual(searchScrollOffset({ start: 0, end: 10 }, undefined, 10), 0);
  });

  test("never throws on garbage arguments", () => {
    assert.strictEqual(searchScrollOffset({}), 0);
    assert.strictEqual(searchScrollOffset(null, null, null), 0);
    assert.strictEqual(searchScrollOffset(undefined, undefined, undefined), 0);
    assert.strictEqual(searchScrollOffset(0, 0, 0), 0);
    assert.strictEqual(searchScrollOffset([], 80, 0), 0);
  });
});

describe("resolveSearchNavTarget", () => {
  // nextMatchLine is only reachable with a cursor below the match; the match
  // cursor here starts at 0 so the forward target is the match.
  test("returns { target, cursor } with the snapped cursor when the match line is navigable", () => {
    const lines = ["a", "b", "c"];
    const matches = [{ lineIndex: 1, spans: [{ start: 0, end: 1 }] }];
    const nav = resolveSearchNavTarget(lines, matches, 0, "next");
    assert.deepStrictEqual(nav, { target: 1, cursor: 1 });
  });

  test("snaps an anchor target to the nearest navigable line (forward first)", () => {
    const lines = ["a", "\x1b[2m@@ -10,4 +12,7 @@\x1b[0m", "b"];
    const matches = [{ lineIndex: 1, spans: [{ start: 0, end: 1 }] }];
    const nav = resolveSearchNavTarget(lines, matches, 0, "next");
    assert.deepStrictEqual(nav, { target: 1, cursor: 2 }, "target stays the raw anchor line; cursor snaps down");
  });

  test("snaps an anchor target backward when nothing is navigable below it", () => {
    const lines = ["a", "\x1b[2m@@ -10,4 +12,7 @@\x1b[0m"];
    const matches = [{ lineIndex: 1, spans: [{ start: 0, end: 1 }] }];
    const nav = resolveSearchNavTarget(lines, matches, 0, "next");
    assert.deepStrictEqual(nav, { target: 1, cursor: 0 }, "target stays the raw anchor line; cursor falls back up");
  });

  test("snaps a gap-marker target to the nearest navigable line", () => {
    const lines = ["a", "\x1b[2m··· 5 unchanged lines ···\x1b[0m", "b"];
    const matches = [{ lineIndex: 1, spans: [{ start: 0, end: 1 }] }];
    const nav = resolveSearchNavTarget(lines, matches, 0, "next");
    assert.deepStrictEqual(nav, { target: 1, cursor: 2 });
  });

  test("prev direction works", () => {
    const lines = ["a", "b", "c"];
    const matches = [{ lineIndex: 1, spans: [{ start: 0, end: 1 }] }];
    const nav = resolveSearchNavTarget(lines, matches, 2, "prev");
    assert.deepStrictEqual(nav, { target: 1, cursor: 1 });
  });

  test("wrap-around prev snaps the anchor target toward the travel direction (down)", () => {
    // Cursor at 0, no match above: prev wraps to the last match at line 3,
    // which is a skipped anchor — the snap travels down toward the target and
    // falls back up when nothing is navigable below it, landing at line 2.
    const lines = ["a", "b", "c", "\x1b[2m@@ -10,4 +12,7 @@\x1b[0m"];
    const matches = [{ lineIndex: 3, spans: [{ start: 0, end: 1 }] }];
    const nav = resolveSearchNavTarget(lines, matches, 0, "prev");
    assert.deepStrictEqual(nav, { target: 3, cursor: 2 });
  });

  test("prev direction snaps an anchor target toward the direction of travel (up)", () => {
    // Cursor at 2, match at 1 (anchor, skipped): the snap travels up from the
    // target so the cursor lands on the previous navigable line (0), not back
    // where it started.
    const lines = ["a", "\x1b[2m@@ -10,4 +12,7 @@\x1b[0m", "b"];
    const matches = [{ lineIndex: 1, spans: [{ start: 0, end: 1 }] }];
    const nav = resolveSearchNavTarget(lines, matches, 2, "prev");
    assert.deepStrictEqual(nav, { target: 1, cursor: 0 });
  });

  test("returns undefined when there are no matches", () => {
    assert.strictEqual(resolveSearchNavTarget(["a", "b"], [], 0, "next"), undefined);
    assert.strictEqual(resolveSearchNavTarget(["a", "b"], [], 1, "prev"), undefined);
    assert.strictEqual(resolveSearchNavTarget(["a", "b"], undefined, 0, "next"), undefined);
  });

  test("returns undefined for non-array lines or garbage input", () => {
    assert.strictEqual(resolveSearchNavTarget([], [{ lineIndex: 0, spans: [] }], 0, "next"), undefined);
    assert.strictEqual(resolveSearchNavTarget(undefined, [{ lineIndex: 0, spans: [] }], 0, "next"), undefined);
  });
});

describe("case-insensitivity", () => {
  test("all-lowercase query matches mixed-case content", () => {
    // Lines 0 and 2 contain "alpha" (case-insensitively); "beta" does not,
    // so it must not appear in the matches.
    const lines = ["Alpha", "beta", "ALPHA"];
    const { ok, matches } = findMatches(lines, "alpha");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 0, spans: [{ start: 0, end: 5 }] },
      { lineIndex: 2, spans: [{ start: 0, end: 5 }] },
    ]);
    // With all three lines carrying the term, all three match.
    const allThree = ["Alpha", "ALPHA", "alpha"];
    const result = findMatches(allThree, "alpha");
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(result.matches.map((m) => m.lineIndex), [0, 1, 2]);
  });

  test("all-lowercase query matches mixed-case content via searchArgumentFor", () => {
    const lines = ["Alpha", "beta", "ALPHA"];
    const state = { open: false, query: "", confirmedQuery: "alpha", error: null };
    const arg = searchArgumentFor(lines, 0, state);
    assert.strictEqual(arg.query, "alpha");
    assert.strictEqual(arg.matches.length, 2);
    assert.deepStrictEqual(arg.matches.map((m) => m.lineIndex), [0, 2]);
    assert.strictEqual(arg.counter, "1/2"); // cursor above all matches → position 1
  });

  test("any uppercase letter flips the search to case-sensitive", () => {
    const lines = ["alpha", "Alpha", "ALPHA"];
    const { ok, matches } = findMatches(lines, "Alpha");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 1, spans: [{ start: 0, end: 5 }] },
    ]);
    // "ALPHA" (all-uppercase query) matches only the "ALPHA" line.
    const upper = findMatches(["alpha", "ALPHA"], "ALPHA");
    assert.strictEqual(upper.ok, true);
    assert.deepStrictEqual(upper.matches, [
      { lineIndex: 1, spans: [{ start: 0, end: 5 }] },
    ]);
  });

  test("digit/punct-only queries stay case-insensitive", () => {
    const numeric = findMatches(["abc123"], "123");
    assert.strictEqual(numeric.ok, true);
    assert.deepStrictEqual(numeric.matches, [
      { lineIndex: 0, spans: [{ start: 3, end: 6 }] },
    ]);
    // "." (no letters at all) matches any character on the line.
    const dot = findMatches(["anything"], ".");
    assert.strictEqual(dot.ok, true);
    assert.strictEqual(dot.matches[0].lineIndex, 0);
    assert.strictEqual(dot.matches[0].spans.length, 8);
    assert.deepStrictEqual(dot.matches[0].spans[0], { start: 0, end: 1 });
    assert.deepStrictEqual(dot.matches[0].spans[7], { start: 7, end: 8 });
  });

  test("an uppercase letter inside a character class flips to case-sensitive", () => {
    const { ok, matches } = findMatches(["abc", "ABC"], "[A-Z]");
    assert.strictEqual(ok, true);
    // Case-insensitive "[A-Z]" would match every line; "g" flags match only "ABC".
    assert.deepStrictEqual(matches, [
      {
        lineIndex: 1,
        spans: [
          { start: 0, end: 1 },
          { start: 1, end: 2 },
          { start: 2, end: 3 },
        ],
      },
    ]);
  });

  test("an explicit case-sensitive group overrides the added i flag", () => {
    // "(?-i:foo)" carries no uppercase letter, so the flags are "gi", but the
    // inline group restores case-sensitivity for the "foo" inside it.
    const { ok, matches } = findMatches(["foo", "FOO"], "(?-i:foo)");
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(matches, [
      { lineIndex: 0, spans: [{ start: 0, end: 3 }] },
    ]);
  });

  test("searchFlagsFor sanity checks", () => {
    assert.strictEqual(searchFlagsFor("alpha"), "gi");
    assert.strictEqual(searchFlagsFor("Alpha"), "g");
    assert.strictEqual(searchFlagsFor(""), "gi");
    assert.strictEqual(searchFlagsFor("123"), "gi");
    // U+1E9E (ẞ) is an uppercase letter (Lu).
    assert.strictEqual(searchFlagsFor("ẞ"), "g");
    // Non-string and empty queries fall back to the case-insensitive flags.
    assert.strictEqual(searchFlagsFor(null), "gi");
    assert.strictEqual(searchFlagsFor(undefined), "gi");
    assert.strictEqual(searchFlagsFor(42), "gi");
  });
});
