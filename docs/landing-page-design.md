# Difflux Landing Page — Design Notes

> Status: **Design recorded 2026-12-17.** The page itself (`docs/index.html`) is not
> implemented yet — it is task #146. Verification via README/AGENTS.md updates is
> task #147. This document records the design options, the locked decisions, and
> the phase plan for the page — mirroring the structure of
> `docs/tree-sidebar-design.md`. No CLI code, configuration, or runtime behavior
> is changed by this document; the page is a self-contained static file under
> `docs/`.

> **Decisions (recorded 2026-12-17):**
> 1. **Tech** — self-contained `docs/index.html`, no build step.
> 2. **Hosting** — GitHub Pages from `/docs` on `main` (one-time repo setting, user-owned).
> 3. **Visual style** — dark terminal-native.
> 4. **Imagery** — reuse the existing `docs/screenshots/` assets; do not regenerate.
> 5. **Order** — design doc first; the page is task #146, verification via
>    README/AGENTS.md updates via task #147.
> 6. **Scope** — standard landing page (hero, problem, features, demo,
>    keybindings, install, footer); no social media/OG tags.

## 1. The goal

A **single, self-contained HTML page** (`docs/index.html`) that advertises
Difflux and drives readers to the one action that matters:

```bash
npm install -g difflux
```

No build step, no framework, no external assets beyond the existing
screenshots. The README remains the canonical reference document; the page is
the front door, not a second README.

## 2. Framing

- **Positioning** (verbatim from `package.json` / README): *"A clear, live view
  of changes made in a Git repository—especially changes created by AI agents."*
- **Audience**: terminal-using developers who use AI coding agents — people who
  want to review what an agent is changing in real time, jump to a line, open it
  in their editor, and stage or commit from the same view.
- **Page purpose**: one page that explains what Difflux is, shows it working,
  and drives the install. Deliberately not a docs site, a blog, or a marketing
  site — the README is the reference, the page is the pitch.

The product it advertises, in one sentence: Difflux is a small command-line tool
(npm package `difflux`, version 0.2.0, MIT, Node.js >= 20.19.0) that turns
`git diff` output into a readable, watchable terminal experience — one-shot
diff, changed-files tree, live `--watch` diff/tree, and a two-pane `ui` view —
with search, cursor navigation, staging, an editor hand-off, and a commit
dialog built in.

## 3. Major design decisions (and options)

### 3.1 Tech approach

| Option | Pros | Cons |
|--------|------|------|
| **A. Self-contained `docs/index.html`, no build** (recommended) | One file; no toolchain, no page-specific `node_modules`; deploys by committing; matches the repo's "no build step" posture (`npm start` runs `index.js` directly); zero maintenance per commit | Hand-written CSS/JS; no build-time layout or component reuse (mitigated: one page, ~100 lines of JS max) |
| B. Astro/Vite (or similar) build | Scoped styles, component reuse, templating | A new toolchain and build step for a one-file page; a dev-dependency tree to keep current; conflicts with the repo's no-build posture |
| C. External page (third-party host, e.g. Vercel/Netlify/a marketing site) | Landing-page tooling, managed hosting | Off-repo source of truth; needs to be kept in sync with README/package.json; extra infra for no growth yet |

**Recommendation: A.** The page is a single file under `docs/` — as close to
"just commit a static file" as a landing page can get.

### 3.2 Hosting

| Option | Pros | Cons |
|--------|------|------|
| **A. GitHub Pages from `/docs` on `main`** (recommended) | Free; serves from the repo itself; one-time repo setting; zero extra infrastructure; relative paths resolve; page updates ship with a normal commit | The one-time repo setting is user-owned (flag at the end); the published site is `docs/`, nothing else |
| B. GitHub Actions workflow (e.g. `actions/deploy-pages`) | Programmatic deploys; per-branch previews; automated rebuilds | Overkill for a single static file; adds a workflow and a Node dependency to maintain for no benefit |
| C. Defer (no Pages yet) | No repo setting needed | The page exists but is unreachable; fails the "drive readers to install" goal |

**Recommendation: A.** Expected live URL: `https://apmaricich.github.io/difflux/`
(pending the user-owned Pages setting — see §8).

### 3.3 Visual style

| Option | Pros | Cons |
|--------|------|------|
| **A. Dark terminal-native** (recommended) | The product is a terminal UI; the page speaks the same language as the tool — traffic-light chrome, monospace, green/red/gray palette reads instantly as "Difflux"; zero external assets | Dark pages must contrast well (mitigated: dim gray text + one accent, ≥ 4.5:1 body contrast); less "poster-like" polish |
| B. Designed marketing site with a terminal hero | Full marketing polish, bold typography | Splits the visual language into two; needs external fonts/illustrations (violates the no-external-fonts rule); heavier to maintain |
| C. Light page with terminal accents | Familiar, accessible-by-default | Fights the terminal-native brand; reads as a generic SaaS site, not a terminal tool |

**Recommendation: A.** Dark terminal-native throughout — nav, hero, cards,
table and footer all in the same slate/red/green language.

### 3.4 Imagery

| Option | Pros | Cons |
|--------|------|------|
| **A. Reuse existing `docs/screenshots/`** (recommended) | Assets already exist and were captured 2026-12-20; README already references them; zero new generation steps; a page that shows the real UI | The hero GIF is ~296 KB, the PNGs are 1256×646 at ~37–92 KB each, and the per-beat GIFs are ~85–145 KB — shown large they're heavy (mitigated: lazy-load below the fold, eager only in the hero) |
| B. Regenerate dedicated landing-page assets | Tailored sizes/crops; a purpose-built demo image | New capture step (`docs/screenshots/run-demo.sh` — vhs + ffmpeg + seeded demo repo); drifts from README's canonical assets; a second set to keep current |

**Recommendation: A.** Regeneration stays available via `docs/screenshots/run-demo.sh`
if the current captures ever go stale, but it is out of scope for the page.

### 3.5 Page scope (locked)

Standard landing page, not a docs site or marketing site. Sections, in order:

**sticky nav → hero → problem → features → demo → keybindings → install → footer.**

Explicitly out of scope: pricing, testimonials, a changelog, an FAQ, a blog,
newsletter/signup, analytics/tracking, and social/OG meta tags (no social media
audience — the README and GitHub repo remain the canonical doc and social
front door).

### 3.6 Page structure

| Section | Content |
|---------|---------|
| **Sticky nav** | Wordmark (`difflux` + a terminal glyph, e.g. `●`), section links (Problem / Features / Demo / Keybindings / Install), and a copyable install pill: `npm install -g difflux` with a copy affordance. |
| **Hero** | Terminal-window chrome (traffic-light dots + rounded corners) around `ui-demo.gif` (eagerly loaded); positioning headline; short sub-line (the AI-agents framing); two CTAs — primary `npm install -g difflux`, secondary anchor to `#demo` ("See it in action"); a blinking caret (`▊`-style) that pauses under `prefers-reduced-motion`. |
| **Problem** | 3 cards (below). |
| **Features** | 6 cards (below). |
| **Demo** | `ui-demo.gif` shown full-width with a caption, plus the four PNGs (`ui-hero.png`, `ui-search.png`, `ui-staged.png`, `ui-commit-dialog.png`) AND the three per-beat GIFs (`ui-search.gif`, `ui-cursor.gif`, `ui-stage-all.gif`), each with a caption. They load lazily below the fold. |
| **Keybindings** | Table of the key surface (below). |
| **Install** | The global install command, prerequisites (Node.js >= 20.19.0, Git, npm >= 10), a link to the README's install section for source-checkout details, and the MIT/license line. |
| **Footer** | Wordmark + MIT license line + GitHub repo + npm package links. |

Problem cards (framing, not marketing claims):

1. **AI agents change code fast.** `git diff` output is flat and hard to read;
   watching what an agent does requires scrolling, not reviewing.
2. **Changes land while you are not looking.** A static diff is stale before you
   finish reading it — Difflux watches the working tree live.
3. **Reviewing, staging and committing requires context-switching.** Difflux
   stages, opens the editor, and commits from the same view.

Feature cards (accurate to the README's feature list):

1. **Live watch mode** — filesystem notifications + polling; refresh stays current.
2. **Two-pane `ui` view** — changed-files tree sidebar + live diff; highlight follows the cursor.
3. **Cursor, search & pan** — `j`/`k`, page keys, regex search (`/`, `n`/`p`), horizontal pan.
4. **Stage & commit in place** — `a`/`A` stage, `c` commit dialog; staged files collapse under a `Staged:` header.
5. **Editor hand-off** — `e` opens the cursor line in `$EDITOR` (or `$VISUAL`, then vim) and resumes watch mode on exit.
6. **Tree & one-shot views** — `difflux`, `difflux tree`, per-`path` filtering, `.diffluxignore`, `--context`, `--word-wrap`, config file.

Keybindings table (same surface as the README's key table, one row per action):

| Key | Action |
|-----|--------|
| `j` / `k`, `↑` / `↓` | Move the cursor line |
| `Page Up` / `Page Down` | Move by page |
| `g` / `G` | Jump to first / last line |
| `Shift+J` / `Shift+K` | Jump to next / previous file header |
| `/` | Regex search — `Enter` confirms, `n`/`p` step, `Esc` clears |
| `h` / `l`, `←` / `→` | Pan left / right (`Shift+H` / `Shift+L` jump to the edges) |
| `a` / `A` | Stage the file under the cursor / stage everything |
| `c` | Commit dialog |
| `e` | Open the selection in the editor |
| `q` / `Ctrl+C` | Quit |

### 3.7 Style tokens

| Token | Value (starting palette — refined at implementation time) |
|-------|----------------------------------------------------------|
| Background | Dark slate/navy (e.g. `#0b1220` page, `#111827` cards) |
| Body text | Dim gray (e.g. `#94a3b8`) — ≥ 4.5:1 against the background |
| Additions | Green (`#3fb950`-ish, matching the app's `+` rendering) |
| Deletions | Red (`#f85149`-ish, matching the app's `−` rendering) |
| One accent | Orange (`#f0883e`-ish) — links, CTAs, focus rings, the install pill, the blinking caret; distinct from addition/deletion green/red |
| Typography | Monospace throughout: `ui-monospace, SF Mono, Menlo, Consolas, monospace`. Headings are heavier weights of the same stack — no external fonts |
| Chrome | Traffic-light window dots (red/yellow/green) + rounded corners; a sterile, terminal-y page, not a marketing poster |
| Layout | Centered max-width container (~1080px), single column, generous vertical rhythm |
| Motion | None beyond the caret blink and an optional subtle underline on links; both honor `prefers-reduced-motion` |
| Responsive | All images `max-width: 100%`; terminal chrome and the GIF shrink gracefully on small screens; sticky nav condenses (links hide below a breakpoint) |

Locked rules, not values: semantic HTML (`header`/`nav`/`main`/`section`/`footer`),
one `h1`, alt text on every image (matching the README captions), `focus-visible`
outlines on every interactive element, no build step, no external fonts, relative
image paths, no social/OG tags, no analytics.

**JS budget (~100 lines)**: two small features, both vanilla and inline —
(1) the nav install pill copies `npm install -g difflux` to the clipboard with a
transient "copied" state; (2) the hero caret blink (`prefers-reduced-motion`
disables it) — plus the `loading="lazy"` wiring where useful. The page must
read and render fully with JavaScript disabled (the install command is a plain
`<code>` block, not just a button).

## 4. Edge cases and open decisions

| Edge case | Proposed behavior |
|-----------|-------------------|
| Images resolve on Pages | Relative paths (`screenshots/ui-demo.gif`) from `docs/index.html` — works at the Pages root and at any subpath; the README's absolute `raw.githubusercontent.com` URLs are deliberately not reused (they also break offline and under subpaths). |
| Repo links from the published dir | `../README.md` would resolve outside the published `docs/` directory — link externally (`https://github.com/apmaricich/difflux`) for the repo, and to `https://www.npmjs.com/package/difflux` for npm. Repo links never point at files in the published directory. |
| One-page anchors | Single-file fragment links (`#problem`, `#features`, `#demo`, `#keybindings`, `#install`); smooth scrolling is optional and disabled under `prefers-reduced-motion`. |
| Wide screenshots on small screens | Images `max-width: 100%`; terminal chrome never forces horizontal scroll; the GIF is eager (it is the only hero asset), the PNGs and the per-beat GIFs load lazily. |
| JS failure / disabled | The page reads fully with JS off — the install command is a plain `<code>` in the install section; the copy button is an affordance, not a requirement. |
| `prefers-reduced-motion` | Caret blink off, link transitions off, no auto-play beyond what the browser does for the GIF. |
| Asset weight | One GIF (~296 KB) eager; 4 PNGs (~37–92 KB each) and 3 per-beat GIFs (~85–145 KB each) lazy. Acceptable for a 2026 landing page; no re-compression or re-encoding in scope. |
| Focus | `focus-visible` outlines on nav links, pill, buttons, and the copy affordance; headings are in document order (`h1` → `h2` per section). |

**No non-goals counted as open questions**: the page ships with the README
(which remains canonical); a separate docs page, blog, or social profile is
explicitly out of scope.

## 5. Module/file layout (proposed)

```
docs/
  landing-page-design.md   — this note
  index.html                 — the page (task #146): one self-contained file,
                              inline CSS + inline ~100-line JS, no build step
  screenshots/               — reused: ui-demo.gif (hero + demo), ui-hero.png,
                              ui-search.png, ui-staged.png, ui-commit-dialog.png,
                              ui-search.gif, ui-cursor.gif, ui-stage-all.gif
```

No CLI code changes, no config changes, no `plugin-tree/` changes, no test
changes. Verification happens outside the page's own file: a README section +
AGENTS.md capability bullet (task #147).

## 6. Testing and verification plan

Manual, once the page exists (task #146) — no unit tests are added for a
static page:

- **Serve** `docs/` over HTTP (e.g. `python3 -m http.server -d docs`) and load
  the page.
- **Checklist**: every section heading present and in order; all nav links and
  in-page anchors resolve; every image resolves (no 404s in the network tab);
  the relative paths point at files in `docs/screenshots/`; the install pill
  copies the exact command (`npm install -g difflux`) when clicked; the caret
  blinks and stops under `prefers-reduced-motion`; the page reads and renders
  with JavaScript disabled; keyboard-only navigation reaches every control;
  alt text present on every image; no console errors.
- **After the page ships** (task #147): re-run `npm test` and `npm run lint` as
  a safety net — no CLI code changes are expected, but they must stay green.

## 7. Phased implementation plan

| Phase | Scope | Exit criteria |
|-------|--------|---------------|
| **1. Design doc** | This note — options, locked decisions, page structure, style tokens, verification plan. | Decisions locked; no implementation. |
| **2. Page** (task #146) | `docs/index.html` — sticky nav, hero (chrome + `ui-demo.gif` + CTAs + caret), problem (3 cards), features (6 cards), demo (GIF + 4 screenshots + 3 per-beat GIFs, captioned), keybindings table, install section, footer. Inline CSS, ~100 lines of vanilla JS. | Page loads over HTTP from `docs/`; images and anchors resolve; JS-off fallback; `prefers-reduced-motion`; alt text; no broken refs. |
| **3. Verification** (task #147) | README landing-page section (link to the page); AGENTS.md capability bullet. `npm test` + `npm run lint` re-run. Page enabled on GitHub Pages (user-owned step). | Page reachable at the expected URL; README/AGENTS.md point at it; full suite green. |

## 8. Open questions

1. **GitHub Pages setup is user-owned** — repo Settings → Pages → Source:
   "Deploy from a branch", `main` + `/docs`. Not performed by this work; the
   page cannot go live until the owner enables it. Expected live URL:
   `https://apmaricich.github.io/difflux/`. Flag at the end of the task.
2. **Social/OG tags are intentionally absent** — no social media audience; the
   README and GitHub repo are the canonical front door. Keep the page clean of
   `og:`/`twitter:` tags; add them only if a social audience is ever decided.

## 9. References

- `docs/tree-sidebar-design.md` — the design-note pattern this document mirrors
  (structure, tone, option-table style, phase plan, open questions).
- `README.md` — positioning, feature list, commands, config keys, install flow,
  keybindings, screenshot inventory and captions.
- `package.json` — package name `difflux`, version 0.2.0, MIT license, Node
  >= 20.19.0 engine, repository URL, description.
- `AGENTS.md` — repo conventions (capabilities, test suite, lint).
- `docs/screenshots/` — the assets to reuse (`ui-demo.gif`, `ui-hero.png`,
  `ui-search.png`, `ui-staged.png`, `ui-commit-dialog.png`, `ui-search.gif`,
  `ui-cursor.gif`, `ui-stage-all.gif`); `run-demo.sh` for regeneration if ever
  needed (loops all four `*.tape` files, re-seeds the demo repo via
  `seed-demo.sh`, and launches `demo-driver.mjs` per tape).
