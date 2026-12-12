---
id: FR-002
title: "Live agent runner CLI"
type: FR
relationships:
  - target: ix://agent-ix/cli-agent-evals/US-001
    type: implements
---

# [FR-002] Live agent runner CLI

## Description

The `cli-evals` command SHALL run suite scenarios through configured real agent
drivers using `agent-pty`, sentinel detection, and report aggregation.

## Dependencies

- Depends on FR-001 for suite configuration loading.
- Depends on `@agent-ix/agent-pty` for terminal session orchestration.

## Acceptance Criteria

| ID           | Criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Verification |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| FR-002-AC-1  | `cli-evals run` requires an explicit selector and agent.                                                                                                                                                                                                                                                                                                                                                                                                             | Unit         |
| FR-002-AC-2  | `cli-evals doctor` probes real local agent binaries.                                                                                                                                                                                                                                                                                                                                                                                                                 | Integration  |
| FR-002-AC-3  | `cli-evals rebuild` prints summaries from existing reports.                                                                                                                                                                                                                                                                                                                                                                                                          | Integration  |
| FR-002-AC-4  | A driver launches its agent host with every startup notice, update check, and first-run prompt that could consume the kickoff line suppressed or answered.                                                                                                                                                                                                                                                                                                           | Unit         |
| FR-002-AC-5  | A host that does not reach a ready prompt within the startup budget is reported as a start failure with its last screen, never as a scenario timeout.                                                                                                                                                                                                                                                                                                                | Unit         |
| FR-002-AC-6  | Startup prompt decisions are made on the live screen; a prompt already dismissed but still in scrollback neither blocks readiness nor is answered again.                                                                                                                                                                                                                                                                                                             | Unit         |
| FR-002-AC-7  | A host is ready only when it can accept a submitted line; a composer drawn while the host is still initialising is not readiness.                                                                                                                                                                                                                                                                                                                                    | Unit         |
| FR-002-AC-8  | The kickoff line is submitted outside any host paste-burst window, so the submit is never absorbed as a newline and the line is never left unsent in the composer.                                                                                                                                                                                                                                                                                                   | Unit         |
| FR-002-AC-9  | A host whose transcript is written during the session has it located after the session ends, by the transcript's own record of the scenario working directory rather than by modification time, and its usage and operation counts are reported instead of `unavailable`.                                                                                                                                                                                            | Unit         |
| FR-002-AC-10 | A live run reports `exitReason: complete` only when the agent's prescribed final shell command `echo '<<<EVAL-COMPLETE>>>'` succeeds and its own result contains the marker. In fixtures where marker text appears in task instructions, assistant prose, a tool input, another command's result, or host/session `complete` status while an agent request remains pending, `exitReason` is not `complete`; a successful prescribed final command yields `complete`. | Test         |
