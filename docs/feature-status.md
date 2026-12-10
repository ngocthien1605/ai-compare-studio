# Feature status

Honest status of every area in the original brief. "Verified" means I ran it here and saw it work. "Tested with mocks" means automated tests with mock command-line programs or fake hosts, not the real tool.

## Providers

| Item                                              | Status                                                                                                                             |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code adapter                               | Done. **Verified live** (2.1.341): detection, streaming, tools-off, read-only, cancel, a run through the real extension host       |
| OpenAI Codex adapter                              | Done. **Verified live** (0.173.0): detection, run, read-only limits on Windows                                                     |
| Gemini CLI adapter                                | Implemented from official docs and open-source event definitions. **Not run live** (not installed; you chose to skip)              |
| GitHub Copilot CLI adapter                        | Implemented. Not-signed-in error path **verified live**. Signed-in runs and the tool deny lists **not verified** (not signed in)   |
| PI Agent adapter                                  | Implemented from official docs. **Not run live** (not installed; you chose to defer)                                               |
| Custom CLI agent                                  | Done. Tested with mocks. Needs explicit trust bound to a config hash                                                               |
| Capability detection, honest "unsupported"        | Done: each adapter reports streaming, resume, tools-off, read-only, write, usage, cost, prompt limits and notes; the UI shows them |
| Foundry, Azure OpenAI, Ollama, MCP, remote agents | **Not built.** Extension point exists; see azure-roadmap.md                                                                        |

## Modes

| Mode                                                                                      | Status                                                                                                                  |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| A. Compare responses (parallel, read-only, streaming, identical-prompt proof)             | Done. Verified live for Claude and Codex                                                                                |
| B. Compare implementations in Git worktrees                                               | Done. Tested with real Git and mock agents. **Not run with a real agent writing code**                                  |
| C. Cross review                                                                           | Done. Tested with mocks. Not run live                                                                                   |
| D. AI judge (rubric = 100, blind, shuffled, extension computes totals, disagreement flag) | Done. Tested with mocks. Not run live                                                                                   |
| E. Consolidation                                                                          | Done. Tested with mocks. Not run live                                                                                   |
| F. Custom workflow (predefined: review → judge → consolidate → approval)                  | One predefined workflow, with declined-approval path tested with mocks. A user-defined workflow editor is **not built** |

## Interface

| Item                                                                                                         | Status                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Activity Bar container with Agents, Sessions, Prompts views                                                  | Done. Opened in real VS Code by the e2e test (views not screenshotted)                                                       |
| Editor-area Webview with Compare, Sessions, Review, Worktrees, Agents, Prompt Library, Settings              | Done. Checked in headless Chrome (42 checks) and loaded in real VS Code (CSP, ready message)                                 |
| Layouts two, three, grid, stacked, focus; persisted; resizable; synchronized scroll                          | Done (UI check covers layouts and narrow widths; dragging a divider was not automated)                                       |
| Dark and light themes, narrow and wide                                                                       | Done, checked with VS Code theme variables in Chrome. Not checked inside VS Code high-contrast themes                        |
| Commands, editor and Explorer context menus, status bar, Output channel, native Diff Editor, Workspace Trust | Done. Command registration verified in VS Code; menus and diff editor not automated                                          |
| "Create Agent Worktrees" command                                                                             | Opens the Worktrees tab; worktrees are created when you start an implementation run                                          |
| Accessibility                                                                                                | Keyboard-operable tabs, divider and controls, labels, live regions, no colour-only status. No screen-reader testing was done |
| Settings under aiCompareStudio.*                                                                             | Done                                                                                                                         |

## Safety

| Item                                                                   | Status                                     |
| ---------------------------------------------------------------------- | ------------------------------------------ |
| Local-first, no telemetry                                              | Done. The source has no network code       |
| Strict CSP, validated messages, no shell strings, path and link checks | Done. Tested                               |
| Secret redaction, sensitive-file exclusion                             | Done. Pattern based; cannot be perfect     |
| No bypass flags by default; no token extraction                        | Done. A unit test checks all command lines |
| Security policies strict and standard; informed override               | Done                                       |
| Disclosure before data is sent                                         | Done                                       |
| Custom agent trust; exports without credentials or raw logs            | Done. Tested                               |
| Never merge, push or delete without asking                             | Done. Tested                               |

## Tests and tooling

| Item                                                  | Status                                                                                                                                         |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit and integration tests                            | Pass (see the final report for counts)                                                                                                         |
| UI check (headless Chrome)                            | Pass, 42 checks                                                                                                                                |
| VS Code end-to-end (mock and live)                    | Pass, 10 checks each                                                                                                                           |
| Lint, format check, typecheck (extension and Webview) | Pass                                                                                                                                           |
| Packaging and local install                           | See the final report                                                                                                                           |
| Not covered                                           | macOS and Linux; Gemini, PI and signed-in Copilot live runs; real agent writing code in a worktree; screen-reader use; very large repositories |
