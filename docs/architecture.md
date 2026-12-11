# Architecture

AI Compare Studio is a VS Code extension with two parts that talk through messages: the **extension host** (Node.js, can run programs and read files) and a **Webview** (React page in the editor area, cannot do either).

```text
 VS Code                         Extension host (src/)                      Programs on your computer
 ┌───────────────┐   commands    ┌──────────────────────────────┐          ┌─────────────────────┐
 │ Activity bar, │──────────────▶│ extension.ts                 │          │ claude / codex /    │
 │ tree views,   │               │  commands, status bar, trees │          │ copilot / pi /       │
 │ status bar    │               │ ui/controller.ts             │ spawn    │ pi / custom         │
 └───────────────┘               │  validates Webview messages, │─────────▶│ (argument arrays,   │
 ┌───────────────┐  postMessage  │  asks for consent            │ stdin/   │  no shell)          │
 │ Webview (React│◀─────────────▶│ services/studio.ts           │ stdout   └─────────────────────┘
 │ dist/webview) │  zod-checked  │  judge, review, consolidate, │
 └───────────────┘               │  workflow                    │          ┌─────────────────────┐
                                 │ core/orchestrator.ts         │─────────▶│ Git (worktrees)     │
                                 │  queue, limits, timeouts,    │          └─────────────────────┘
                                 │  retry, cancel, state machine│
                                 │ providers/* adapters         │
                                 │ core/sessions.ts (JSON files)│
                                 └──────────────────────────────┘
```

## Layers and the one rule

Everything under `src/core`, `src/providers`, `src/services` and `src/infrastructure` does **not import "vscode"**. Only `src/extension.ts`, `src/ui/panel.ts` and `src/ui/trees.ts` do. The controller talks to VS Code through the `HostApi` interface (`src/ui/hostApi.ts`). That is why the orchestrator, adapters and controller are tested with plain Vitest, mock command-line programs and a fake host, without starting VS Code.

| Folder                | Job                                                                                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`           | Domain: types, run state machine, prompt resolution and composition, context building, session store, orchestrator, evaluation (rubric, blind labels, scoring), ranking, Git worktrees, export, prompt library |
| `src/providers/`      | One adapter per agent tool (`claude`, `codex`, `copilot`, `pi`, `custom`), the registry, shared parser helpers                                                                                                 |
| `src/services/`       | `StudioService` (judge, cross review, consolidation, follow-up, workflow), settings reader, diagnostics                                                                                                        |
| `src/infrastructure/` | Program launching and killing, path and glob safety, secret redaction, sensitive-file list, atomic JSON files, logger, Git helper                                                                              |
| `src/ui/`             | `StudioController` (Webview messages), `HostApi`, `StudioPanel`, tree views                                                                                                                                    |
| `src/shared/`         | Message schemas (zod) and settings types shared with the Webview                                                                                                                                               |
| `webview/`            | React app built by Vite into `dist/webview/index.js` and `index.css`                                                                                                                                           |

## A run, step by step

1. The Webview sends `run` with the prompt, chosen agents and attached context items. The controller validates it with the zod schema. Anything that fails is dropped and logged.
2. The controller checks Workspace Trust, resolves variables (only seven fixed names; the editor-derived ones come from the host, never from the Webview), builds the context (`buildContext`), and shows the data-sharing confirmation.
3. In implementation mode it creates one Git worktree per agent from the same base commit.
4. `Orchestrator.startSession` saves an **immutable snapshot** of the prompt and context manifest, queues one run per agent and returns at once.
5. For each run the orchestrator asks the adapter for an `ExecutionRequest` (program, argument array, environment, working folder, stdin text, security posture), checks the security policy, then starts the process with `shell: false`.
6. Output lines are parsed by the adapter into `AgentEvent`s (text delta, text block, tool, usage, warning, error). The orchestrator appends text, updates the run, saves the session and emits an event. The controller batches text updates (about every 60 ms) before posting them to the Webview.
7. When a process ends, timeouts fire or the user cancels, the whole process tree is killed (`taskkill /T /F` on Windows) and the run reaches a final state.

### Run states

`IDLE → QUEUED → STARTING → RUNNING → COMPLETED | FAILED | CANCELLED | TIMED_OUT | INTERRUPTED` (plus `WAITING_FOR_APPROVAL`). A run that is retried goes back to `QUEUED`. On start-up, any session still marked running (VS Code closed in the middle) is marked `INTERRUPTED`. Invalid moves throw, so a finished run cannot be revived by a late event.

### Retry rules

Automatic retry applies only to comparison runs, only for non-authentication failures, up to the setting. Implementation runs are never retried automatically, because they may already have changed files.

## Same prompt for every agent

Every run stores the exact text sent (`dispatched.text`), its length and SHA-256 hash, and a list of **transformations** (for example "Attached context included.", "Agent-specific instructions appended.", or an adapter note such as "Prompt sent in the -p argument (no stdin support)."). If you add no context, shared instructions or per-agent instructions, all agents get the identical text and the same hash. The Compare page shows this before you send.

## Evaluation

- `labelCandidates` gives answers neutral labels ("Candidate A", …) and, in blind mode, shuffles them with a seeded random generator so the order is reproducible.
- `buildJudgePrompt` puts every answer inside a fenced block with a random nonce and tells the judge to treat the content as data. This reduces, but cannot remove, prompt injection from an answer.
- The judge returns scores per criterion. `parseJudgeOutput` checks the JSON, clamps scores to 0–10 and **ignores any total the judge wrote**. `weightedScore` computes the total from the rubric weights.
- A judge is left out of its own answer when at least two other answers remain; otherwise the result is marked `selfIncluded`.
- `aggregate` averages judges; a spread of 2 points or more is flagged as disagreement.

## Storage

Default folder: VS Code's global storage for the extension (or `aiCompareStudio.storage.location`). Inside: `sessions/<id>/session.json` (with raw logs, run prompts and diffs next to it), `prompts.json` (prompt library), `exports/` and `scratch/` (empty working folders for runs that must not see your workspace). Files are written atomically (temporary file, then rename, with a retry for Windows file locks). Session ids and artifact names are validated, and every path is checked to stay inside the storage folder.

## Webview

- React 19, no router, one reducer (`webview/src/state.ts`). The page is served with `default-src 'none'`; scripts only with a per-load nonce; styles and images only from the extension folder.
- Agent Markdown is parsed by `marked`, then cleaned by DOMPurify (no scripts, images, forms, styles, iframes or live links), then code is highlighted with highlight.js.
- Colours come from VS Code theme variables, so dark, light and high-contrast themes work.
- The Webview keeps no secrets. It can only ask the host to do things from the fixed message list in `src/shared/protocol.ts`.

## Adding a provider

Implement `ProviderAdapter` (detect, capabilities, `buildExecutionRequest`, a parser) and add it to the registry. The orchestrator, UI and security gating need no change, because the adapter states its own capabilities and limits.
