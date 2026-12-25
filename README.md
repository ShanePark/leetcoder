<h1><img src="src-tauri/icons/icon.png" width="40" height="40" alt="leetcoder app icon: a white ghost holding a green check mark" /> leetcoder</h1>

A desktop editor for solving Java problems in the `ps` repository: browse problems,
edit solutions, run JUnit tests, and review and commit changes.

leetcoder is an unofficial personal tool. It is not affiliated with, endorsed by, or
sponsored by LeetCode, and LeetCode is a trademark of its owner. Problem descriptions
are fetched when you open a problem, for your own use, and none are included in this
repository.

<p align="center">
  <img src="artifacts/leetcoder-editor.png" width="960" alt="leetcoder showing the daily problem's solution with its JUnit tests in the editor and five passing tests in the Tests tab" />
</p>

## Why leetcoder

You write the solution yourself; the app takes care of everything around it.

- **You solve, AI reviews.** The AI never writes your solution on its own. When
  you are done, **AI review** checks correctness, edge cases, and complexity
  against your test run, and you can ask follow-up questions. It changes code
  only when you ask, as a diff you accept or reject.
- **The chores are automated.** Today's problem arrives with its description and
  a ready-to-run solution file, **Fill test** turns the examples into JUnit
  assertions, and **Add case** turns a failing case into a new test.
- **A real editor, not a browser text box.** Java completion and refactors,
  one-key test runs, and commit and push to your solutions repository, in one
  window.

<p align="center">
  <img src="artifacts/leetcoder-ai-review.png" width="480" alt="Review tab with an AI review of the solution, a follow-up question and its answer, and the usage meter" />
  <img src="artifacts/leetcoder-ai-diff.png" width="480" alt="Diff dialog showing an AI-proposed change with Accept and Reject buttons" />
</p>

## Features

- **Problems and workspace:** open the daily problem or paste a problem's URL,
  read its description, and create a solution; the daily card shows a disabled
  **Opened** button while that file is open. Browse by difficulty,
  search files and saved contents, and duplicate, rename, or delete solutions.
- **Java assistance:** complete variables, members, constructors, types,
  methods to override, and names for new variables, with what fits the expected
  type first. Types are read from the unfinished code, through chains of calls,
  generics, and lambda parameters, for classes in the same file, the Java
  library, and the classpath. Calls show their overloads and parameters.
- **Editing:** use live and postfix templates (`fori`, `words.for`), automatic
  imports, statement completion, formatting that keeps the cursor in place,
  JavaDoc (filled from a copied `Runtime` result), find in file, a jump to the
  next compiler error, and same-file navigation with a way back.
- **Refactoring:** rename variables, methods, classes, and labels in place with
  a check for conflicts, introduce variables, extract methods, and inline both
  only where the behavior stays the same; a refusal says why. Code that
  throws may throw at another point, or another exception. Code actions
  (Alt+Enter) create missing methods, fields, and classes, change parameters
  with their calls, and convert loops and conditions. Debug badges offer
  **Delete** for one statement and **Delete all** for the current file, except
  for output that also changes something, such as `println(queue.poll())`. Each
  action takes one undo step.
- **Tests:** run the class with **Run** or the test at the cursor with
  **Run selected**, follow progress, stop execution, and inspect results and
  output. A verdict line tops the test list, and a draggable split separates the
  list from the output. Compiler diagnostics also appear while editing.
- **AI tests:** with a Claude or OpenAI API key, **Fill test** writes the examples into a
  bare `test()`, and **Add case** turns a pasted failing case, time-limit
  result, or described stress case into the next `testN()` method.
- **AI review:** **AI review** reviews the open solution with a model you choose,
  including the last test run when the code is unchanged, and streams the result
  into the **Review** tab in English or Korean. Ask follow-up questions there; the
  answers stream in as Markdown from the review model. Only when you explicitly ask
  for a change, such as a fix, does the AI propose one: a whole-file change that
  opens as a unified diff with **Accept** (Enter) and **Reject**. Accept applies it as
  one undoable edit and is blocked if the editor changed since. A live meter shows
  tokens and cost for the review and its follow-ups; output tokens and cost are
  estimates (≈) until each answer finishes.
- **Git:** review changes and diffs, select files, discard selected changes, and
  commit or commit and push after a confirmation where Enter confirms and Esc
  cancels. Commit & Push fast-forwards from the upstream first and stops before
  committing when the branch cannot fast-forward.
- **Workspace preferences:** autosave, tabs, external file change detection,
  resizable panes, theme and font settings, and a searchable keyboard shortcut
  list backed by [the shared definitions](src/shortcuts.ts). Shortcuts use Alt on
  Linux and ⌘ on macOS, such as Alt+F and ⌘F for find in file; F2 jumps to the next error.
  Linux also accepts the familiar Ctrl forms, such as Ctrl+F and Ctrl+,.
  Workspace shortcuts show or hide Problems, Tests, and Git and start a commit,
  and holding the modifier shows their keytips.

## Install, run, and build

Build from this repository's source using the instructions for your OS.
`npm run rebuild` prints the path of its log when it finishes or fails.

### macOS

Install [Node.js 22 LTS](https://nodejs.org/),
[Rust stable through rustup](https://rustup.rs/), and JDK 17.
Install Xcode Command Line Tools:

```bash
xcode-select --install
```

From a checkout of this repository, run:

```bash
npm run rebuild
```

This installs the locked npm dependencies, then builds, installs, and launches
`/Applications/leetcoder.app`, which you can keep in the Dock. To update after changing or pulling source, run `npm run rebuild`
again.

### Ubuntu 24.04

Install [Node.js 22 LTS](https://nodejs.org/) and
[Rust stable through rustup](https://rustup.rs/), then install JDK 17 and the
native build dependencies:

```bash
sudo apt-get update
sudo apt-get install -y \
  openjdk-17-jdk build-essential curl wget file libssl-dev libxdo-dev \
  libayatana-appindicator3-dev librsvg2-dev libwebkit2gtk-4.1-dev
```

From a checkout of this repository, run:

```bash
npm run rebuild
```

This installs the locked npm dependencies, then builds, installs, and launches
`~/.local/lib/leetcoder/leetcoder.AppImage`.
The launcher is installed at `~/.local/share/applications/leetcoder.desktop`.
To update after changing or pulling source, run `npm run rebuild` again.

## Use

Choose a `ps` repository containing `build.gradle`, `settings.gradle`, `gradlew`,
and `src/main/java/shane/leetcode/problems/{easy,medium,xhard}`. The supported setup
uses Java 11 source/target compatibility and Gradle 7.3.3; the app prefers JDK 17 and
falls back to JDK 11.

1. Open today's problem or paste a problem's URL, then choose **Create file** or
   **Open file**.
2. Edit your solution; changes save automatically. Use **Duplicate** to start
   another attempt with the same test harness.
3. Run the class or an individual test and inspect results in **Tests**.
4. Optionally choose **AI review** and ask follow-up questions in **Review**.
   In **Settings → AI**, under **API keys**, connect Claude, OpenAI, or both.
   Paste an API key into its provider card, save it, then use **Test connection**
   to check model access without starting a generation. Press Esc to cancel an
   edit and stay in Settings. Choose a test-generation model for each
   connected provider, and drag a provider or use its arrow button to set which
   one is used first. Choose a review or help model from its provider tab when
   opening those actions.
   **Usage** compares local requests, token counts, and costs. Select a provider
   or model in the chart legend to see its usage.
5. Review diffs in **Git**, select files, choose **Commit** or **Commit & Push**,
   and confirm.

AI keys are stored in separate files in the app config directory. On macOS and
Linux, file permissions allow only the current user to read and write them.
Existing key files continue to work. Keys saved only in Keychain need to be
registered once again in **Settings → AI**.

## Development

Run the desktop app in development mode from the repository root:

```bash
npm ci
npm run tauri -- dev
```

See [AGENTS.md](AGENTS.md) for contribution and verification instructions, and
[architecture and work ownership](docs/architecture.md) for module boundaries.
