## Implementation

- Read the relevant code, tests, and instructions before editing, and resolve questions from the repository first. Ask the user when a remaining ambiguity materially affects scope, behavior, interfaces, or acceptance criteria; otherwise proceed and state your assumptions.
- Do what was asked at its intended scope; do not silently narrow or widen it. Fix the cause, not the symptom; if the cause lies outside the request, say so and ask first. Mention other improvements instead of making them.
- Make the smallest, simplest change that fully does it: no unrelated changes, speculative abstractions, or unnecessary dependencies. Follow the repository's conventions, tooling, and commands.
- Comment only non-obvious invariants, constraints, or choices that look like mistakes; the reasons for a change go in the commit message.
- Check unfamiliar APIs against installed code or version-matched official documentation. Reproduce bugs before fixing them when practical, add or update focused tests for changed behavior, and keep affected documentation accurate.
- Keep commit messages, comments, documentation, and user-facing copy about behavior; avoid unnecessary product or brand names, but keep required API identifiers and license attributions.

## Delegation and Parallel Work

- Keep the main agent free to respond at any time. Delegate long work (exploration, implementation, verification) to background subagents and run long commands in the background; do short work, or work that needs context a brief cannot carry, directly.
- Run independent work in parallel, including new requests as they arrive. Give each shared file, mutable resource, or contract one owner (see `## Architecture and work ownership`), and sequence work that would collide.
- Isolate large parallel work in a Git worktree cut from HEAD when concurrent changes would break each other's builds or checks. Keep small work, and work that builds on or overlaps uncommitted changes, in the current tree.
- Brief each task to stand alone: scope, context, constraints, deliverables, how to verify, and what evidence to return. Send follow-ups to the agent that did the work; stop and re-brief it if the direction changes.
- Use the main agent's model for implementation, design, and judgment-heavy work; the default subagent model suits search and routine checks.
- Only the main agent drives shared desktop or browser sessions; subagents may run isolated headless browser tests.
- Treat subagent reports as claims: check the actual diff and check output. As a subagent, do not delegate further or merge into the user's branch, and return questions and decisions meant for the user to your caller.

## Verification and Completion

- Run only the checks the change can affect, focused first and widening with risk; where none cover it, exercise the change directly. Skip Rust checks when no Rust changed.
- When the work is finished, the integrator runs `npm run typecheck`, `npm test`, `npm run build`, and, if Rust changed, the Rust format/test/check commands, once each and one at a time. Do not repeat them after each step.
- Review the final diff against the request for correctness, regressions, and unnecessary changes; fix confirmed in-scope issues and re-run the affected checks.
- Never weaken or bypass checks. Change what a test asserts only when the request changes that behavior, and say so.
- Do not claim completion without relevant verification. Report what changed, the checks and their results, what was not verified and why, and remaining risks. Never present unrun checks as passed or call failures pre-existing without evidence.

## Git and Workspace Safety

- Check the working tree and relevant diffs before starting and before Git writes. Preserve pre-existing and concurrent work; do not discard, overwrite, or stash unrelated changes unless asked.
- Do Git writes (staging, committing, branching, pushing, merging) only when the user asks; read-only inspection is fine. The exception is a worktree the main agent created on its own, not one the user asked for or the session started in: commit there freely, then merge the reviewed work into the branch it was cut from, re-run the affected checks, and remove the worktree and its branch. If the merge is refused or conflicts, abort it, keep the worktree, and report.
- Stage and commit only task-owned changes, by hunk in files with unrelated edits.
- Follow the repository's commit format. Use the body for what the diff cannot show (why, what was decided, what was ruled out), recording only reasons that actually came up; skip it when the subject says it all.
- Ask before deleting data, deploying, or publishing. Clean up temporary files and processes you created without disturbing existing sessions or services.

## Visual Work

- When the user is choosing a design, layout, or UI/UX, show each option (an image or a file they can open) beside the current state when one exists. Vary only what is being decided, with the same data, viewport, and state; label each option and give trade-offs and a recommendation.
- Match fidelity to the stakes: quick mockups for direction, working implementations with screenshots when the choice depends on real content, states, or interaction. Keep variants apart until the user chooses, then merge the chosen one and remove the rest with their worktrees and branches.
- Verify UI changes by viewing the rendered result in the browser preview (`npm run dev`, then open `http://localhost:1420/?mock`), whose dev mock sends no LeetCode requests.

## LeetCode requests

Requests to leetcode.com leave from the owner's network; a block breaks the app's problem lookup and can put the owner's account at risk.

- This covers every route: scripts, tests, `curl`, web fetches, browsers, and app flows. Relaunching the app, including `npm run rebuild`, sends the daily problem request. Automated tests and checks must not contact LeetCode.
- To check the status, read `leetcode-requests.log` in the app's log directory (`~/.local/share/com.shane.leetcoder/logs/` on Linux, `~/Library/Logs/com.shane.leetcoder/` on macOS) instead of sending a request.
- Before any real request, weigh whether it is needed and whether its volume or pattern could look automated or excessive. Say what will be sent, how many requests, and why cached data, fixtures, or the dev mock will not do. If in doubt, ask the owner first.
- Send requests one at a time, at least 10 seconds apart. Cache every result and never request the same thing twice. A run of more than 5 requests needs the owner's approval first; never crawl or fetch problem data in bulk.
- On a 403, a 429, or a bot challenge, stop at once. Do not retry, recheck the status, or try another endpoint or client. Report it and let the owner decide. Never bypass a bot check.

## Build and desktop install

- After a source change that affects desktop behavior, run the relevant checks and then `CARGO_BUILD_JOBS=4 npm run rebuild` before reporting it complete; `npm run build` alone does not update the installed app. Run it without `nice`, which the relaunched app would inherit, and without `CARGO_TARGET_DIR`, from the main checkout after merging any worktree: it installs from `src-tauri/target/release/bundle`. If it is unavailable or fails, do not claim the app was updated; report the blocker and the build log location.
- Run agent cargo commands (`check`, `test`, `build`, disposable Tauri builds) as `CARGO_BUILD_JOBS=4 nice -n 10 cargo ...` with `CARGO_INCREMENTAL=0` and a task-specific temporary `CARGO_TARGET_DIR`. Reuse that one directory across the whole task, including subagents and worktrees, and remove it when the task ends.
- Leave `src-tauri/target` to interactive development and the rebuild; do not `cargo clean` it after every command, only deliberately when its artifacts are stale.
- Run one heavy command at a time across all agents (cargo, `npm test`, Gradle, evals). Check `uptime` first and wait if the load exceeds the core count.
- The dev profile keeps line tables for this crate only; use `--profile debugging` for full debug information.

## Architecture and work ownership

- [docs/architecture.md](docs/architecture.md) is the source of truth for module responsibilities, dependency direction, public facades, and parallel ownership.
- Before editing, claim a concrete path set, its dependencies, and focused checks. Never assign two agents the same source path or existing test file.
- Shared contracts and wiring have one owner at a time: `src/backend/contracts.ts`, `src/app/types.ts`, `src-tauri/src/models.rs`, Tauri command registration, public barrels, and the ordered `src/styles.css` imports. Any agent may read them; integrate contract changes sequentially with their consumers and tests.
- Prefer parallel work on independent leaf modules and their tests. Treat `src/app.ts`, `src/editor.ts`, `src/backend.ts`, native command wiring, and native facade modules as integration boundaries unless the owner is changing that boundary.
- When moving code, preserve frontend public facades, native command names, serialized DTO shapes, and event names.
