import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineSuite, runSuite } from "../src/index.js";
import { trace } from "./trace.js";

const startSession = vi.hoisted(() => vi.fn());
vi.mock("@agent-ix/agent-pty", () => ({ startSession }));

afterEach(() => {
  vi.unstubAllEnvs();
});

const command = (script: string, output: string) => ({
  timestamp: new Date().toISOString(),
  type: "event_msg",
  payload: {
    type: "item_completed",
    item: {
      type: "CommandExecution",
      command: ["/bin/bash", "-lc", script],
      status: "completed",
      exit_code: 0,
      aggregated_output: output,
    },
  },
});

test("TC-027: a Codex run completes from the rollout written during its session", async () => {
  trace("FR-002-AC-9", "FR-002-AC-10");
  const home = mkdtempSync(join(tmpdir(), "cli-evals-codex-home-"));
  vi.stubEnv("HOME", home);
  let killed = false;
  startSession.mockImplementation(async ({ cwd }: { cwd: string }) => ({
    // The screen alone never completes a run.
    capture: async () => "› Ask Codex to do anything\n<<<EVAL-COMPLETE>>>",
    sendKey: async () => {},
    type: async () => {},
    enter: async () => {
      const day = join(home, ".codex", "sessions", "2026", "12", "27");
      mkdirSync(day, { recursive: true });
      const timestamp = new Date().toISOString();
      writeFileSync(
        join(day, "rollout.jsonl"),
        [
          {
            timestamp,
            type: "session_meta",
            payload: { cwd, source: "cli", timestamp },
          },
          command("cat EVAL_TASK.md", "echo '<<<EVAL-COMPLETE>>>'"),
          command("echo '<<<EVAL-COMPLETE>>>'", "<<<EVAL-COMPLETE>>>\n"),
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(""),
      );
    },
    kill: async () => {
      killed = true;
    },
  }));

  const { report } = await runSuite(
    defineSuite({
      name: "codex-live",
      rootDir: mkdtempSync(join(tmpdir(), "cli-evals-codex-suite-")),
      scenarios: [{ id: "EV-001", prompt: "print the marker" }],
    }),
    { selector: { all: true }, agent: "codex", repeats: 1, keep: false },
  );

  const run = report.results[0]?.runs[0];
  expect(run?.exitReason).toBe("complete");
  expect(run?.ok).toBe(true);
  expect(run?.toolCalls).toBe(2);
  expect(killed).toBe(true);
}, 15_000);

test("TC-027: a rollout that appears only as the session ends is still reported", async () => {
  trace("FR-002-AC-9");
  const home = mkdtempSync(join(tmpdir(), "cli-evals-codex-home-"));
  vi.stubEnv("HOME", home);
  let submitted = false;
  startSession.mockImplementation(async ({ cwd }: { cwd: string }) => ({
    // The host exits after the kickoff, so the first poll is the last one.
    capture: async () => {
      if (submitted) throw new Error("session ended");
      return "› Ask Codex to do anything";
    },
    sendKey: async () => {},
    type: async () => {},
    enter: async () => {
      submitted = true;
    },
    kill: async () => {
      const day = join(home, ".codex", "sessions", "2026", "12", "27");
      mkdirSync(day, { recursive: true });
      const timestamp = new Date().toISOString();
      writeFileSync(
        join(day, "rollout.jsonl"),
        [
          {
            timestamp,
            type: "session_meta",
            payload: { cwd, source: "cli", timestamp },
          },
          command("cat EVAL_TASK.md", "echo '<<<EVAL-COMPLETE>>>'"),
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(""),
      );
    },
  }));

  const { report } = await runSuite(
    defineSuite({
      name: "codex-exit",
      rootDir: mkdtempSync(join(tmpdir(), "cli-evals-codex-suite-")),
      scenarios: [{ id: "EV-001", prompt: "print the marker" }],
    }),
    { selector: { all: true }, agent: "codex", repeats: 1, keep: false },
  );

  const run = report.results[0]?.runs[0];
  expect(run?.exitReason).toBe("exit");
  expect(run?.metricStatus).toBe("available");
  expect(run?.toolCalls).toBe(1);
  expect(run?.transcriptDigest).not.toBeNull();
}, 15_000);
