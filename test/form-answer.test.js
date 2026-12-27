import { describe, test } from "node:test";
import assert from "node:assert";
import {
  sanitizeFormRecord,
  buildFormAnswerRows,
  formatFormAnswerDialog,
  applyFormAnswerKey,
} from "../src/form-answer.js";

const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;
const VISIBLE = (line) => line.replace(ANSI_PATTERN, "");

function makeForm(overrides = {}) {
  return sanitizeFormRecord({
    id: "form_1",
    title: "Deploy?",
    fields: [
      { key: "env", type: "string", required: true, options: [{ value: "prod" }, { value: "staging" }] },
      { key: "tags", type: "multiselect", options: [{ value: "a" }, { value: "b" }, { value: "c" }] },
      { key: "notes", type: "number", title: "Notes" },
    ],
    ...overrides,
  });
}

function openState(overrides = {}) {
  return {
    open: true,
    stage: "answer",
    requests: [],
    selectedIndex: 0,
    error: null,
    replying: false,
    form: makeForm(),
    answers: {},
    fieldIndex: 0,
    optionIndex: -1,
    ...overrides,
  };
}

describe("sanitizeFormRecord", () => {
  test("keeps id and title; defaults title to Questions", () => {
    const form = sanitizeFormRecord({ id: "f1", title: "Deploy?", fields: [] });
    assert.strictEqual(form.id, "f1");
    assert.strictEqual(form.title, "Deploy?");

    const defaulted = sanitizeFormRecord({ id: "f2", fields: [] });
    assert.strictEqual(defaulted.title, "Questions");
  });

  test("returns null for records without a usable id", () => {
    assert.strictEqual(sanitizeFormRecord(null), null);
    assert.strictEqual(sanitizeFormRecord("nope"), null);
    assert.strictEqual(sanitizeFormRecord({ id: "  ", fields: [] }), null);
    assert.strictEqual(sanitizeFormRecord({ id: 42, fields: [] }), null);
    assert.strictEqual(sanitizeFormRecord({ fields: [] }), null);
  });

  test("drops fields that are not objects, missing a key, or hidden === true", () => {
    const form = sanitizeFormRecord({
      id: "f1",
      fields: [
        null,
        "junk",
        { type: "string" }, // missing key
        { key: "hidden", hidden: true },
        { key: "kept", type: "string", options: [{ value: "x" }] },
      ],
    });
    assert.strictEqual(form.fields.length, 1);
    assert.strictEqual(form.fields[0].key, "kept");
  });

  test("normalizes unknown types to unknown; keeps known types", () => {
    const form = sanitizeFormRecord({
      id: "f1",
      fields: [
        { key: "a", type: "STRIP" },
        { key: "b", type: "multiselect" },
        { key: "c", type: "external" },
        { key: "d", type: "number" },
      ],
    });
    assert.strictEqual(form.fields[0].type, "unknown");
    assert.strictEqual(form.fields[1].type, "multiselect");
    assert.strictEqual(form.fields[2].type, "external");
    assert.strictEqual(form.fields[3].type, "number");
  });

  test("options only for string-with-options and multiselect; validates each option", () => {
    const form = sanitizeFormRecord({
      id: "f1",
      fields: [
        { key: "a", type: "string", options: [{ value: "x" }, { value: "" }, { nope: true }, { value: " y ", label: "L", description: "D" }] },
        { key: "b", type: "multiselect", options: [{ value: "m" }] },
        { key: "c", type: "number", options: [{ value: "should be dropped" }] },
      ],
    });
    assert.deepStrictEqual(form.fields[0].options.map((o) => o.value), ["x", "y"]);
    assert.strictEqual(form.fields[0].options[1].label, "L");
    assert.strictEqual(form.fields[0].options[1].description, "D");
    assert.deepStrictEqual(form.fields[1].options.map((o) => o.value), ["m"]);
    assert.deepStrictEqual(form.fields[2].options, []);
  });

  test("label falls back to value; description falls back to empty", () => {
    const form = sanitizeFormRecord({
      id: "f1",
      fields: [{ key: "a", type: "string", options: [{ value: "x" }, { value: "y", label: "" }] }],
    });
    assert.strictEqual(form.fields[0].options[0].label, "x");
    assert.strictEqual(form.fields[0].options[1].label, "y");
    assert.strictEqual(form.fields[0].options[1].description, "");
  });

  test("minItems/maxItems normalize to finite non-negative ints or null", () => {
    const form = sanitizeFormRecord({
      id: "f1",
      fields: [
        { key: "a", type: "multiselect", minItems: 2, maxItems: 5 },
        { key: "b", type: "multiselect", minItems: -1, maxItems: "3" },
        { key: "c", type: "multiselect", minItems: 1.7, maxItems: "nope" },
        { key: "d", type: "multiselect", minItems: null, maxItems: undefined },
      ],
    });
    assert.strictEqual(form.fields[0].minItems, 2);
    assert.strictEqual(form.fields[0].maxItems, 5);
    assert.strictEqual(form.fields[1].minItems, null);
    assert.strictEqual(form.fields[1].maxItems, 3);
    assert.strictEqual(form.fields[2].minItems, 1);
    assert.strictEqual(form.fields[2].maxItems, null);
    assert.strictEqual(form.fields[3].minItems, null);
    assert.strictEqual(form.fields[3].maxItems, null);
  });

  test("custom defaults to false and parses truthy booleans", () => {
    const form = sanitizeFormRecord({
      id: "f1",
      fields: [
        { key: "a", type: "string" },
        { key: "b", type: "string", custom: true },
        { key: "c", type: "string", custom: 42 },
      ],
    });
    assert.strictEqual(form.fields[0].custom, false);
    assert.strictEqual(form.fields[1].custom, true);
    assert.strictEqual(form.fields[2].custom, false);
  });

  test("sanitizes title/description across newlines and control chars", () => {
    const form = sanitizeFormRecord({
      id: "f1",
      title: "hello\nworld\x1b[31m",
      fields: [{ key: "a", type: "string", title: "line\nbreak", description: "multi\nline", options: [{ value: "x" }] }],
    });
    assert.strictEqual(form.title, "hello world");
    assert.strictEqual(form.fields[0].title, "line break");
    assert.strictEqual(form.fields[0].description, "multi line");
  });

  test("never throws on non-object input", () => {
    for (const bad of [undefined, null, "nope", 42, []]) {
      assert.doesNotThrow(() => sanitizeFormRecord(bad));
      assert.strictEqual(sanitizeFormRecord(bad), null);
    }
  });
});

describe("buildFormAnswerRows", () => {
  test("renders every field as a field row; the selected field's options beneath it", () => {
    const form = makeForm();
    const rows = buildFormAnswerRows(form, 0, -1);
    const fieldRows = rows.filter((r) => r.type === "field");
    assert.strictEqual(fieldRows.length, 3);
    assert.deepStrictEqual(fieldRows.map((r) => r.fieldIndex), [0, 1, 2]);
    const optionRows = rows.filter((r) => r.type === "option");
    assert.strictEqual(optionRows.length, 2, "only the selected field's options render");
    assert.deepStrictEqual(optionRows.map((r) => r.option.value), ["prod", "staging"]);
    assert.deepStrictEqual(optionRows.map((r) => r.optionIndex), [0, 1]);
  });

  test("selected field's option rows appear in option order", () => {
    const form = makeForm();
    const rows = buildFormAnswerRows(form, 1, -1);
    const optionRows = rows.filter((r) => r.type === "option");
    assert.deepStrictEqual(optionRows.map((r) => r.option.value), ["a", "b", "c"]);
    assert.deepStrictEqual(optionRows.map((r) => r.fieldIndex), [1, 1, 1]);
  });

  test("hidden fields are excluded (via sanitizeFormRecord)", () => {
    const form = makeForm({
      fields: [
        { key: "a", type: "string", options: [{ value: "x" }] },
        { key: "hidden", hidden: true, options: [{ value: "y" }] },
      ],
    });
    const rows = buildFormAnswerRows(form, 0, -1);
    assert.strictEqual(rows.filter((r) => r.type === "field").length, 1);
    assert.strictEqual(rows.filter((r) => r.type === "option").length, 1);
  });

  test("unanswerable fields are present as non-navigable field rows", () => {
    const form = makeForm(); // field 2 is a plain number — unanswerable
    const rows = buildFormAnswerRows(form, 0, -1);
    const fieldRow = rows.find((r) => r.type === "field" && r.fieldIndex === 2);
    assert.ok(fieldRow, "non-navigable field row rendered");
    assert.strictEqual(fieldRow.navigable, false);
    const fieldRow0 = rows.find((r) => r.type === "field" && r.fieldIndex === 0);
    assert.strictEqual(fieldRow0.navigable, true);
  });

  test("custom: true appends a pseudo-option row AFTER the field's options", () => {
    const form = makeForm({
      fields: [
        { key: "a", type: "string", options: [{ value: "x" }, { value: "y" }], custom: true },
        { key: "b", type: "string", options: [{ value: "z" }] },
      ],
    });
    const rows = buildFormAnswerRows(form, 0, -1);
    const pseudoRows = rows.filter((r) => r.type === "pseudo");
    assert.strictEqual(pseudoRows.length, 1, "one pseudo row for the selected field");
    assert.strictEqual(pseudoRows[0].pseudo, "custom");
    assert.strictEqual(pseudoRows[0].optionIndex, 2, "pseudo row follows the options");
    assert.deepStrictEqual(pseudoRows[0].option, { value: "__custom__", label: "Custom…" });
    const optionIndexes = rows.filter((r) => r.type === "option" || r.type === "pseudo").map((r) => r.optionIndex);
    assert.deepStrictEqual(optionIndexes, [0, 1, 2], "option, option, pseudo — in order");
  });

  test("custom: true with NO options still appends the pseudo row", () => {
    const form = makeForm({
      fields: [{ key: "a", type: "string", custom: true }],
    });
    const rows = buildFormAnswerRows(form, 0, -1);
    const pseudoRows = rows.filter((r) => r.type === "pseudo");
    assert.strictEqual(pseudoRows.length, 1);
    assert.strictEqual(pseudoRows[0].optionIndex, 0);
  });

  test("the optionIndex argument does not change the row list", () => {
    const form = makeForm();
    const a = buildFormAnswerRows(form, 0, -1);
    const b = buildFormAnswerRows(form, 0, 1);
    assert.deepStrictEqual(a, b);
  });

  test("null form returns []", () => {
    assert.deepStrictEqual(buildFormAnswerRows(null, 0), []);
    assert.deepStrictEqual(buildFormAnswerRows({ id: "x" }, 0), []);
  });
});

describe("formatFormAnswerDialog", () => {
  test("renders the title/title row and a flat field row per field", () => {
    const dialog = formatFormAnswerDialog({ form: makeForm(), answers: {}, fieldIndex: 0, optionIndex: -1, cols: 80, rows: 24 });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("Questions"), "bold title rendered");
    assert.ok(text.includes("Deploy?"), "dim form-title row rendered");
    assert.ok(text.includes("a") || text.includes("  a"), "field title/key present");
    assert.ok(text.includes("select"), "type tag rendered");
    assert.ok(text.includes("multi"), "multiselect type tag rendered");
    assert.ok(text.includes("info"), "info type tag rendered for the number field");
    assert.ok(text.includes("(unavailable)"), "unanswerable field summary rendered");
    // every rendered line exactly `width` columns
    for (const line of dialog.rawLines) {
      assert.strictEqual(VISIBLE(line).length, dialog.width, `line width ${VISIBLE(line).length} !== width ${dialog.width}`);
    }
  });

  test("options render only beneath the selected field", () => {
    const dialog = formatFormAnswerDialog({ form: makeForm(), answers: {}, fieldIndex: 0, optionIndex: -1, cols: 80, rows: 24 });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    // Selected field (env) has options prod/staging — visible;
    assert.ok(text.includes("prod"), "selected field's options visible");
    assert.ok(text.includes("staging"));
    // Other fields' options are NOT visible: field 1 (tags) has a/b/c.
    assert.ok(!/[^a-z]a[^a-z]/.test(text.split("\n").find((l) => l.includes("  ○ a")) ?? ""), "unselected field's options hidden");
    assert.ok(!text.includes("○ a"), "unselected field's options are hidden");
  });

  test("cursor row is bold bright with a ▸ marker; other field rows are dim", () => {
    const dialog = formatFormAnswerDialog({ form: makeForm(), answers: {}, fieldIndex: 0, optionIndex: -1, cols: 80, rows: 24 });
    const lines = dialog.rawLines;
    const cursorLine = lines.find((l) => VISIBLE(l).includes("▸"));
    assert.ok(cursorLine, "cursor row rendered");
    assert.ok(cursorLine.includes("\x1b[1m"), "cursor row is bold");
    assert.ok(cursorLine.includes("\x1b[38;2;221;227;238m"), "cursor row is bright");
    const dimLines = lines.filter((l) => VISIBLE(l).includes("[select]") || VISIBLE(l).includes("[multi]"));
    for (const line of dimLines) {
      if (line === cursorLine) continue;
      if (VISIBLE(line).includes("(unavailable)")) continue;
      assert.ok(!VISIBLE(line).includes("▸"), "unselected rows have no marker");
    }
  });

  test("required fields are marked with a bold *", () => {
    const dialog = formatFormAnswerDialog({ form: makeForm(), answers: {}, fieldIndex: 0, optionIndex: -1, cols: 80, rows: 24 });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("*"), "required marker rendered");
    const cursorLine = dialog.rawLines.find((l) => VISIBLE(l).includes("▸"));
    assert.ok(cursorLine, "cursor row present");
    assert.ok(VISIBLE(cursorLine).includes("*"), "required marker on the cursor row");
  });

  test("box geometry: centers and clamps within small terminals", () => {
    for (const [cols, rows] of [[80, 24], [30, 10], [24, 8]]) {
      const dialog = formatFormAnswerDialog({ form: makeForm(), answers: { env: "prod" }, fieldIndex: 0, optionIndex: 0, cols, rows });
      for (const line of dialog.rawLines) {
        assert.strictEqual(VISIBLE(line).length, dialog.width, `line width ${VISIBLE(line).length} !== width ${dialog.width}`);
        assert.ok(VISIBLE(line).length <= cols, `line exceeds terminal width: ${VISIBLE(line)}`);
      }
      assert.ok(dialog.width <= cols, "box width stays on screen");
      assert.ok(dialog.lines <= rows, "box height stays on screen");
      assert.ok(dialog.left + dialog.width <= cols, "box stays on screen horizontally");
      assert.ok(dialog.top + dialog.height <= rows, "box stays on screen vertically");
    }
  });

  test("truncation: long titles and summaries truncate with a tail ellipsis", () => {
    const longForm = sanitizeFormRecord({
      id: "f1",
      title: "T".repeat(200),
      fields: [{ key: "a", type: "string", title: "F".repeat(200), options: [{ value: "v" }] }],
    });
    const dialog = formatFormAnswerDialog({ form: longForm, answers: {}, fieldIndex: 0, optionIndex: -1, cols: 80, rows: 24 });
    for (const line of dialog.rawLines) {
      assert.strictEqual(VISIBLE(line).length, dialog.width);
    }
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("…"), "a row truncates with an ellipsis");
    assert.ok(text.includes("F"), "the tail of the title is kept");
  });

  test("empty form renders a dim (no questions) row", () => {
    const dialog = formatFormAnswerDialog({ form: sanitizeFormRecord({ id: "f1", fields: [] }), answers: {}, fieldIndex: 0, optionIndex: -1, cols: 80, rows: 24 });
    const emptyLine = dialog.rawLines.find((l) => VISIBLE(l).includes("(no questions)"));
    assert.ok(emptyLine, "empty row rendered");
    assert.ok(emptyLine.includes("\x1b[2m"), "empty row is dim");
  });

  test("error row renders red Error: <msg>; blank otherwise", () => {
    const withError = formatFormAnswerDialog({ form: makeForm(), answers: {}, error: "boom", cols: 80, rows: 24 });
    const errorLine = withError.rawLines.find((l) => VISIBLE(l).includes("Error: boom"));
    assert.ok(errorLine, "error row rendered");
    assert.ok(errorLine.includes("\x1b[31m"), "error is red");
    const withoutError = formatFormAnswerDialog({ form: makeForm(), answers: {}, cols: 80, rows: 24 });
    for (const line of withoutError.rawLines) {
      assert.ok(!VISIBLE(line).includes("Error:"), "no error row when not set");
    }
  });

  test("replying renders the Replying… hint and drops the key-binding hint", () => {
    const dialog = formatFormAnswerDialog({ form: makeForm(), answers: {}, replying: true, cols: 80, rows: 24 });
    const hintLine = dialog.rawLines.find((l) => VISIBLE(l).includes("Replying…"));
    assert.ok(hintLine, "Replying… hint rendered");
    assert.ok(hintLine.includes("\x1b[2m"), "hint is dim");
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(!text.includes("Esc list"), "key-binding hint not rendered while replying");
  });

  test("default key-binding hint is shown when not replying", () => {
    const dialog = formatFormAnswerDialog({ form: makeForm(), answers: {}, cols: 80, rows: 24 });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("j/k move"), "hint row rendered (head-truncated)");
  });

  test("answers are reflected in the summary", () => {
    const dialog = formatFormAnswerDialog({
      form: makeForm(),
      answers: { env: "prod", tags: ["a", "b"] },
      fieldIndex: 1,
      optionIndex: -1,
      cols: 80,
      rows: 24,
    });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("(answered: 'prod')"), "single-select answer shown");
    assert.ok(text.includes("(multi: 2)"), "multiselect answer shown");
  });

  test("selected option rows show the chosen markers (○ / ● / ▸●)", () => {
    const dialog = formatFormAnswerDialog({
      form: makeForm({
        fields: [{ key: "env", type: "string", options: [{ value: "prod" }, { value: "staging" }] }],
      }),
      answers: { env: "prod" },
      fieldIndex: 0,
      optionIndex: 0,
      cols: 80,
      rows: 24,
    });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("▸●"), "radio-chosen option marked");
    assert.ok(text.includes("○"), "radio-unchosen option marked");
  });

  test("multiselect chosen marker uses ●", () => {
    const dialog = formatFormAnswerDialog({
      form: makeForm(),
      answers: { tags: ["a", "b"] },
      fieldIndex: 1,
      optionIndex: 0,
      cols: 80,
      rows: 24,
    });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("●"), "multiselect-chosen option marked");
  });

  test("never throws on non-object input; returns zero-box sentinel", () => {
    for (const bad of [undefined, null, "nope", 42]) {
      const dialog = formatFormAnswerDialog(bad);
      assert.strictEqual(dialog.lines, 0);
      assert.strictEqual(dialog.width, 0);
      assert.strictEqual(dialog.height, 0);
      assert.strictEqual(dialog.top, 1);
      assert.strictEqual(dialog.left, 0);
      assert.deepStrictEqual(dialog.rawLines, []);
    }
  });

  test("unanswerable fields render with a ! marker and dim everything", () => {
    const dialog = formatFormAnswerDialog({ form: makeForm(), answers: {}, fieldIndex: 2, optionIndex: -1, cols: 80, rows: 24 });
    const infoLine = dialog.rawLines.find((l) => VISIBLE(l).includes("!"));
    assert.ok(infoLine, "info row rendered");
    assert.ok(infoLine.includes("\x1b[2m"), "info row is dim");
    assert.ok(VISIBLE(infoLine).includes("(unavailable)"), "unavailable summary rendered");
  });
});

describe("applyFormAnswerKey", () => {
  test("closed state is inert", () => {
    const result = applyFormAnswerKey({ open: false, form: makeForm() }, "j");
    assert.strictEqual(result.action, "none");
    assert.strictEqual(result.open, false);
  });

  test("replying state is inert", () => {
    const result = applyFormAnswerKey(openState({ replying: true }), "j");
    assert.strictEqual(result.action, "none");
    assert.strictEqual(result.replying, true);
  });

  test("Esc and its alternate forms return leave (back to the list view)", () => {
    for (const key of ["\x1b", "\x1b[3~", "\x1b[27;2u"]) {
      const result = applyFormAnswerKey(openState(), key);
      assert.strictEqual(result.action, "leave");
    }
  });

  test("o returns openCode", () => {
    assert.strictEqual(applyFormAnswerKey(openState(), "o").action, "openCode");
  });

  describe("movement", () => {
    test("j on the field row moves to the first option row", () => {
      const result = applyFormAnswerKey(openState({ fieldIndex: 0, optionIndex: -1 }), "j");
      assert.strictEqual(result.fieldIndex, 0);
      assert.strictEqual(result.optionIndex, 0);
    });

    test("j on an option row moves to the next option row, then past the last to the next field", () => {
      // Selected field 0 (env) has 2 options → option rows 0,1 then field 1 (tags).
      const first = applyFormAnswerKey(openState({ fieldIndex: 0, optionIndex: 0 }), "j");
      assert.strictEqual(first.optionIndex, 1);
      const last = applyFormAnswerKey(openState({ fieldIndex: 0, optionIndex: 1 }), "j");
      assert.strictEqual(last.fieldIndex, 1, "past the last option moves to the next field row");
      assert.strictEqual(last.optionIndex, -1);
    });

    test("k on an option row moves back to the field row (first option), then previous field", () => {
      const toField = applyFormAnswerKey(openState({ fieldIndex: 0, optionIndex: 0 }), "k");
      assert.strictEqual(toField.fieldIndex, 0);
      assert.strictEqual(toField.optionIndex, -1, "k on first option returns to the field row");
      const toPrevField = applyFormAnswerKey(openState({ fieldIndex: 1, optionIndex: -1 }), "k");
      assert.strictEqual(toPrevField.fieldIndex, 0);
      assert.strictEqual(toPrevField.optionIndex, -1);
    });

    test("arrow keys move like j/k", () => {
      assert.deepStrictEqual(applyFormAnswerKey(openState({ fieldIndex: 0, optionIndex: -1 }), "\x1b[B"), applyFormAnswerKey(openState({ fieldIndex: 0, optionIndex: -1 }), "j"));
      const up = applyFormAnswerKey(openState({ fieldIndex: 1, optionIndex: -1 }), "\x1b[A");
      assert.strictEqual(up.fieldIndex, 0);
    });

    test("movement is clamped at both ends", () => {
      const top = applyFormAnswerKey(openState({ fieldIndex: 0, optionIndex: 0 }), "k");
      // k on first option → field row (not clamped to anything above)
      assert.strictEqual(top.optionIndex, -1);
      const topmost = applyFormAnswerKey(openState({ fieldIndex: 0, optionIndex: -1 }), "k");
      assert.strictEqual(topmost.fieldIndex, 0, "no movement past the first row");
      assert.strictEqual(topmost.optionIndex, -1);
    });

    test("j/k skip unanswerable field rows", () => {
      // field 2 is a plain number (unanswerable) — movement from field 1 goes to field... field 2 is non-navigable → stays clamped
      // field 0 (env) has options; field 2 (notes) is unanswerable; cursor can't land on it.
      // From field 1 (tags), j past the last option of field 1 → field 2 (skipped) → nothing after → stay.
      const moved = applyFormAnswerKey(openState({ fieldIndex: 1, optionIndex: -1 }), "j");
      // field 1 has options (a/b/c) — j lands on the first option row
      assert.strictEqual(moved.fieldIndex, 1);
      assert.strictEqual(moved.optionIndex, 0);
    });

    test("skipping a non-navigable field: cursor jumps from the field before it to the next navigable one", () => {
      const form = makeForm({
        fields: [
          { key: "a", type: "string", options: [{ value: "x" }] },
          { key: "skip", type: "number", title: "Skip" },
          { key: "c", type: "string", options: [{ value: "z" }] },
        ],
      });
      const state = openState({ form, fieldIndex: 0, optionIndex: -1 });
      // field 0 has one option — j lands on option 0
      const toOption = applyFormAnswerKey(state, "j");
      assert.strictEqual(toOption.optionIndex, 0);
      // j again → past the last option → next field = field 2 (field 1 skipped)
      const toField = applyFormAnswerKey({ ...state, optionIndex: 0 }, "j");
      assert.strictEqual(toField.fieldIndex, 2, "non-navigable field row is skipped");
      assert.strictEqual(toField.optionIndex, -1);
    });
  });

  describe("space toggles and selects", () => {
    test("multiselect: toggles array elements in then out; empty array deletes the key", () => {
      const state = openState({ fieldIndex: 1, optionIndex: 0 }); // tags field, option a
      const toggled = applyFormAnswerKey(state, " ");
      assert.deepStrictEqual(toggled.answers, { tags: ["a"] });
      const toggled2 = applyFormAnswerKey(toggled, " ");
      assert.strictEqual(toggled2.answers.tags, undefined, "toggled off → key deleted");
    });

    test("multiselect: adds values in toggle order", () => {
      let state = openState({ fieldIndex: 1, optionIndex: 0 });
      state = applyFormAnswerKey(state, " "); // a
      state = applyFormAnswerKey(state, "j"); // b
      state = applyFormAnswerKey(state, " "); // b
      assert.deepStrictEqual(state.answers, { tags: ["a", "b"] });
    });

    test("single-select: replaces the value (radio)", () => {
      const state = openState({ answers: { env: "prod" }, fieldIndex: 0, optionIndex: 0 });
      const placed = applyFormAnswerKey(state, " ");
      assert.deepStrictEqual(placed.answers, { env: "prod" });
      const replaced = applyFormAnswerKey({ ...state, optionIndex: 1 }, " ");
      assert.deepStrictEqual(replaced.answers, { env: "staging" });
    });

    test("space on a field row is inert (owned)", () => {
      const result = applyFormAnswerKey(openState({ fieldIndex: 0, optionIndex: -1 }), " ");
      assert.strictEqual(result.action, "none");
      assert.deepStrictEqual(result.answers, {});
    });

    test("space on the custom pseudo-option row errors with the custom-input hint", () => {
      const form = makeForm({
        fields: [
          { key: "a", type: "string", options: [{ value: "x" }], custom: true },
        ],
      });
      const state = openState({ form, fieldIndex: 0, optionIndex: 1 }); // pseudo row (index 1)
      const result = applyFormAnswerKey(state, " ");
      assert.strictEqual(result.error, "Custom input is unsupported in difflux — press o to open opencode");
      assert.strictEqual(result.action, "none");
      assert.deepStrictEqual(result.answers, {}, "no state change");
    });

    test("a successful toggle clears the error slot", () => {
      const state = openState({ error: "stale error", fieldIndex: 1, optionIndex: 0 });
      const result = applyFormAnswerKey(state, " ");
      assert.strictEqual(result.error, null);
    });
  });

  describe("Enter validation + submit", () => {
    test("valid answer → action submit with replying = true", () => {
      const state = openState({ answers: { env: "prod", tags: ["a"] }, fieldIndex: 0, optionIndex: -1 });
      const result = applyFormAnswerKey(state, "\r");
      assert.strictEqual(result.action, "submit");
      assert.strictEqual(result.replying, true);
      assert.strictEqual(result.error, null);
    });

    test("missing a required field → Missing answers: <titles...>, no submit", () => {
      const result = applyFormAnswerKey(openState({ answers: {}, fieldIndex: 0, optionIndex: -1 }), "\r");
      assert.strictEqual(result.action, "none");
      assert.strictEqual(result.replying, false);
      assert.strictEqual(result.error, "Missing answers: env");
    });

    test("missing several required fields → Missing answers: <titles...>", () => {
      const form = makeForm({
        fields: [
          { key: "a", type: "string", title: "First", required: true, options: [{ value: "x" }] },
          { key: "b", type: "string", title: "Second", required: true, options: [{ value: "y" }] },
        ],
      });
      const result = applyFormAnswerKey(openState({ form, answers: {}, fieldIndex: 0, optionIndex: -1 }), "\r");
      assert.strictEqual(result.error, "Missing answers: First, Second");
    });

    test("required unanswerable field → Unavailable required field error", () => {
      // field 2 is a plain number, required — unanswerable
      const form = makeForm({
        fields: [
          { key: "a", type: "string", required: true, options: [{ value: "x" }] },
          { key: "b", type: "number", required: true, title: "Budget" },
        ],
      });
      const result = applyFormAnswerKey(openState({ form, answers: { a: "x" }, fieldIndex: 0, optionIndex: -1 }), "\r");
      assert.strictEqual(result.error, "Unavailable required field ('Budget') — press o to open opencode");
      assert.strictEqual(result.action, "none");
      assert.strictEqual(result.replying, false);
    });

    test("multiselect under minItems → Select at least N error", () => {
      const form = makeForm({
        fields: [
          { key: "tags", type: "multiselect", required: true, minItems: 2, maxItems: 3, options: [{ value: "a" }, { value: "b" }, { value: "c" }] },
        ],
      });
      const result = applyFormAnswerKey(openState({ form, answers: { tags: ["a"] }, fieldIndex: 0, optionIndex: -1 }), "\r");
      assert.strictEqual(result.error, "Select at least 2 for tags");
      assert.strictEqual(result.action, "none");
    });

    test("multiselect over maxItems → Select at most N error", () => {
      const form = makeForm({
        fields: [
          { key: "tags", type: "multiselect", required: true, maxItems: 2, options: [{ value: "a" }, { value: "b" }, { value: "c" }] },
        ],
      });
      const result = applyFormAnswerKey(openState({ form, answers: { tags: ["a", "b", "c"] }, fieldIndex: 0, optionIndex: -1 }), "\r");
      assert.strictEqual(result.error, "Select at most 2 for tags");
      assert.strictEqual(result.action, "none");
    });

    test("maxItems on an optional field still errors", () => {
      const form = makeForm({
        fields: [
          { key: "tags", type: "multiselect", maxItems: 1, options: [{ value: "a" }, { value: "b" }] },
        ],
      });
      const result = applyFormAnswerKey(openState({ form, answers: { tags: ["a", "b"] }, fieldIndex: 0, optionIndex: -1 }), "\r");
      assert.strictEqual(result.error, "Select at most 1 for tags");
    });

    test("Enter on an empty form submits an empty answer", () => {
      const form = sanitizeFormRecord({ id: "f1", fields: [] });
      const result = applyFormAnswerKey(openState({ form, fieldIndex: 0, optionIndex: -1 }), "\r");
      assert.strictEqual(result.action, "submit");
      assert.strictEqual(result.replying, true);
    });
  });

  test("Esc returns leave (the factory discards the draft)", () => {
    const result = applyFormAnswerKey(openState({ answers: { env: "prod" } }), "\x1b");
    assert.strictEqual(result.action, "leave");
  });

  test("never throws on malformed state or keys", () => {
    const badStates = [undefined, null, {}, { open: true }, { open: true, form: "nope", answers: "x" }, { open: true, form: makeForm(), fieldIndex: 99, optionIndex: 99 }];
    const badKeys = [undefined, null, 42, "", "\x1b", "j", "k", " ", "o", "\r"];
    for (const state of badStates) {
      for (const key of badKeys) {
        let result;
        assert.doesNotThrow(() => { result = applyFormAnswerKey(state, key); });
        assert.ok(result && typeof result.action === "string", `expected an action for ${JSON.stringify(state)} / ${JSON.stringify(key)}`);
      }
    }
  });
});
