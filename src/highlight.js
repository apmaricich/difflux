/**
 * Syntax highlighting for Difflux.
 *
 * Left-to-right single-pass scanners, one per supported language. Whole
 * identifier-shaped runs are classified (keyword / function / type / plain);
 * everything else is matched by anchored patterns (comments, strings,
 * numbers, attributes, lifetimes). Non-plain tokens are wrapped in their
 * class color plus a reset; whitespace passes through as plain, unwrapped
 * text. The output never contains raw control or ANSI escape sequences
 * (anything that arrives is sanitized defensively). Neither export ever
 * throws: any failure falls back to the sanitized text unchanged.
 */

import { ANSI } from "./constants.js";
import { sanitizeForTerminal } from "./format.js";

/**
 * Supported language identifiers returned by detectLanguage.
 * @typedef {"javascript" | "json" | "clojure" | "rust" | "python" | "bash" | "lua" | "swift"} HighlightLanguage
 */

/** @type {Map<string, HighlightLanguage>} Extension (lowercase) -> language. */
const LANGUAGE_BY_EXTENSION = new Map([
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["jsx", "javascript"],
  ["ts", "javascript"],
  ["mts", "javascript"],
  ["cts", "javascript"],
  ["tsx", "javascript"],
  ["json", "json"],
  ["clj", "clojure"],
  ["cljs", "clojure"],
  ["cljc", "clojure"],
  ["edn", "clojure"],
  ["rs", "rust"],
  ["py", "python"],
  ["pyi", "python"],
  ["sh", "bash"],
  ["bash", "bash"],
  ["zsh", "bash"],
  ["bashrc", "bash"],
  ["ksh", "bash"],
  ["lua", "lua"],
  ["swift", "swift"],
]);

/** @type {Map<string, string>} Token class -> ANSI color (no reset suffix). */
const CLASS_COLORS = new Map([
  ["keyword", ANSI.BOLD_BLUE],
  ["string", ANSI.YELLOW],
  ["comment", ANSI.DIM],
  ["number", ANSI.MAGENTA],
  ["function", ANSI.CYAN],
  ["type", ANSI.BOLD],
]);

/**
 * An anchored pattern: a token class plus a regex with a `^` anchor. The
 * class is one of the CLASS_COLORS keys, or null for a plain token.
 * @typedef {[string | null, RegExp]} TokenPattern
 */

/**
 * A language descriptor: the anchored patterns for non-identifier tokens
 * (comments, strings, numbers, attributes) plus an identifier regex and a
 * classifier for identifier-shaped runs.
 * @typedef {object} LanguageScanner
 * @property {TokenPattern[]} patterns - Anchored patterns (first match wins).
 * @property {RegExp} identifierRe - Anchored regex matching an identifier.
 * @property {(word: string, after: string) => string | null} classify - Classify an identifier word.
 */

const JS_KEYWORDS = [
  "const", "let", "var", "function", "return", "import", "export", "from",
  "default", "class", "extends", "constructor", "super", "new", "this",
  "if", "else", "for", "while", "do", "try", "catch", "finally", "throw",
  "switch", "case", "break", "continue", "typeof", "instanceof", "in", "of",
  "yield", "async", "await", "static", "get", "set", "readonly",
  "interface", "type", "enum", "namespace", "as", "delete", "void",
  "null", "undefined", "true", "false", "abstract", "declare", "satisfies",
];

const RUST_KEYWORDS = [
  "pub", "use", "mod", "crate", "self", "super", "fn", "let", "mut",
  "const", "static", "type", "struct", "enum", "impl", "trait", "where",
  "match", "if", "else", "loop", "while", "for", "in", "return", "move",
  "ref", "as", "dyn", "async", "await", "unsafe", "extern", "true", "false",
];

const JSON_KEYWORDS = ["true", "false", "null"];

const PYTHON_KEYWORDS = [
  "False", "None", "True", "as", "assert", "async", "await", "break", "class", "continue",
  "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if",
  "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return",
  "try", "while", "with", "yield", "match", "case",
];

const BASH_KEYWORDS = [
  "if", "then", "elif", "else", "fi", "for", "in", "do", "done", "while", "until",
  "case", "esac", "function", "select", "time",
];

const LUA_KEYWORDS = [
  "and", "break", "do", "else", "elseif", "end", "false", "for", "function", "goto",
  "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true",
  "until", "while",
];

const SWIFT_KEYWORDS = [
  "let", "var", "func", "class", "struct", "enum", "protocol", "extension",
  "import", "return", "if", "else", "for", "in", "while", "repeat", "guard",
  "defer", "switch", "case", "default", "break", "continue", "throw", "throws",
  "rethrows", "try", "catch", "do", "where", "is", "as", "self", "Self", "super",
  "init", "deinit", "static", "final", "override", "lazy", "weak", "unowned",
  "mutating", "public", "private", "fileprivate", "internal", "open", "actor",
  "await", "async", "inout", "typealias", "some", "any", "fallthrough",
  "convenience", "required", "nil", "true", "false", "willSet", "didSet",
  "discard", "subscript",
];

/**
 * Shared number literal: hex/octal/binary/legacy-octal/decimal/float,
 * with an optional exponent. The leading `-?` is added at the call site.
 */
const NUMBER_LITERAL =
  "(?:0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+|0[0-7]+|\\.[0-9]+(?:[eE][+-]?[0-9]+)?|[0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)";

/**
 * Build the identifier classifier for a language: keyword wins, then a
 * following `(` or `!` means a call/macro, then a Capitalized word means a
 * type, anything else is plain.
 * @param {Set<string>} keywords - Identifier-shaped words treated as keywords.
 * @returns {(word: string, after: string) => string | null}
 */
function identifierClassifier(keywords) {
  return (word, after) => {
    if (keywords.has(word)) {
      return "keyword";
    }
    if (after[0] === "(" || after[0] === "!") {
      return "function";
    }
    if (word.length > 0 && word[0] >= "A" && word[0] <= "Z") {
      return "type";
    }
    return null;
  };
}

/**
 * Build the identifier classifier for JSON: keywords only, everything else
 * plain.
 * @param {Set<string>} keywords
 * @returns {(word: string, after: string) => string | null}
 */
function literalClassifier(keywords) {
  return (word) => (keywords.has(word) ? "keyword" : null);
}

const JAVA_SCRIPT_SCANNER = {
  identifierRe: /^[A-Za-z_$][A-Za-z0-9_$]*/,
  patterns: [
    // Block comment: `/*` through the closing `*/` or the end of the line.
    ["comment", /^\/\*[\s\S]*?(?:\*\/|$)/],
    // Line comment: `//` through the end of the line.
    ["comment", /^\/\/[\s\S]*/],
    // Double-quoted, single-quoted, and template-literal strings.
    ["string", /^"(?:[^"\\\n]|\\.)*"/],
    ["string", /^'(?:[^'\\\n]|\\.)*'/],
    ["string", /^`(?:[^`\\\n]|\\.)*`/],
    // Numbers: decimal/hex/octal/binary/float (optional leading minus).
    ["number", new RegExp(`^-?${NUMBER_LITERAL}`)],
  ],
  classify: identifierClassifier(new Set(JS_KEYWORDS)),
};

const JSON_SCANNER = {
  identifierRe: /^[A-Za-z_][A-Za-z0-9_]*/,
  patterns: [
    // Key string: a string followed by optional whitespace and `:`.
    ["type", /^"(?:[^"\\\n]|\\.)*"(?=\s*:)/],
    // Value string.
    ["string", /^"(?:[^"\\\n]|\\.)*"/],
    // Numbers.
    ["number", /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/],
  ],
  classify: literalClassifier(new Set(JSON_KEYWORDS)),
};

const CLOJURE_SCANNER = {
  identifierRe: /^[A-Za-z_][A-Za-z0-9_]*/,
  patterns: [
    // Line comment: `;` through the end of the line.
    ["comment", /^;[\s\S]*/],
    // Double-quoted string.
    ["string", /^"(?:[^"\\\n]|\\.)*"/],
    // Numbers: decimal/hex/octal/binary/float (optional leading minus).
    ["number", new RegExp(`^-?${NUMBER_LITERAL}`)],
    // Keyword: `:` followed by word chars (e.g. `:foo`, `:foo/bar`).
    ["keyword", /^:[a-zA-Z0-9_*+/.-]+/],
    // Reader macro: `#` followed by word chars.
    ["keyword", /^#[a-zA-Z_][a-zA-Z0-9_]*/],
  ],
  classify: identifierClassifier(new Set()),
};

const RUST_SCANNER = {
  identifierRe: /^[A-Za-z_][A-Za-z0-9_]*/,
  patterns: [
    // Block comment: `/*` through the closing `*/` or the end of the line.
    ["comment", /^\/\*[\s\S]*?(?:\*\/|$)/],
    // Line comment: `//` through the end of the line.
    ["comment", /^\/\/[\s\S]*/],
    // Raw string: `r#"..."#`.
    ["string", /^r#"[^\n]*?"#/],
    // Raw string: `r"..."`.
    ["string", /^r"[^\n]*?"/],
    // Regular string.
    ["string", /^"(?:[^"\\\n]|\\.)*"/],
    // Numbers: hex/octal/binary/legacy-octal/decimal/float with an optional
    // size suffix (e.g. `42u32`, `1.5f64`).
    ["number", new RegExp(`^-?${NUMBER_LITERAL}(?:u128|u64|u32|u16|u8|i128|i64|i32|i16|i8|f64|f32)?`)],
    // Attribute: `#` followed by word chars or `[`.
    ["keyword", /^#(?:[A-Za-z_][A-Za-z0-9_]*|\[)/],
    // Lifetime: `'` followed by word chars.
    ["type", /^'[A-Za-z_][A-Za-z0-9_]*/],
  ],
  classify: identifierClassifier(new Set(RUST_KEYWORDS)),
};

const PYTHON_SCANNER = {
  identifierRe: /^[A-Za-z_][A-Za-z0-9_]*/,
  patterns: [
    // Triple-quoted strings: optional r/b/f prefix, then triple quotes.
    ["string", /^[rRbBfF]*"""[\s\S]*?(?:"""|$)/],
    ["string", /^[rRbBfF]*'''[\s\S]*?(?:'''|$)/],
    // Regular strings: optional r/f/b prefix, double- or single-quoted.
    ["string", /^[rRbBfF]*"(?:[^"\\\n]|\\.)*"/],
    ["string", /^[rRbBfF]*'(?:[^'\\\n]|\\.)*'/],
    // Line comment: `#` through the end of the line.
    ["comment", /^#[\s\S]*/],
    // Numbers: decimal/hex/octal/binary/float (optional leading minus).
    ["number", new RegExp(`^-?${NUMBER_LITERAL}`)],
  ],
  classify: identifierClassifier(new Set(PYTHON_KEYWORDS)),
};

const BASH_SCANNER = {
  identifierRe: /^[A-Za-z_][A-Za-z0-9_]*/,
  patterns: [
    // Line comment: `#` through the end of the line.
    ["comment", /^#[\s\S]*/],
    // Double-quoted string (JS-style escape handling).
    ["string", /^"(?:[^"\\\n]|\\.)*"/],
    // Single-quoted string: bash single quotes process no escapes.
    ["string", /^'[^'\n]*'/],
    // Numbers: decimal/hex/octal/binary/float (optional leading minus).
    ["number", new RegExp(`^-?${NUMBER_LITERAL}`)],
  ],
  classify: identifierClassifier(new Set(BASH_KEYWORDS)),
};

const LUA_SCANNER = {
  identifierRe: /^[A-Za-z_][A-Za-z0-9_]*/,
  patterns: [
    // Long-bracket string: `[[...]]` or `[==[ ... ]==]`.
    ["string", /^\[=*\[[\s\S]*?(?:\]=*\]|$)/],
    // Double-quoted string.
    ["string", /^"(?:[^"\\\n]|\\.)*"/],
    // Single-quoted string.
    ["string", /^'(?:[^'\\\n]|\\.)*'/],
    // Line comment: `--` through the end of the line.
    ["comment", /^--[\s\S]*/],
    // Numbers: decimal/hex/float only (no octal/binary).
    ["number", new RegExp(`^-?(?:0[xX][0-9a-fA-F]+|[0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)`)],
  ],
  classify: identifierClassifier(new Set(LUA_KEYWORDS)),
};

const SWIFT_SCANNER = {
  identifierRe: /^[A-Za-z_][A-Za-z0-9_]*/,
  patterns: [
    // Block comment: `/*` through the closing `*/` or the end of the line.
    ["comment", /^\/\*[\s\S]*?(?:\*\/|$)/],
    // Line comment: `//` through the end of the line.
    ["comment", /^\/\/[\s\S]*/],
    // Raw triple-quoted string: `#"""..."""#`.
    ["string", /^#"""[\s\S]*?(?:"""#|$)/],
    // Triple-quoted string: `"""..."""`.
    ["string", /^"""[\s\S]*?(?:"""|$)/],
    // Regular double-quoted string.
    ["string", /^"(?:[^"\\\n]|\\.)*"/],
    // Single-quoted string (char literal).
    ["string", /^'(?:[^'\\\n]|\\.)*'/],
    // Raw string: `#"..."#`.
    ["string", /^#"[^\n]*?"#/],
    // Numbers: hex/octal/binary/decimal/float (optional leading minus).
    ["number", new RegExp(`^-?${NUMBER_LITERAL}`)],
    // Attribute: `@` followed by a word, e.g. `@main`, `@escaping`, `@available`.
    ["keyword", /^@[A-Za-z_][A-Za-z0-9_]*/],
    // Directive: `#` followed by a word, e.g. `#if`, `#else`, `#endif`.
    ["keyword", /^#[A-Za-z_][A-Za-z0-9_]*/],
  ],
  classify: identifierClassifier(new Set(SWIFT_KEYWORDS)),
};

/** @type {Map<HighlightLanguage, LanguageScanner>} */
const SCANNERS = new Map([
  ["javascript", JAVA_SCRIPT_SCANNER],
  ["json", JSON_SCANNER],
  ["clojure", CLOJURE_SCANNER],
  ["rust", RUST_SCANNER],
  ["python", PYTHON_SCANNER],
  ["bash", BASH_SCANNER],
  ["lua", LUA_SCANNER],
  ["swift", SWIFT_SCANNER],
]);

/**
 * Run a left-to-right single-pass scan over the text. Anchored patterns
 * (comments/strings/numbers/attributes) match first — first pattern wins;
 * then whole identifier-shaped runs are classified (keyword/function/type/
 * plain); whitespace and unmatched characters pass through as plain,
 * unwrapped.
 * @param {string} text - Sanitized line.
 * @param {LanguageScanner} scanner - Language descriptor.
 * @returns {string} ANSI-wrapped line.
 */
function scanLine(text, scanner) {
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    const rest = text.slice(i);
    let matched = false;
    for (const [cls, regex] of scanner.patterns) {
      const match = regex.exec(rest);
      if (match && match[0].length > 0) {
        const piece = match[0];
        const color = cls ? CLASS_COLORS.get(cls) : undefined;
        out += color ? `${color}${piece}${ANSI.RESET}` : piece;
        i += piece.length;
        matched = true;
        break;
      }
    }
    if (matched) {
      continue;
    }
    const ident = scanner.identifierRe.exec(rest);
    if (ident && ident[0].length > 0) {
      const word = ident[0];
      const cls = scanner.classify(word, rest.slice(word.length));
      const color = cls ? CLASS_COLORS.get(cls) : undefined;
      out += color ? `${color}${word}${ANSI.RESET}` : word;
      i += word.length;
      continue;
    }
    const ch = text[i];
    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < n && /\s/.test(text[j])) {
        j += 1;
      }
      out += text.slice(i, j);
      i = j;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

/**
 * Detect the highlighting language for a raw file path. Lowercases the
 * extension (everything after the last `.` in the path); returns null for
 * unknown or missing extensions.
 * @param {string | undefined | null} path - Raw file path.
 * @returns {HighlightLanguage | null}
 */
export function detectLanguage(path) {
  if (typeof path !== "string" || !path) {
    return null;
  }
  const lastDot = path.lastIndexOf(".");
  if (lastDot < 0) {
    return null;
  }
  const ext = path.slice(lastDot + 1).toLowerCase();
  return LANGUAGE_BY_EXTENSION.get(ext) ?? null;
}

/**
 * Highlight a single line of code. Returns the ANSI-wrapped line; plain
 * text, whitespace, and unknown languages pass through uncolored. Never
 * throws — any error or unsupported language returns the sanitized text
 * unchanged.
 * @param {string} text - Raw code line (non-string input sanitizes to "").
 * @param {string} [lang] - One of "javascript" | "json" | "clojure" | "rust" | "python" | "bash" | "lua" | "swift".
 * @returns {string} ANSI-wrapped line (plain text when unsupported).
 */
export function highlightLine(text, lang) {
  try {
    const safe = typeof text === "string" ? sanitizeForTerminal(text) : "";
    if (!safe) {
      return "";
    }
    const scanner = typeof lang === "string" ? SCANNERS.get(lang) : undefined;
    if (!scanner) {
      return safe;
    }
    return scanLine(safe, scanner);
  } catch {
    // Defensive fallback: never throw, never emit unsanitized text.
    return typeof text === "string" ? sanitizeForTerminal(text) : "";
  }
}
