import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { detectLanguage, highlightLine } from "../src/highlight.js";

const RED = "\x1b[31m";
const BOLD_BLUE = "\x1b[1;34m";
const YELLOW = "\x1b[33m";
const MAGENTA = "\x1b[35m";
const CYAN = "\x1b[36m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

describe("detectLanguage", () => {
  test("maps every supported extension to its language", () => {
    const javascript = ["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx"];
    for (const ext of javascript) {
      assert.strictEqual(detectLanguage(`file.${ext}`), "javascript", `.${ext} should map to javascript`);
    }
    assert.strictEqual(detectLanguage("file.json"), "json");
    for (const ext of ["clj", "cljs", "cljc", "edn"]) {
      assert.strictEqual(detectLanguage(`file.${ext}`), "clojure", `.${ext} should map to clojure`);
    }
    assert.strictEqual(detectLanguage("file.rs"), "rust");
    for (const ext of ["py", "pyi"]) {
      assert.strictEqual(detectLanguage(`file.${ext}`), "python", `.${ext} should map to python`);
    }
    for (const ext of ["sh", "bash", "zsh", "bashrc", "ksh"]) {
      assert.strictEqual(detectLanguage(`file.${ext}`), "bash", `.${ext} should map to bash`);
    }
    assert.strictEqual(detectLanguage("file.lua"), "lua");
    assert.strictEqual(detectLanguage("file.swift"), "swift");
  });

  test("returns null for unknown extensions", () => {
    assert.strictEqual(detectLanguage("file.md"), null);
    assert.strictEqual(detectLanguage("file.txt"), null);
    assert.strictEqual(detectLanguage("file.css"), null);
    assert.strictEqual(detectLanguage("file.yaml"), null);
  });

  test("returns null for paths with no extension", () => {
    assert.strictEqual(detectLanguage("file"), null);
    assert.strictEqual(detectLanguage("dir.with.dots/file"), null);
  });

  test("returns null for empty and non-string input", () => {
    assert.strictEqual(detectLanguage(""), null);
    assert.strictEqual(detectLanguage(undefined), null);
    assert.strictEqual(detectLanguage(null), null);
    assert.strictEqual(detectLanguage(42), null);
  });

  test("matches extensions case-insensitively", () => {
    assert.strictEqual(detectLanguage("X.TS"), "javascript");
    assert.strictEqual(detectLanguage("X.RS"), "rust");
    assert.strictEqual(detectLanguage("X.JSON"), "json");
    assert.strictEqual(detectLanguage("X.CLJ"), "clojure");
    assert.strictEqual(detectLanguage("X.SWIFT"), "swift");
  });

  test("uses the last dot in the path", () => {
    assert.strictEqual(detectLanguage("src/deep/nested/file.ts"), "javascript");
    assert.strictEqual(detectLanguage("file.test.ts"), "javascript");
    assert.strictEqual(detectLanguage("file.data.json"), "json");
  });
});

describe("highlightLine javascript", () => {
  const lang = "javascript";

  test("keywords render BOLD_BLUE", () => {
    assert.strictEqual(highlightLine("const x = 1;", lang), `${BOLD_BLUE}const${RESET} x = ${MAGENTA}1${RESET};`);
    assert.strictEqual(highlightLine("let y = 2;", lang), `${BOLD_BLUE}let${RESET} y = ${MAGENTA}2${RESET};`);
    assert.strictEqual(highlightLine("return x;", lang), `${BOLD_BLUE}return${RESET} x;`);
  });

  test("strings render YELLOW (single, double, backtick)", () => {
    assert.strictEqual(highlightLine("'hello'", lang), `${YELLOW}'hello'${RESET}`);
    assert.strictEqual(highlightLine('"hello"', lang), `${YELLOW}"hello"${RESET}`);
    assert.strictEqual(highlightLine("`hello`", lang), `${YELLOW}\`hello\`${RESET}`);
  });

  test("comments render DIM (line and block)", () => {
    assert.strictEqual(highlightLine("// a comment", lang), `${DIM}// a comment${RESET}`);
    assert.strictEqual(highlightLine("/* a block comment */", lang), `${DIM}/* a block comment */${RESET}`);
  });

  test("numbers render MAGENTA (decimal, hex, float)", () => {
    assert.strictEqual(highlightLine("42", lang), `${MAGENTA}42${RESET}`);
    assert.strictEqual(highlightLine("0x1F", lang), `${MAGENTA}0x1F${RESET}`);
    assert.strictEqual(highlightLine("1.5", lang), `${MAGENTA}1.5${RESET}`);
    assert.strictEqual(highlightLine("const x = 0x1F;", lang), `${BOLD_BLUE}const${RESET} x = ${MAGENTA}0x1F${RESET};`);
  });

  test("function calls render CYAN", () => {
    assert.strictEqual(highlightLine("foo()", lang), `${CYAN}foo${RESET}()`);
    assert.strictEqual(highlightLine("fn!()", lang), `${CYAN}fn${RESET}!()`);
  });

  test("Capitalized identifiers render BOLD (type)", () => {
    assert.strictEqual(highlightLine("Foo", lang), `${BOLD}Foo${RESET}`);
  });

  test("plain text stays uncolored", () => {
    assert.strictEqual(highlightLine("hello world", lang), "hello world");
  });
});

describe("highlightLine json", () => {
  const lang = "json";

  test("key string (followed by colon) renders BOLD", () => {
    assert.strictEqual(highlightLine('"name": "value"', lang), `${BOLD}"name"${RESET}: ${YELLOW}"value"${RESET}`);
  });

  test("value string renders YELLOW", () => {
    assert.strictEqual(highlightLine('"hello"', lang), `${YELLOW}"hello"${RESET}`);
  });

  test("true/false/null render BOLD_BLUE", () => {
    assert.strictEqual(highlightLine("true", lang), `${BOLD_BLUE}true${RESET}`);
    assert.strictEqual(highlightLine("false", lang), `${BOLD_BLUE}false${RESET}`);
    assert.strictEqual(highlightLine("null", lang), `${BOLD_BLUE}null${RESET}`);
  });

  test("numbers render MAGENTA", () => {
    assert.strictEqual(highlightLine("42", lang), `${MAGENTA}42${RESET}`);
  });

  test("other tokens stay plain", () => {
    assert.strictEqual(highlightLine("abc", lang), "abc");
  });
});

describe("highlightLine clojure", () => {
  const lang = "clojure";

  test("semicolon comments render DIM", () => {
    assert.strictEqual(highlightLine("; a comment", lang), `${DIM}; a comment${RESET}`);
  });

  test("strings render YELLOW", () => {
    assert.strictEqual(highlightLine('"hello"', lang), `${YELLOW}"hello"${RESET}`);
  });

  test(":-keywords render BOLD_BLUE", () => {
    assert.strictEqual(highlightLine(":foo", lang), `${BOLD_BLUE}:foo${RESET}`);
    assert.strictEqual(highlightLine(":foo/bar", lang), `${BOLD_BLUE}:foo/bar${RESET}`);
  });

  test("#-reader macros render BOLD_BLUE", () => {
    assert.strictEqual(highlightLine("#inst", lang), `${BOLD_BLUE}#inst${RESET}`);
  });

  test("numbers render MAGENTA", () => {
    assert.strictEqual(highlightLine("42", lang), `${MAGENTA}42${RESET}`);
  });

  test("symbols/plain tokens stay uncolored", () => {
    assert.strictEqual(highlightLine("foo", lang), "foo");
  });
});

describe("highlightLine rust", () => {
  const lang = "rust";

  test("keywords render BOLD_BLUE", () => {
    assert.strictEqual(highlightLine("let x = 1;", lang), `${BOLD_BLUE}let${RESET} x = ${MAGENTA}1${RESET};`);
    assert.strictEqual(highlightLine("fn foo() {}", lang), `${BOLD_BLUE}fn${RESET} ${CYAN}foo${RESET}() {}`);
    assert.strictEqual(highlightLine("pub use crate::main;", lang), `${BOLD_BLUE}pub${RESET} ${BOLD_BLUE}use${RESET} ${BOLD_BLUE}crate${RESET}::main;`);
  });

  test("strings render YELLOW (regular and raw)", () => {
    assert.strictEqual(highlightLine('"hello"', lang), `${YELLOW}"hello"${RESET}`);
    assert.strictEqual(highlightLine('r"hello"', lang), `${YELLOW}r"hello"${RESET}`);
    assert.strictEqual(highlightLine('r#"hello"#', lang), `${YELLOW}r#"hello"#${RESET}`);
  });

  test("comments render DIM", () => {
    assert.strictEqual(highlightLine("// a comment", lang), `${DIM}// a comment${RESET}`);
  });

  test("numbers render MAGENTA (incl. size suffixes)", () => {
    assert.strictEqual(highlightLine("42", lang), `${MAGENTA}42${RESET}`);
    assert.strictEqual(highlightLine("42u32", lang), `${MAGENTA}42u32${RESET}`);
    assert.strictEqual(highlightLine("1.5f64", lang), `${MAGENTA}1.5f64${RESET}`);
  });

  test("function calls and macros render CYAN", () => {
    assert.strictEqual(highlightLine("foo()", lang), `${CYAN}foo${RESET}()`);
    assert.strictEqual(highlightLine("println!()", lang), `${CYAN}println${RESET}!()`);
  });

  test("lifetimes render BOLD (type)", () => {
    assert.strictEqual(highlightLine("'a", lang), `${BOLD}'a${RESET}`);
  });

  test("attributes render BOLD_BLUE (keyword)", () => {
    assert(highlightLine("#[derive(Debug)]", lang).includes(`${BOLD_BLUE}#[${RESET}`));
  });
});

describe("highlightLine python", () => {
  const lang = "python";

  test("keywords render BOLD_BLUE", () => {
    assert.strictEqual(highlightLine("def foo():", lang), `${BOLD_BLUE}def${RESET} ${CYAN}foo${RESET}():`);
    assert.strictEqual(highlightLine("import os", lang), `${BOLD_BLUE}import${RESET} os`);
    assert.strictEqual(highlightLine("return None", lang), `${BOLD_BLUE}return${RESET} ${BOLD_BLUE}None${RESET}`);
  });

  test("strings render YELLOW (plain, f-string, triple-quoted, single-quoted)", () => {
    assert.strictEqual(highlightLine('"hello"', lang), `${YELLOW}"hello"${RESET}`);
    assert.strictEqual(highlightLine("f\"hello {name}\"", lang), `${YELLOW}f"hello {name}"${RESET}`);
    assert.strictEqual(highlightLine("'''doc'''", lang), `${YELLOW}'''doc'''${RESET}`);
    assert.strictEqual(highlightLine("'hello'", lang), `${YELLOW}'hello'${RESET}`);
  });

  test("triple-quoted string renders as ONE YELLOW block", () => {
    assert.strictEqual(highlightLine('"""doc"""', lang), `${YELLOW}"""doc"""${RESET}`);
  });

  test("comments render DIM", () => {
    assert.strictEqual(highlightLine("# a comment", lang), `${DIM}# a comment${RESET}`);
  });

  test("numbers render MAGENTA", () => {
    assert.strictEqual(highlightLine("42", lang), `${MAGENTA}42${RESET}`);
    assert.strictEqual(highlightLine("0x1F", lang), `${MAGENTA}0x1F${RESET}`);
  });

  test("function calls render CYAN", () => {
    assert.strictEqual(highlightLine("print(x)", lang), `${CYAN}print${RESET}(x)`);
  });

  test("Capitalized identifiers render BOLD (type)", () => {
    assert.strictEqual(highlightLine("Foo", lang), `${BOLD}Foo${RESET}`);
  });

  test("plain text stays uncolored", () => {
    assert.strictEqual(highlightLine("hello world", lang), "hello world");
  });
});

describe("highlightLine bash", () => {
  const lang = "bash";

  test("keywords render BOLD_BLUE", () => {
    assert.strictEqual(highlightLine("if then", lang), `${BOLD_BLUE}if${RESET} ${BOLD_BLUE}then${RESET}`);
    assert.strictEqual(highlightLine("for i in 1 2 3; do done", lang), `${BOLD_BLUE}for${RESET} i ${BOLD_BLUE}in${RESET} ${MAGENTA}1${RESET} ${MAGENTA}2${RESET} ${MAGENTA}3${RESET}; ${BOLD_BLUE}do${RESET} ${BOLD_BLUE}done${RESET}`);
  });

  test("strings render YELLOW (double-quoted, single-quoted)", () => {
    assert.strictEqual(highlightLine('"hello"', lang), `${YELLOW}"hello"${RESET}`);
    assert.strictEqual(highlightLine("'hello'", lang), `${YELLOW}'hello'${RESET}`);
  });

  test("comments render DIM", () => {
    assert.strictEqual(highlightLine("# a comment", lang), `${DIM}# a comment${RESET}`);
  });

  test("numbers render MAGENTA", () => {
    assert.strictEqual(highlightLine("42", lang), `${MAGENTA}42${RESET}`);
  });

  test("function calls render CYAN", () => {
    assert.strictEqual(highlightLine("foo() {", lang), `${CYAN}foo${RESET}() {`);
    assert.strictEqual(highlightLine("echo done", lang), `echo ${BOLD_BLUE}done${RESET}`);
  });

  test("Capitalized identifiers render BOLD (type)", () => {
    assert.strictEqual(highlightLine("Foo", lang), `${BOLD}Foo${RESET}`);
  });

  test("plain text stays uncolored", () => {
    assert.strictEqual(highlightLine("hello world", lang), "hello world");
  });
});

describe("highlightLine lua", () => {
  const lang = "lua";

  test("keywords render BOLD_BLUE", () => {
    assert.strictEqual(highlightLine("local x = 1", lang), `${BOLD_BLUE}local${RESET} x = ${MAGENTA}1${RESET}`);
    assert.strictEqual(highlightLine("return nil", lang), `${BOLD_BLUE}return${RESET} ${BOLD_BLUE}nil${RESET}`);
  });

  test("strings render YELLOW (long-bracket, double-quoted, single-quoted)", () => {
    assert.strictEqual(highlightLine('[[hello]]', lang), `${YELLOW}[[hello]]${RESET}`);
    assert.strictEqual(highlightLine('"hello"', lang), `${YELLOW}"hello"${RESET}`);
    assert.strictEqual(highlightLine("'hello'", lang), `${YELLOW}'hello'${RESET}`);
  });

  test("comments render DIM", () => {
    assert.strictEqual(highlightLine("-- a comment", lang), `${DIM}-- a comment${RESET}`);
  });

  test("numbers render MAGENTA (decimal, hex, float)", () => {
    assert.strictEqual(highlightLine("42", lang), `${MAGENTA}42${RESET}`);
    assert.strictEqual(highlightLine("0x1F", lang), `${MAGENTA}0x1F${RESET}`);
    assert.strictEqual(highlightLine("1.5", lang), `${MAGENTA}1.5${RESET}`);
  });

  test("function calls render CYAN", () => {
    assert.strictEqual(highlightLine("print(x)", lang), `${CYAN}print${RESET}(x)`);
  });

  test("Capitalized identifiers render BOLD (type)", () => {
    assert.strictEqual(highlightLine("Foo", lang), `${BOLD}Foo${RESET}`);
  });

  test("plain text stays uncolored", () => {
    assert.strictEqual(highlightLine("hello world", lang), "hello world");
  });
});

describe("highlightLine swift", () => {
  const lang = "swift";

  test("keywords render BOLD_BLUE", () => {
    assert.strictEqual(highlightLine("let x = 1", lang), `${BOLD_BLUE}let${RESET} x = ${MAGENTA}1${RESET}`);
    assert.strictEqual(highlightLine("func foo() -> Int {}", lang), `${BOLD_BLUE}func${RESET} ${CYAN}foo${RESET}() -> ${BOLD}Int${RESET} {}`);
    assert.strictEqual(highlightLine("import Foundation", lang), `${BOLD_BLUE}import${RESET} ${BOLD}Foundation${RESET}`);
  });

  test("strings render YELLOW (regular, char literal, raw, triple-quoted, raw triple-quoted)", () => {
    assert.strictEqual(highlightLine('"hello"', lang), `${YELLOW}"hello"${RESET}`);
    assert.strictEqual(highlightLine("'c'", lang), `${YELLOW}'c'${RESET}`);
    assert.strictEqual(highlightLine('#"hello"#', lang), `${YELLOW}#"hello"#${RESET}`);
    assert.strictEqual(highlightLine('"""doc"""', lang), `${YELLOW}"""doc"""${RESET}`);
    assert.strictEqual(highlightLine('#"""raw doc"""#', lang), `${YELLOW}#"""raw doc"""#${RESET}`);
  });

  test("comments render DIM (line and block)", () => {
    assert.strictEqual(highlightLine("// a comment", lang), `${DIM}// a comment${RESET}`);
    assert.strictEqual(highlightLine("/* block */", lang), `${DIM}/* block */${RESET}`);
  });

  test("numbers render MAGENTA (decimal, float, hex, float with exponent)", () => {
    assert.strictEqual(highlightLine("42", lang), `${MAGENTA}42${RESET}`);
    assert.strictEqual(highlightLine("1.5", lang), `${MAGENTA}1.5${RESET}`);
    assert.strictEqual(highlightLine("0x1F", lang), `${MAGENTA}0x1F${RESET}`);
    assert.strictEqual(highlightLine("1.5e-3", lang), `${MAGENTA}1.5e-3${RESET}`);
  });

  test("function calls render CYAN", () => {
    assert.strictEqual(highlightLine("foo()", lang), `${CYAN}foo${RESET}()`);
  });

  test("Capitalized identifiers render BOLD (type)", () => {
    assert.strictEqual(highlightLine("struct Foo {", lang), `${BOLD_BLUE}struct${RESET} ${BOLD}Foo${RESET} {`);
  });

  test("attributes render BOLD_BLUE (keyword)", () => {
    assert.strictEqual(highlightLine("@main struct Foo {}", lang), `${BOLD_BLUE}@main${RESET} ${BOLD_BLUE}struct${RESET} ${BOLD}Foo${RESET} {}`);
    assert.strictEqual(highlightLine("@escaping", lang), `${BOLD_BLUE}@escaping${RESET}`);
  });

  test("#directives render BOLD_BLUE (keyword)", () => {
    assert.strictEqual(highlightLine("#if DEBUG", lang), `${BOLD_BLUE}#if${RESET} ${BOLD}DEBUG${RESET}`);
  });

  test("plain text stays uncolored", () => {
    assert.strictEqual(highlightLine("x", lang), "x");
    assert.strictEqual(highlightLine("hello world", lang), "hello world");
  });
});

describe("highlightLine fallbacks", () => {
  test("unknown language returns the text unchanged", () => {
    assert.strictEqual(highlightLine("const x = 1;", "cobol"), "const x = 1;");
    assert.strictEqual(highlightLine("hello", "unknownLang"), "hello");
  });

  test("empty input returns empty string", () => {
    assert.strictEqual(highlightLine("", "javascript"), "");
  });

  test("non-string input returns empty string", () => {
    assert.strictEqual(highlightLine(undefined, "javascript"), "");
    assert.strictEqual(highlightLine(null, "javascript"), "");
    assert.strictEqual(highlightLine(42, "javascript"), "");
  });

  test("missing language argument returns plain text", () => {
    assert.strictEqual(highlightLine("const"), "const");
  });

  test("raw ANSI escape sequences are stripped", () => {
    assert.strictEqual(highlightLine(`${RED}red${RESET}`, "javascript"), "red");
  });

  test("raw control characters are stripped", () => {
    assert.strictEqual(highlightLine("a\x07b", "javascript"), "ab");
  });
});
