# Agent Drivers

Built-in drivers:

- `claude`
- `codex`
- `opencode`
- `copilot`

All live drivers use `agent-pty` and a real terminal session. Claude and
Codex include a native JSONL transcript parser for token and tool metrics.

A run is complete only when the transcript shows that the prescribed
`echo '<<<EVAL-COMPLETE>>>'` command succeeded. The runner knows the Claude
transcript path in advance. It finds the Codex rollout under `~/.codex/sessions`
while the session runs. `opencode` and `copilot` have no built-in transcript, so
a suite that uses them must supply `transcriptPath` or `finalTranscriptPath` for a
transcript in one of these two formats.

Run readiness checks with:

```bash
cli-evals doctor
```
