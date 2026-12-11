# Changelog

## Unreleased

- Added: Grok CLI (`grok`, tested with 2.0.15) is the fifth agent. It streams its answer, reports token totals and tool activity, can be picked per run, and has its model list read from `grok models`. The sign-in line comes from `grok whoami` without showing the account name, and `XAI_API_KEY` counts too. The app also looks in `~/.grok/bin`, where Grok's installer puts the program.
- Added: how Grok is limited. Read-only (workspace context) uses a tool allow-list plus deny rules; a write and a shell command were refused when tested. Grok has no switch to turn every tool off, so "no tools" keeps only a task-list tool and the Agents page says so. The Grok sandbox does nothing on Windows, so implementation mode is blocked unless you turn on `aiCompareStudio.security.allowUnrestrictedAgents`. The confirmation dialog says the data goes to xAI, or to Cursor if you signed in through cursor.com. `~/.grok` is on the list of folders that are never sent.
- Changed: with five agents the Agents page and the picker use three columns (one row of five when the page is very wide). The answer grid shows five answers as 3 + 2.
- New setting default: `aiCompareStudio.providers.enabled` now includes `grok`. If you saved your own list, add `grok` to it or press Enable on the Grok card.
- Tests: Grok parser tests on real captured output, command-line tests for each access level, 20 new layout checks for five agents (90 in total), the real-agent window test now runs five agents (37 checks), and live tests for a Grok workspace read, a refused write and a cancelled run.

## 0.1.9

- Fixed: the Codex card could show a Codex warning line ("could not create PATH aliases") as the sign-in text. It now shows the "Logged in" line.
- Removed: Gemini CLI is no longer supported. The Studio now has four agents: Claude Code, OpenAI Codex, GitHub Copilot CLI and PI Agent (plus custom agents). A leftover `gemini` entry in your settings is ignored, and old sessions that contain Gemini runs still open. The `.gemini` credential folder stays on the list of files that are never sent.
- Changed: the layout is built for four agents. The Agents page shows four equal cards in one row (2 × 2 on medium widths, one column on narrow ones) with the buttons lined up at the bottom. The agent picker on the Compare page uses four equal tiles with the model box under each name. The new default layout is a 2 × 2 grid, and there is a new "Four columns" layout. If you set `aiCompareStudio.ui.layout` yourself, your choice is kept.
- Verified: Claude Code, OpenAI Codex, GitHub Copilot CLI (through Azure Foundry) and PI Agent 1.9.1 (through OpenRouter) were each run live through the Studio window: one run on an attached file, AI judge, consolidation, saved session and export.
- Fixed: the Sessions page showed an empty or old list until something was renamed or deleted. It now asks for a fresh list each time it opens.
- Tests: `npm run test:vscode-ui -- --live` drives the real window with the real Claude, Codex, Copilot and PI: detection, one run on an attached file, AI judge, consolidation, saved session, export and "ready" states (33 checks).
- Tests: `npm run test:vscode-ui` now covers 28 checks: Active editor, context mode, prompt library and variables, running two agents, Agents page Re-check and Test connection, Sessions (rename, duplicate, open), Review (cross review, AI judge, consolidate), export and Settings.

## 0.1.8

- Fixed: exports (`session.json`, `metadata.json`) contained the composed prompt of every run, including the bodies of attached files. They are now left out, old export files are cleaned up, and the docs and the export dialog say exactly what an export contains.
- Fixed: a session loaded twice (for example after a restart) became two copies, so runs, reviews and judge results added through one copy could be lost. Each session is now loaded once and shared.
- Fixed: a deleted or expired session stayed in memory and could be written back to disk.
- Fixed: starting a second VS Code window marked the first window's running agents as INTERRUPTED. Sessions now record which window owns them, and a window only repairs sessions whose owner is gone.
- Exports of the same session are queued, also across windows, and wait at most 60 seconds for each other.
- Added `.gitattributes` (LF line endings) and corrected the version in `package-lock.json`.

## 0.1.7

- Fixed: after a run was rejected as "not signed in", the agent stayed "needs-setup" even after you signed in, and Test connection was greyed out. Re-check now forgets the old failure and shows "sign-in unverified" again, Test connection is available for any installed, enabled agent, and the message says to press Re-check after signing in.

## 0.1.6

- Fixed: agents whose sign-in cannot be checked (GitHub Copilot CLI, Gemini CLI, PI Agent, custom agents) were shown with a green "ready" dot. They now show as "sign-in unverified" (amber), counted separately in the header. A successful run or Test connection turns them ready. A run rejected as not signed in turns them "needs-setup", for every agent. The Copilot sign-in hint now says `copilot login`.

## 0.1.5

- Fixed: **Active editor** (and **Use active editor**) did nothing when the file was shown in a custom editor, such as a rendered Markdown editor, because that is not a text editor. The studio now uses the last file tab you looked at, opens it from disk, and asks which open file to use if it cannot tell. **Selection** still needs a normal text editor. An end-to-end test covers a file in a custom editor.

## 0.1.4

- Fixed: the **Active editor** and **Selection** buttons always answered "no active text editor", because VS Code reports no active editor while the studio tab has focus. They now use the last text file you looked at. An end-to-end test covers it. The user guide has step-by-step attach instructions.

## 0.1.3

- Fixed: the built-in prompt templates showed the two characters `\n` instead of line breaks (for example `{{taskDescription}}\n\nAnswer clearly...`). They now contain real line breaks, and a test guards this. The user guide now has examples for `{{taskDescription}}` and `{{framework}}`.

## 0.1.2

- The model box on the Compare page is now a drop-down when the agent's own CLI can list models: Claude Code (aliases from `claude --help`), OpenAI Codex (`codex debug models`, only entries Codex marks as listed) and GitHub Copilot CLI (choices from `copilot --help`). "Other…" lets you type any model name. Agents whose CLI cannot list models (Gemini, PI, custom) keep the text box. The list shows what the CLI reports, not what your account is allowed to use. Model lists load in the background (Codex takes a few seconds), so they never delay agent detection or a run.

## 0.1.0

First local build.

- Run one prompt on several agent command-line tools in parallel: Claude Code, OpenAI Codex, Gemini CLI, GitHub Copilot CLI, PI Agent and custom command-line agents.
- Streaming response panels with layouts (two columns, three columns, grid, stacked, focus), resizable columns and optional synchronized scrolling.
- Modes: compare responses, compare implementations in separate Git worktrees, cross review, AI judge with a weighted rubric (blind and shuffled by default), consolidation, and a predefined workflow (cross review, judge, consolidate, human approval).
- Sessions saved on disk with prompt, context manifest, per-agent results, reviews and scores; rename, duplicate, delete, export (Markdown, JSON, HTML) and retention.
- Prompt library with 14 built-in templates, favorites, import and export.
- Context: files, folders, active editor, selection, Git diff and status, with secret redaction and exclusion of sensitive files.
- Security: Workspace Trust, strict CSP in the Webview, validated Webview messages, strict and standard security policies, disclosure before data is sent, trust approval for custom agents.
- Docs, mock-CLI integration tests, UI check in headless Chrome, VS Code end-to-end test, live smoke tests.

Not done in this version: Gemini CLI, PI Agent and signed-in Copilot CLI were not run live (not installed or not signed in on the build computer). Foundry, Azure OpenAI, Ollama, MCP and remote agents are planned, not built. See docs/azure-roadmap.md.
