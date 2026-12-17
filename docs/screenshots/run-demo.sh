#!/usr/bin/env bash
# Seeds a throwaway example repo in /tmp/difflux-demo, then renders the
# `difflux ui` two-pane view (GIF + hero/staged/commit-dialog PNGs) via vhs.
#
# The example repo is recreated from scratch on every run (delete + recreate,
# fresh git history) so the recording is deterministic. The AI driver is
# launched in the background and killed on exit (any path).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
DEMO_DIR="/tmp/difflux-demo"
DRIVER="$REPO_DIR/docs/screenshots/demo-driver.mjs"
TAPE="$REPO_DIR/docs/screenshots/ui-demo.tape"

DRIVER_PID=""

cleanup() {
  if [[ -n "$DRIVER_PID" ]] && kill -0 "$DRIVER_PID" 2>/dev/null; then
    kill "$DRIVER_PID" 2>/dev/null || true
    wait "$DRIVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

# --- 1. Recreate the throwaway example repo --------------------------------
rm -rf "$DEMO_DIR"
mkdir -p "$DEMO_DIR/src"

cat > "$DEMO_DIR/package.json" <<'EOF'
{
  "name": "task-cli",
  "version": "0.1.0",
  "description": "A tiny command-line task manager",
  "type": "module",
  "bin": {
    "task-cli": "./src/index.js"
  },
  "scripts": {
    "start": "node src/index.js"
  },
  "engines": {
    "node": ">=20"
  },
  "license": "MIT"
}
EOF

cat > "$DEMO_DIR/README.md" <<'EOF'
# task-cli

A tiny command-line task manager.

## Usage

```sh
node src/index.js list
node src/index.js add "buy milk"
```

## Development

```sh
npm start -- list
```
EOF

cat > "$DEMO_DIR/src/index.js" <<'EOF'
#!/usr/bin/env node
// Entry point for the task-cli demo project.
import { listTasks, addTask } from "./api.js";
import { formatSummary } from "./utils.js";

const [, , command, ...rest] = process.argv;

if (command === "list") {
  const tasks = await listTasks();
  console.log(formatSummary(tasks));
} else if (command === "add") {
  await addTask(rest.join(" "));
  console.log("Task added.");
} else {
  console.log("Usage: task-cli <list|add> ...");
}
EOF

cat > "$DEMO_DIR/src/api.js" <<'EOF'
// API client for the task-cli backend.
export const API_BASE_URL = "https://api.task-cli.example.com";
export const API_TIMEOUT_MS = 5000;

export async function listTasks() {
  const response = await fetch(`${API_BASE_URL}/tasks`, {
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Tasks request failed: ${response.status}`);
  }
  return await response.json();
}

export async function addTask(title) {
  const response = await fetch(`${API_BASE_URL}/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title }),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Add task failed: ${response.status}`);
  }
  return await response.json();
}
EOF

cat > "$DEMO_DIR/src/utils.js" <<'EOF'
// Small helpers shared by the task-cli commands.
export function formatSummary(tasks) {
  const done = tasks.filter((task) => task.done).length;
  return `${tasks.length} tasks (${done} done)`;
}

export function truncate(text, max = 60) {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export function now() {
  return new Date().toISOString();
}
EOF

# --- 2. Seed the git history -------------------------------------------------
git -C "$DEMO_DIR" init -q
# Repo-local identity: the dialog-driven `git commit` runs plain (no -c flags).
git -C "$DEMO_DIR" config user.name "Difflux Demo"
git -C "$DEMO_DIR" config user.email "demo@example.com"
git -C "$DEMO_DIR" add -A
git -C "$DEMO_DIR" -c user.name='Difflux Demo' -c user.email='demo@example.com' \
  commit -q -m 'Initial commit'

# --- 3. Launch the AI driver in the background --------------------------------
node "$DRIVER" "$DEMO_DIR" &
DRIVER_PID=$!

# --- 4. Render the recording --------------------------------------------------
cd "$REPO_DIR"
REPO_DIR="$REPO_DIR" vhs "$TAPE"

# --- 5. Report artifacts ------------------------------------------------------
cat <<EOF
Artifacts produced:
  GIF:              $REPO_DIR/docs/screenshots/ui-demo.gif
  Hero PNG:         $REPO_DIR/docs/screenshots/ui-hero.png
  Staged PNG:       $REPO_DIR/docs/screenshots/ui-staged.png
  Commit dialog PNG: $REPO_DIR/docs/screenshots/ui-commit-dialog.png
EOF
