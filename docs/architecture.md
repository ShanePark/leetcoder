# Architecture and parallel work

This is the current map of module responsibilities, dependency direction,
public facades, and work ownership. [AGENTS.md](../AGENTS.md) supplies repository
policy; [README.md](../README.md) covers setup and builds. Assign one writer
per source path and existing test file, including shared fixtures and contracts.

## Runtime and dependency direction

`src/main.ts` creates `LeetcoderApp` from `src/app.ts`, selects native or browser
preview dependencies, and installs the close handler. The app composes views,
controllers, services, and the editor. Surface renderers receive narrow models
and callbacks without reaching into the app or backend. Controllers and the
shell-control adapter use app contracts; the app connects their state and
callbacks to render/event composition.

Operations cross `BackendClient` through `src/backend.ts`. Its client normalizes
responses and uses the transport's Tauri invoke/listen/channel bridge.
`defaultDirectoryPicker` in `app.ts` is the explicit exception: it invokes
`choose_repository` directly, with an injected `directoryPicker` for tests.
`src/dev-mock.ts` supplies browser preview behavior. Native commands are
registered in `src-tauri/src/lib.rs`, delegate to native feature facades, and
serialize the models from `src-tauri/src/models.rs`.

```mermaid
flowchart LR
  main[bootstrap] --> app[app facade]
  main --> mock[preview backend]
  app --> ui[views and controllers]
  app --> editor[editor facade]
  editor --> completions[completion facade]
  editor --> refactor[Java refactoring facade]
  editor --> format[Java formatter]
  completions --> types[Java type engine]
  refactor --> types
  refactor --> format
  refactor --> recovery[Java recovery]
  format --> recovery
  recovery --> types
  app --> services[frontend services]
  ui --> backend[backend facade / client]
  services --> backend
  backend --> transport[Tauri transport]
  transport --> commands[native commands]
  commands --> features[native feature facades]
  features --> models[models and security]
```

Pure domain, scanning, and planning code stays below orchestration and must not
import app state or DOM code. Controllers may use app contracts, but do not
import `LeetcoderApp`. Existing facades remain compatibility and integration
points; put feature implementation in their owned submodules.

A few leaves are shared against the direction of the diagram, without closing an import
cycle. Refactorings and the formatter take the import table, the import order, the masking
of comments and literals, and loop variable names from `model.ts`, `imports.ts`,
`source.ts`, and `loop-names.ts` in `src/completions/`. Postfix templates and Java recovery
take operator precedence and syntax helpers from `operators.ts` and `syntax.ts` in
`src/java-refactor/`.

## Module map

Paths in a row share its responsibility, but directories are not blanket write
claims. Choose exact files before assigning independent work.

| Boundary | Paths | Responsibility and dependencies |
| --- | --- | --- |
| Bootstrap and preview | `src/main.ts`, `src/window-chrome.ts`, `src/dev-mock.ts`, `src/dev-mock/` | Start the app through public app/backend surfaces; native window chrome (macOS title bar theme sync, Linux window controls and drag regions in the app header); preview leaves own backend behavior, fixtures, runtime callbacks, storage, and test simulation. |
| App composition | `src/app.ts`, `src/app/types.ts` | Single-window state, controller composition, event/render wiring, compatibility exports, shared app types. Depends on controllers, views, backend, editor, domain, diagnostics, and updates. |
| App controllers | `src/app/*-controller.ts`, `pane-layout.ts`, `test-split-layout.ts` | Document/tab/autosave/reload, file mutations, Git status/diff/commit/push guards, overlays/focus/theme, daily/manual selection/date retries, test progress/selection, toasts, pane persistence (the pane layout owns the Tests tab list/output split, whose events are delegated because the results view rebuilds it), repository lifecycle, explorer selection, live diagnostics, search, and library metadata. Use typed callbacks and app/backend contracts. |
| App views and helpers | `src/app/*-view.ts`, `autosave.ts`, `navigation.ts`, `file-index.ts`, `file-helpers.ts`, `path-helpers.ts`, `git-helpers.ts`, `git-progress.ts`, `progress-overlay.ts`, `layout.ts`, `test-results.ts`, `test-run-summary.ts`, `project-search-location.ts`, `shortcut-search.ts` | Local rendering and pure state/presentation helpers. Daily descriptions retain a sanitized DOM cache; files own search/group rendering; Git owns rows/selection sets; dialogs own menu/dialog DOM; tabs own their strip's transient DOM; `progress-overlay.ts` owns the modal progress popup that a Git commit and push drives. |
| Backend boundary | `src/backend.ts`, `src/backend/{contracts,client,transport,errors}.ts`, `src/backend/normalizers/` | Compatibility barrel; DTOs and `BackendClient`; command composition; invoke/events/progress; error classification; native/older-response adaptation. Normalizers share guards/coercions in `common.ts`. Depends on domain `ProblemFilePlan` and Tauri APIs. |
| Problem domain | `src/domain/` | Naming, difficulty/package mapping, method extraction, scaffold planning/rendering. `index.ts` is the public entry; no DOM, Tauri, or CodeMirror dependencies. |
| Editor | `src/editor.ts`, `src/editor/` | `JavaEditor`, keymap and platform matcher wiring; editing/refactoring, intentions, statement completion, navigation, imports, input behavior, theme, diagnostics/gutters, string-aware paste, syntax-based test markers. Depends on completions, Java transformations, clipboard, shortcuts, and CSS tokens. |
| Java language and types | `src/java-language.ts`, `src/java-recovery.ts`, `src/java-recovery/`, `src/java-types.ts`, `src/java-types/` | The one CodeMirror Java language of the app, with the module words the grammar treats as keywords fixed; the syntax tree of a file with unfinished statements; the synchronous type engine that names, types, and methods are resolved with. The engine reads Java with its own error-tolerant parser, knows project classes only from the metadata it is given, and has no DOM, CodeMirror, or app dependency; from the backend contracts it takes only the type of that metadata. Import it through `src/java-types.ts`; only the recovery scan reads `tokens.ts` directly. |
| Completions | `src/completions.ts`, `src/completions/` | Public completion source and built-in catalog; what a position asks for, options for members, types, constructors, and names, ranking, accepted edits, imports, templates, library metadata. Types come from the editor's shared type model (`src/editor/type-model.ts`). |
| Frontend services | `src/java-refactor/`, `src/problem-generator.ts`, `live-diagnostics.ts`, `update-controller.ts`, `update-progress.ts`, `java-format.ts`, `java-refactor.ts`, `clipboard.ts`, `icons.ts`, `sanitize.ts` | Retries, debounced compiler snapshots, update state/progress, Java transforms, clipboard, icons, safe markup. Use backend/domain/editor boundaries as appropriate. |
| Native wiring | `src-tauri/src/{lib,commands,models}.rs` | Command registration/adaptation and serialized DTOs; thin integration layer over features. |
| Repository | `src-tauri/src/repository.rs`, `src-tauri/src/repository/` | Stable file-operation facade; validation, listing/reading/writing, duplicate filename/type/write orchestration, rename, atomic creation, source names, tests. Filesystem work uses models/security. |
| Java duplicate templates | `src-tauri/src/repository/duplicate.rs`, `src-tauri/src/repository/duplicate/` | Lexer, declarations/signatures, preserved-harness field references, edits, transformation, and tests. Pure template transformation remains separate from repository filesystem writes. |
| Java library metadata | `src/app/{ps-library-controller,java-type-members-controller}.ts`, `src-tauri/src/java_library.rs`, `src-tauri/src/java_library/` | Metadata/member caches, classpaths, fingerprints, bounded helper inspection/processes, embedded helper sources, tests. Uses backend/completion contracts, security, Gradle/JDK tools. |
| Git | `src-tauri/src/git.rs`, `src-tauri/src/git/` | Status, changed-path selection, diff, commit/push, bounded process capture, orchestration, tests. `path.rs` provides one status snapshot to selection/diff; commit batches existing-file staging but handles deletions per path. Uses models/security and Git. |
| Test runner | `src-tauri/src/runner.rs`, `src-tauri/src/runner/` | Validation, JDK discovery, Gradle setup, JUnit parsing, diagnostics, process/progress/cancellation, orchestration, tests. Uses models/security and Java/Gradle/JUnit tools. |
| AI test generation and review | `src/app/{ai-controller,ai-case-dialog,ai-review-view,ai-review-stream-view,ai-usage-meter,ai-follow-up,ai-follow-up-view,ai-edit-diff-dialog,markdown-view,llm-settings-controller,llm-settings-view}.ts`, `src/line-diff.ts`, `src/partial-json.ts`, `src/editor/ai-tests.ts`, `src/editor/ai-pending.ts`, `src/backend/normalizers/ai.ts`, `src-tauri/src/ai.rs`, `src-tauri/src/ai/`, `eval/` | Generate and review button flows, the lock and inline status of a running test request in the region it will change (`src/editor/ai-pending.ts`), with results for a file no longer open written to disk through `DocumentController.rewriteClosedFile`, failing-case dialog, Review tab rendering, the streamed review with its status line (`ai-review-stream-view.ts`) over a tolerant partial JSON parser (`src/partial-json.ts`), the conversation's live usage meter and output estimate (`ai-usage-meter.ts`), review follow-up flow (`ai-follow-up.ts`, under the controller's in-flight flag), its streamed conversation, composer, and proposed-change cards (`ai-follow-up-view.ts`), the proposed-change diff modal (`ai-edit-diff-dialog.ts`), the shared line diff that also drives a reload from disk (`src/line-diff.ts`), the text-node-only Markdown renderer (`markdown-view.ts`), AI settings tab with Claude and OpenAI connections and review language, stub lookup and output validation, key store, model catalog, price cache, usage ledger, prompt, provider requests, prompt eval, tests. Commands and DTOs live in the native facade. See `docs/ai-test-generation.md`. |
| Search, network, updates, watching | `src-tauri/src/{project_search,leetcode,update,watcher,security}.rs` and owned subtrees | Saved-text search, problem fetching, rebuild/update lifecycle, coalesced file watching, path/symlink containment. Uses models and feature-specific subprocess/network contracts. |
| Styles | `src/styles.css`, `src/styles/` | One ordered CSS entry; partials own theme, base/buttons, shell/sidebar/problem/editor/panels/results/Git/AI edit/update/toasts/menus/dialogs/search. Theme tokens are shared with the editor theme; import order is a cascade contract. |

The app's integration leaves have explicit ownership:

- `src/app/repository-controller.ts`: picker/remembered repository, watcher lifetime,
  refresh generation guards, and metadata invalidation.
- `src/app/file-dialog-controller.ts`: file/Git menus, confirmation/focus state,
  and mutation callbacks to the file-operation owner.
- `src/app/editor-menu-controller.ts`: the code editor's right-click menu.
- `src/app/file-explorer-controller.ts`: expansion, presentation, and guarded
  document/search navigation.
- `src/app/live-diagnostics-controller.ts`: scheduler lifecycle, current-source
  guards, and merging compiler/test issues.
- `src/app/shell-controls-view.ts`: app-internal `AppState` adapter for busy/control
  enablement, bottom-panel tabs, and Git controls without rebuilding focused inputs.

Focused implementation trees keep distinct responsibilities behind their facades:

- In `src/completions/`, `position.ts` decides what may stand at the cursor, `members.ts`,
  `type-options.ts`, `constructors.ts`, `names.ts`, `keywords.ts`, and `overrides.ts`
  (methods to implement or override) build the options from the type model, `ranking.ts`
  and `type-use.ts` order them, and `accept.ts` writes the accepted one. `source/` owns
  masking and the identifier at a position; `catalog.ts` owns built-ins.
- `src/java-refactor/` owns AST syntax/selection, operator grouping, the effects, control
  flow, and exceptions of code, and edit plans under its shared types.
  `evaluation/` is the one place that decides what code reads, changes, and throws, and
  whether two names can stand for the same object. Every planner that moves code asks it.
  Code that ends normally keeps its result and effects. Code that throws may throw another
  exception, or the same one before or after other effects of the moved code, because a null,
  an index, or a division can fail almost anywhere. A variable for a single use also moves
  past calls outside the file, and past changes through another variable that the file does
  not show to hold the same object.
  Inlining a method works in steps on a `rewrite.ts`: the copied body gets variables for
  its parameters, and those go through the checks of inlining a variable.
- `src/java-types/` separates tokens/parser/syntax, names and scopes, class members and
  visibility, type relations and inference, and overload selection behind
  `createJavaTypeModel`. An answer of `null` means "not known": callers refuse or fall
  back, and never guess from it. `library-data.ts` is a table of the JDK classes of
  Java 17, which the runner compiles with; `scripts/java-types/` generates it.
- `src/editor/type-model.ts` shares one type model per document state and asks the app
  for classes the model lacks. Editor features take the model from there instead of
  building their own.
- `src/editor/java-symbols.ts` decides what a name in the file stands for and where else
  it is used. Rename, usage highlighting, and go to definition share it, and
  `rename-conflicts.ts` compares its answers before and after a rename.
- A planner in `src/java-refactor/` returns either the edits or the reason it refuses;
  the commands in `src/editor/editing/refactoring.ts` show that reason. Rename and the
  name of an introduced variable or method share the linked-name session in
  `src/editor/rename-session.ts`, and choices share the popup in
  `src/editor/intentions/choices.ts`. The document controller ends a running session
  before it saves, runs, or leaves the document, and autosave waits for its end.
- `src/java-recovery.ts` reads the structure of a file in which a statement is still being
  written. The parser takes the code behind such a statement for a part of it, so what is
  missing is written over the blanks behind it before parsing. Offsets stay the same, but
  in badly damaged code tokens are blanked or moved as well, so text always comes from the
  original source. Refactorings, the formatter, statement moves, and intentions share this
  tree. They refuse code that is unfinished itself or whose place is not certain. A sound
  file keeps the tree it has.
- `syntaxTree(state)` can be incomplete, because background parsing stops after a time
  limit. A command that the user starts takes `ensureSyntaxTree` and does nothing, with
  a reason, or only the plain text edit, when that is `null`. Only decorations and
  auto-import, which must not hold up typing, may read the partial tree, and the search
  for the test at the cursor, where a miss only runs more tests.
- `src/editor/document-load.ts` marks the transactions that put another text into the
  editor, which ends a running edit session, and empties the undo history, so that no
  edit of one document reaches the next.
- `src/editor/intentions/` separates planning from the CodeMirror menu. A planner is a
  pure function of the source, the cursor, and the type model, with one module per kind
  of action; `expected.ts` tells which type a place asks for, and `mismatches.ts` finds
  what does not fit. `src/editor/editing/` separates refactoring, JavaDoc, clipboard,
  line breaks, statement moves, and command behavior. Auto-import (with pruning),
  import folding, and method-call input are independent leaves. What auto-import does
  after a pause stays out of the undo history, and therefore waits until a rename ends.
  `src/editor/java-structure.ts` finds strings, comments, brackets, and statement
  ends for input handling while the code does not parse yet.
  `src/editor/composition.ts` corrects what WebKitGTK does differently while an input
  method composes text, and adds nothing to the editor in other engines.
- Completion templates separate the templates themselves (`live-templates.ts`,
  `postfix-templates.ts`, `loop-template.ts`) from their context, variables, and
  insertion.
- `src/java-format/` owns the Java layout rules: `tree.ts` completes the syntax tree
  with the tokens the grammar leaves out, `indentation.ts` gives the column of a line,
  and `whitespace.ts` decides on spaces, line breaks, and blank lines between tokens
  and turns them into edits. `src/java-format.ts` adds the import block to them for the
  reformat command. `src/editor/java-indent.ts` applies the same columns to a line
  being typed. `src/completions/imports.ts` owns the order of import statements.
- Native `leetcode/` separates pooled clients/parsing/request log/tests;
  `update/` separates source validation, rebuild/environment setup, progress, and tests.
  A new commit is an update only when it changes the app sources that the rebuild
  script recorded in the build (`APP_SOURCE_PATHS`), uncommitted changes included.
  `project_search/` and `commands/` retain cohesive implementation with owned tests.
  Runner process leaves separate control/registry, capture/cancellation, and marker
  progress; native Git/runner test trees separate acceptance suites by behavior.

Project search debounces after immediate filename filtering and allows one native
search at a time. It scans saved text without an index, skipping generated
folders, binary/oversized files, and symlinks. Editable problem-file results
navigate to documents; other text results stay sidebar previews.

Ps metadata loads in the background per repository and refreshes after dependency
changes. Type-member inspection batches/caches lazy requests, discards stale
repository/Gradle results, and revalidates known types when the app becomes active.
It reads public method/field signatures without initializing classes; Ps
completion state remains in `src/completions/library.ts`.

## Public contracts and shared wiring

- Frontend consumers import backend DTOs and `BackendClient` from `src/backend.ts`;
  definitions live only in `src/backend/contracts.ts`. Normal command calls
  belong in `client.ts`, and the default bridge in `transport.ts`, with the
  picker exception above.
- Preserve `src/app.ts` exports for `LeetcoderApp` and compatibility helpers,
  `src/editor.ts` exports for `JavaEditor`/actions, `src/completions.ts` for
  completion/source APIs, and `src/domain/index.ts` for domain planning.
  Internal modules may be imported by focused tests; compatibility moves
  must not force caller path churn.
- Preserve native command names, arguments, DTO serialization, and event names.
  Command wrappers live in `commands.rs` and the update facade, registration
  in `lib.rs`, and shared wire models in `models.rs`. A DTO change updates
  frontend contracts/client and native consumers/tests together.
- Define every shortcut in `src/shortcuts.ts`; UI labels use
  `shortcutLabel(id, macPlatform)`. Keep keymap and `event.code` Alt matchers
  in `editor.ts` aligned with the policy in the `src/shortcuts.ts` header.
  Mac Cmd pairs with Linux Alt. The Ctrl twin is bound on Linux too, unless the
  entry is `linuxAltOnly` because Linux software uses that chord for something
  else; platform-independent chords and modifier display ordering are documented
  there.
- Preserve ordered imports in `src/styles.css` and the DOM class contract.
  Coordinate `src/styles/theme.css` with `src/editor/theme.ts`.

## Ownership and focused checks

Claim the owner, exact source/test paths, read-only dependencies, existing
contracts, and focused checks before editing. For example:

```text
Owner: Git response adapter
Writes: src/backend/normalizers/git.ts, tests/frontend/backend/git.test.ts
Reads: src/backend/contracts.ts, src-tauri/src/models.rs
Contract: existing BackendClient / Git DTOs
Checks: focused Git adapter suite; coordinated final typecheck
```

Assign independent leaves and their tests in parallel. App/editor/completion/
backend facades, native facades/registration, public barrels, shared models,
`src/app/types.ts`, `normalizers/common.ts`, and ordered CSS imports each have
one owner. Shared contracts can be read in parallel; changes to them and their
direct implementation precede dependent consumers/tests. Pause dependent streams
while integrating a changed contract. No two writers share an existing test file.

| Workstream | Focused coverage and ownership constraint |
| --- | --- |
| Domain | `tests/domain/`; owner includes the matching domain module. |
| App | `tests/frontend/app/`; assign controller/view/helper suites with their source. Lifecycle, background-services, and project-search integration suites share single-owner `lifecycle-harness.ts` / `lifecycle-mocks.ts`. |
| Backend | `tests/frontend/backend/`; one normalizer per owner. `files-problem.test.ts` covers two adapters and remains single-owner. Client/transport/error work owns `transport-client.test.ts`. |
| Editor | `tests/frontend/editor/`; facade/keymap integration has one owner. `helpers.ts` is a shared read-only fixture unless explicitly assigned. |
| Java types | `tests/frontend/java-types/`; the parser, relations, and library table have one owner together. Expected types come from javac, not from the engine. |
| Completions | `tests/frontend/completions/`; `helpers.ts` is read-only. Source analysis contracts integrate with facade/template consumers before test changes. |
| Preview | `tests/frontend/dev-mock/`; backend, storage, and test-runner suites match the preview leaves. |
| Services | Their individual suites in `tests/frontend/`, including Java format/refactor, diagnostics, generation, updates, and rebuild-script behavior. Preserve existing javac checks for refactoring. |
| Native features | Tests in each owned feature tree. Repository file/collision/no-clobber/security tests stay acceptance checks; duplicate template tests preserve generated-text assertions. |
| Styles | Own exact partials; entry owner resolves cross-partial moves and order. Check build and affected UI behavior after integration. |

Some internal contracts require sequential integration even within a feature:
Git status/path snapshots; metadata caches/fingerprints/process output/helper
schemas; completion analysis values; duplicate token/member contracts. Duplicate
dependencies flow from transformation to references/syntax/edits, references to
syntax, and syntax/edits to lexer. Keep each cache/subprocess lifetime under its
feature owner. Do not add a common scanner/process abstraction solely because
names look similar: domain/completion masking have different semantics, and
native process limits/cancellation differ.

## Refactoring and verification

The 2026-09-30 responsibility splits are implemented. Verification results and
desktop installation are reported separately; the module map does not establish
either. The app/editor facades remain larger integration boundaries, while
cohesive controllers, completion templates, parsers, acceptance suites, and
styles remain intentional size exceptions.
About 500 lines is a review threshold, not a hard limit: split by responsibilities,
dependency direction, or competing ownership. Keep cohesive parsers, controllers,
acceptance suites, and styles together when extraction adds only forwarding or
shared state. Do not broaden internal visibility merely to move code.

Move tests without deleting cases or weakening assertions. Compiling generated
Java templates would be a separate coverage improvement. Record before/after
sizes, cohesive exceptions, unchanged public contracts, and verification results.
The historical [performance audit](performance.md) does not establish current
refactor timings or verification results.

The integrator coordinates focused and full verification once after integration,
with low worker settings to avoid overlapping heavy runs. Required checks are
`npm run typecheck`, `npm test`, `npm run build`, Rust format/test/check, followed
by `npm run rebuild` for source changes affecting desktop behavior. Use a
temporary `CARGO_TARGET_DIR` and `CARGO_INCREMENTAL=0` for disposable Rust checks
and remove it afterward; the installing production rebuild intentionally retains
`src-tauri/target`. See [build commands](../README.md#install-run-and-build).
Report automated checks, desktop installation/relaunch, failures, and unverified
areas separately; a frontend build does not update the installed desktop app.
