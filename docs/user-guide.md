# User guide

## Before you start

1. You need at least one agent command-line tool already installed and signed in. The five supported agents are **Claude Code**, **OpenAI Codex**, **GitHub Copilot CLI**, **PI Agent** and **Grok CLI**; each was run live with small prompts (see [provider-capabilities.md](provider-capabilities.md)).
2. Open a folder in VS Code and trust it (**Manage Workspace Trust**). Agents do not start in an untrusted workspace.
3. Open the studio: click the **AI Compare** icon in the Activity Bar and press the "Open Studio" button, or use **Ctrl+Alt+C**, or the status-bar item "AI Compare", or the Command Palette entry **AI Compare: Open Studio**.

The **Agents** tab shows each tool: installed or not, version, sign-in state and what limits it can enforce. If something is missing, the tab shows the vendor's install command. The extension does not install tools for you. **Sign in…** opens a terminal with the sign-in command typed but not run; you press Enter.

## Compare responses (the main use)

1. **Compare** tab → write the shared prompt. Variables you can use: `{{workspaceName}}`, `{{currentFile}}`, `{{selectedText}}`, `{{gitBranch}}`, `{{taskDescription}}`, `{{language}}`, `{{framework}}`. The first five come from your editor. You type `taskDescription` and `framework` in the Variables box. Environment variables are never inserted. Placeholders that cannot be filled are sent as written and flagged.

   **Examples.** The Variables box lists every `{{name}}` that appears in your prompt, so type the placeholder first and the box appears.

   - Reuse one prompt with a different task each time. Prompt: `Review this change and list risks.\n\nTask: {{taskDescription}}`. Type `add retry to the upload client` in the `taskDescription` box. The agents receive "Task: add retry to the upload client".
   - Pin a technology. Prompt: `Write a unit test for {{taskDescription}} using {{framework}}.`. Enter `the invoice total calculation` and `pytest`. The agents receive "Write a unit test for the invoice total calculation using pytest."
   - Mix with editor variables. Prompt: `In {{workspaceName}} (branch {{gitBranch}}), explain what {{currentFile}} does for a {{framework}} developer.` Only `framework` is typed by you; the rest are read from your editor.
   - Compare the same question across stacks: run once with `framework` = `React`, change it to `Vue`, run again, and compare the two sessions on the Sessions tab.

   The built-in templates all use `{{taskDescription}}`. None uses `{{framework}}` yet, so add it to your own prompt or save the prompt as a template.

2. **Context**
   - **Explicit** (default): only what you attach is sent (Files…, Folder…, Active editor, Selection, Git diff, Git status). Agents run with tools off where their tool can do that.
     - **Attach a file, step by step:** (1) open the **Compare** tab and scroll to the **Context** box, which has the row of buttons Files…, Folder…, Active editor, Selection, Git diff, Git status. (2) Click **Files…** and pick the file, or open the file in a text tab first and then click **Active editor**. (3) The attached item appears in the list below the buttons. Check that the context hash in the panel header is no longer `e3b0c44298`, which is the hash of empty text. **Active editor** and **Selection** use the last text file you looked at, because the studio tab itself is not a text file. If the file is shown in a rendered or custom editor, the whole file is still attached, but **Selection** only works in a normal text editor (right-click the tab, **Reopen Editor With…**, **Text Editor**).
     - **Shortcut:** right-click a file in the Explorer and choose **AI Compare: Compare Active File**. It attaches that file and opens the studio.
   - **Workspace**: agents may read workspace files with their own read-only tools. Attach-time filtering does **not** limit what they read.
   - The manifest shows what was included, what was left out and why, estimated tokens (an estimate, not a measurement) and a hash.
3. Tick the agents. Optionally choose a model per agent: a drop-down of the models the agent's own CLI reports (Claude, Codex, Copilot), with **Other…** to type any name, or a text box where the CLI cannot list models. Empty means the CLI's own default. The list is what the CLI knows, not a guarantee that your account can use every entry. Optionally add **shared instructions** (sent to every agent) or switch on **agent-specific instructions** (agents then no longer get an identical prompt; the preview says so).
4. **Show what will be sent** lists, per agent, the exact length, the prompt hash, every change made to your prompt, and the safety limits that tool enforces or does not enforce.
5. **Run All** (or Ctrl+Enter in the prompt box). A VS Code dialog names who receives your data. Approve it.
6. Panels stream as answers arrive. Each shows status, model, time, tokens, tool activity, and buttons: Copy, Cancel/Retry, Plain/Rendered, Open in editor, Save, Raw output, Logs, Sent prompt, Continue, Review with…, Compare with… (opens the VS Code diff editor).
7. Layouts: two columns, three columns, grid, stacked, focused (tabs). Drag the dividers or use the arrow keys on a divider to resize. **Synchronized scrolling** is optional. The layout is saved.

A failed or missing agent never stops the others. Use **Retry failed agents** (comparison runs only).

## Continue a conversation

Press **Continue** on a finished panel and type a follow-up. If the tool's session was kept (setting `execution.persistProviderSessions`, Claude and Codex), it resumes it. Otherwise the earlier task and answer are sent again with your message, and the panel says "replayed context".

## Review: cross review, AI judge, consolidation

On the **Review** tab (needs at least two completed answers):

- **Cross review**: each chosen reviewer reviews the other agents' answers.
- **AI judge**: pick one or more judges and a rubric. Weights must total 100 (the badge turns red otherwise). **Blind** (default) hides agent names and shuffles the order. The judge returns scores per criterion; the extension computes the weighted total, so judges cannot change weights. If several judges disagree by 2 points or more, it is flagged. Scores are a model's opinion, not a measurement.
- **Consolidate**: one agent merges the answers into a single result, with sources listed.
- **Run workflow**: the predefined sequence cross review → judge → consolidate → **your approval**. Approving only records your decision. Nothing is merged, pushed or deployed.

Each of these sends the prompt and the agents' answers to the agents you choose and asks for confirmation first.

## Compare implementations (Git worktrees)

Set **Run mode** to "Compare implementations", or use the **Worktrees** tab. Needs a Git repository with at least one commit.

- Each agent gets its own worktree and branch from the same base commit, outside your working folder.
- Agents that can limit writes to the workspace (Claude and Codex; see the matrix) may edit files there. Copilot, PI and Grok cannot, so they are blocked unless you allow unrestricted agents.
- After a run, the Worktrees tab shows changed files, a diff summary and, if you configured `aiCompareStudio.worktree.verifyCommand` (for example `["npm","test"]`), the result of that command run inside the worktree. **Diff** opens it in the editor.
- Nothing is merged, pushed or deleted for you. **Remove…** asks first, lists uncommitted files, and deletes the branch only if it has no unmerged work. To adopt a result, merge or cherry-pick that branch yourself.
- Implementation runs are never retried automatically.

## Sessions

The **Sessions** tab (and the sidebar list) shows saved sessions: search, filter by agent or mode, open, rerun the prompt, rename, duplicate, export, delete. Sessions that were running when VS Code closed are marked **interrupted**. Old sessions are removed after `sessions.retentionDays` (default 90; 0 keeps everything).

**Export** writes Markdown, JSON and an HTML report to the extension's storage folder (`exports/session-<id>/`) after a confirmation. Exports contain your prompt, the agents' answers, scores and the context manifest, with secret-looking values redacted. They leave out the composed prompt sent to each agent, so attached file bodies are not copied (an answer can still quote a file). Raw logs are left out unless you turn them on.

## Prompt library

14 built-in templates: general AI comparison, architecture design, code review, security review, bug investigation, root-cause analysis, implementation comparison, Azure architecture, D365 F&O functional analysis, D365 F&O technical analysis, X++ code review, Power Platform solution design, documentation generation, research and fact-checking. Search, favorite, duplicate, edit your own, import and export JSON. **Use** loads a template into the Compare tab. Built-in templates can be customised as your own copy.

## Commands and menus

Command Palette (**AI Compare: …**): Open Studio, Run Selected Agents, Compare Active File, Compare Selected Text, Compare Git Diff, Cancel All Agents, Retry Failed Agents, Open Session History, Run AI Judge, Run Cross Review, Create Agent Worktrees, Export Session, Manage Agents, Open Settings, Run Diagnostics. Right-click in an editor (with a selection: Compare Selected Text) or on a file in the Explorer (Compare Active File). Status bar shows "AI Compare: running" while agents work.

## Settings

Open the **Settings** tab or search "AI Compare Studio" in VS Code settings. Settings that choose programs or relax security (executable paths, custom agents, verify command, storage location, security policy) are user-level only, so a repository cannot set them. Defaults:

| Setting                                             | Default                     |
| --------------------------------------------------- | --------------------------- |
| `providers.enabled` / `providers.default`           | all five / Claude and Codex |
| `execution.defaultMode` / `contextMode`             | compare / explicit          |
| `execution.maxParallel`                             | 4                           |
| `execution.timeoutSeconds` / `globalTimeoutSeconds` | 300 / 900                   |
| `execution.retryMaxAttempts`                        | 1                           |
| `execution.persistProviderSessions`                 | off                         |
| `security.policy`                                   | strict                      |
| `security.allowUnrestrictedAgents`                  | off                         |
| `context.maxBytes`                                  | 200,000                     |
| `context.redactSecrets`                             | on                          |
| `evaluation.blind`                                  | on                          |
| `export.includeRawLogs`                             | off                         |
| `sessions.retentionDays`                            | 90                          |

## Custom agents

Add entries to `aiCompareStudio.customAgents` (user settings JSON), for example:

```json
"aiCompareStudio.customAgents": [
  {
    "id": "my-tool",
    "displayName": "My Tool",
    "executable": "C:/tools/my-tool.exe",
    "args": ["--json"],
    "inputMode": "stdin",
    "outputMode": "text",
    "cwdPolicy": "scratch",
    "envRefs": []
  }
]
```

Other fields: `cwdPolicy` (`workspace`, `scratch` = an empty folder, `worktree`), `inputMode` (`stdin` or `file` with the `{promptFile}` placeholder), `outputMode` (`text`, `json` with `textPath`, `jsonl`), `{model}` placeholder, `timeoutSeconds`, `supportedModes`, `attestedReadOnly`.

Then open the **Agents** tab and press **Review and trust…**. See [security.md](security.md) for what trust means and [provider-capabilities.md](provider-capabilities.md) for the field rules.
