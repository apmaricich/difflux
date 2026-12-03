/**
 * Ignore-pattern helpers for Difflux.
 * Reads .diffluxignore and builds an ignore function used to filter files.
 */

import fs from "fs";
import path from "path";

/**
 * Read and parse .diffluxignore file, returning ignore patterns.
 * Supports gitignore-style patterns.
 * @param {string} cwd - Working directory
 * @returns {string[]} Array of ignore patterns
 */
export function readIgnorePatterns(cwd) {
  // Read .diffluxignore file if it exists
  const ignoreFile = path.join(cwd, ".diffluxignore");
  const customPatterns = [];
  try {
    if (fs.existsSync(ignoreFile)) {
      const content = fs.readFileSync(ignoreFile, "utf-8");
      const lines = content.split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#")) {
          customPatterns.push(trimmed);
        }
      }
    }
  } catch {
    // Ignore errors reading .diffluxignore
  }

  return customPatterns;
}

/**
 * Check whether a single pattern matches a normalized (forward-slash) path.
 *
 * Boundary-aware matching rules:
 * - Leading "/" (or interior-slash patterns): match path segments.
 *   e.g. "/node_modules/" matches any path containing a "node_modules" segment.
 * - Extension-like patterns (start with "." and contain no slash, or start with
 *   "*."): match file names ending with the suffix.
 *   e.g. ".log" matches "foo.log" but not "foo.log.txt".
 * - Simple name patterns (no leading slash): match any segment whose name
 *   equals the pattern.
 *   e.g. "dist" matches any "dist" segment.
 * @param {string} normalizedPath - Path with forward slashes.
 * @param {string} pattern - Single ignore pattern.
 * @returns {boolean}
 */
export function matchesIgnorePattern(normalizedPath, pattern) {
  const trimmed = pattern.trim();
  if (!trimmed) return false;

  const segments = normalizedPath.split("/").filter(Boolean);
  if (segments.length === 0) return false;

  // Extension-like pattern: no slash and starts with "." (or "*.").
  if (!trimmed.includes("/") && (trimmed.startsWith(".") || trimmed.startsWith("*."))) {
    const suffix = trimmed.startsWith("*") ? trimmed.slice(1) : trimmed;
    const basename = segments[segments.length - 1];
    return basename.endsWith(suffix);
  }

  // Segment-aware matching: strip leading/trailing slashes and look for a
  // consecutive sequence of matching segments.
  const patSegments = trimmed.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (patSegments.length === 0) return false;

  for (let i = 0; i <= segments.length - patSegments.length; i++) {
    let match = true;
    for (let j = 0; j < patSegments.length; j++) {
      if (segments[i + j] !== patSegments[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

/**
 * Create an ignore function based on patterns.
 * Uses a function instead of glob patterns for better control.
 * @param {string} cwd - Working directory
 * @param {string[]} customPatterns - Custom ignore patterns from .diffluxignore
 * @returns {function} A function that takes a file path and returns true if it should be ignored
 */
export function createIgnoreFunction(cwd, customPatterns) {
  // Normalize path to forward slashes
  return (filePath) => {
    const normalizedPath = filePath.replace(/\\/g, "/");

    // Check custom patterns from .diffluxignore
    for (const pattern of customPatterns) {
      if (matchesIgnorePattern(normalizedPath, pattern)) {
        return true;
      }
    }

    // Default ignore patterns
    const defaultIgnores = [
      "/node_modules/",
      "/.git/",
      "/dist/",
      "/build/",
      "/tmp/",
      "/coverage/",
      "/.cache/",
      "/.next/",
      "/.nuxt/",
      "/.vite/",
      "/__pycache__/",
      ".pyc",
      ".log",
      "/.DS_Store",
    ];

    for (const pattern of defaultIgnores) {
      if (matchesIgnorePattern(normalizedPath, pattern)) {
        return true;
      }
    }

    return false;
  };
}
