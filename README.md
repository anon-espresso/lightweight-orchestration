# Lightweight orchestration for Windows

Coordinate built-in Codex subagents and Antigravity workers from one Codex chat. The queue checks available RAM before starting workers and provides an optional local dashboard. No Orca installation is required.

After installation, try this in a new Codex chat.

> /orchestration Ask agy to review the latest changes and a Codex worker to check the tests. Report both results here.

Codex uses its built-in subagents for Codex tasks. For requested Antigravity tasks it runs the signed-in `~/.gemini/bin/agy.exe` directly. The two providers have their own accounts, usage limits and tool permissions. Use only providers authorized for the project. Workers share the working folder, so give independent writers separate files.

## What stays open

Keep the Codex chat running to receive questions and results. The optional read-only link works on this PC while a run is active. Closing it has no effect on workers. The helper exits when the run finishes. If the chat stops waiting, return to it and ask for the queue status.

The queue samples available physical RAM every two seconds. Below 2 GiB it holds new launches. From 2 through 5 GiB it allows one worker. Above 5 GiB it allows two. Recovery requires three stable samples over four seconds. Starts are at least eight seconds apart. The limits govern new launches and cannot stop another program or an active worker from consuming more memory.

Antigravity releases its process when it returns a question and resumes its saved conversation after the answer. A native Codex ticket reserves capacity until the chat reports completion.

## Privacy

**Keep credentials and sensitive data out of prompts and replies.** The helper passes Antigravity tasks and replies to `agy --print` as command-line arguments, even when the queue reads tasks from standard input. Anyone with access to process command lines or logs that record them may see that text.

- The read-only dashboard shows task titles, statuses, memory readings and the reason for waiting. Use non-sensitive titles and keep the temporary dashboard link private.
- Terminal output and local queue snapshots can contain questions, conversation IDs, worker reports and errors. Run records remain under `%USERPROFILE%\AppData\Local\LightOrchestration` after the helper exits. Antigravity also keeps its own conversation history.
- Review logs and screenshots before sharing them. Keep run records and local skill backups out of the repository.

## Installation and recovery

Use a Codex chat with built-in subagents and Node.js 22 or newer on your Windows PATH. For Antigravity work, install and sign in to the CLI at `%USERPROFILE%\.gemini\bin\agy.exe`. This project was tested with Node.js 26.15.1 and agy 1.6.7. There are no npm packages to install.

From the repository root, run the tests in PowerShell. If they pass, run the installer as the Windows user who runs Codex.

```powershell
node --test
if ($LASTEXITCODE -ne 0) { throw 'Resolve test failures before installing.' }
.\Install.ps1
```

Start a new Codex chat in your project. The installer copies the skill to `~/.agents/skills/orchestration/SKILL.md` and puts the five runtime files in its `scripts` folder. You can move the repository after installation. If the installer finds an unfamiliar skill entry, it stops so you can review the existing instructions.

For an interrupted run, inspect the current status first.

```powershell
$lite = Join-Path $HOME '.agents\skills\orchestration\scripts\lite.mjs'
node $lite status
```

If the helper exited unexpectedly, confirm its workers have stopped. Use `node $lite recover RUN_ID` with the ID from the stale lock message. The command refuses to clear a live queue. It does not repeat work.

## Orca compatibility

**Fresh installs** create no Orca backup. You can use Codex and Antigravity directly. Orca-specific sessions and worktrees still require Orca.

**Replacing an existing Orca skill** only creates a backup if the previous entry matches the Orca version recognized by the installer. It saves that entry at `~/.agents/skills/orchestration/references/orca.md`.

To restore the previous instructions, run `.\Install.ps1 -Restore` from the repository root. Restore requires both a verified backup and a matching installed skill. It restores the instructions only and does not install Orca.
