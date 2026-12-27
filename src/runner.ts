import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { SESSION_ROWS, resolveDriver, pathWithShim } from "./drivers.js";

/** Settle window between typing the kickoff line and submitting it. */
export const KICKOFF_SUBMIT_DELAY_MS = 750;
import {
  findSentinelInText,
  findSentinelInTranscript,
  unavailableMetrics,
} from "./metrics.js";
import { buildReport, buildScenarioResult, writeReport } from "./report.js";
import {
  assertProvider,
  describeProvider,
  prepareProvider,
} from "./provider.js";
import { defaultKickoffLine, defaultTaskBrief } from "./sentinels.js";
import { selectScenarios } from "./suite.js";
import { defaultReportsDir, defaultWorkspace } from "./workspace.js";
import { captureTranscript } from "./transcript.js";
import type {
  AgentDriver,
  AgentRunResult,
  AssertionResult,
  EvalContext,
  EvalReport,
  EvalRunOptions,
  EvalScenario,
  EvalSuite,
  ScenarioMetrics,
} from "./types.js";

export async function runSuite<TContext extends EvalContext>(
  suite: EvalSuite<TContext>,
  opts: EvalRunOptions,
): Promise<{ report: EvalReport; reportPath: string }> {
  if (suite.provider && suite.scenarios) {
    throw new Error(
      "suite must select either scenarios or an external provider",
    );
  }
  const catalogue = suite.provider
    ? describeProvider(suite.provider)
    : (suite.scenarios ?? []);
  const scenarios = selectScenarios(catalogue, opts.selector);
  if (scenarios.length === 0) throw new Error("no scenarios selected");
  const results = [];

  for (const scenario of scenarios) {
    const runs = [];
    for (let i = 0; i < opts.repeats; i++) {
      const ctx = (suite.workspace?.(scenario, suite) ??
        defaultWorkspace(scenario, suite)) as TContext;
      try {
        let prepared:
          | { prompt: string; environment: Record<string, string> }
          | undefined;
        let providerFailure: AssertionResult | undefined;
        if (suite.provider) {
          try {
            prepared = prepareProvider(suite.provider, ctx, scenario);
          } catch (error) {
            providerFailure = providerError("prepare", error);
          }
        }
        if (!suite.provider) await scenario.setup?.(ctx);
        const run = providerFailure
          ? unavailableProviderRun()
          : prepared
            ? await runAgentScenario(suite, scenario, ctx, opts, prepared)
            : scenario.mode === "deterministic"
              ? runDeterministic(scenario, ctx)
              : await runAgentScenario(suite, scenario, ctx, opts);
        const transcript = captureTranscript(
          ctx.workDir,
          ctx.transcriptPath,
          opts.keep,
        );
        const metrics = normalizeMetrics(
          transcript.metricsPath && run.exitReason !== "error"
            ? getDriver(suite, opts).parseMetrics?.(transcript.metricsPath)
            : undefined,
        );
        const assertion =
          providerFailure ?? (await assertRun(suite, ctx, scenario, run));
        runs.push({
          ok: run.ok && assertion.ok,
          wallMs: run.wallMs,
          exitReason: run.exitReason,
          metrics,
          assertion,
          workDir: ctx.workDir,
          sessionId: ctx.sessionId,
          transcriptDigest: transcript.digest,
          transcriptRetention: transcript.retention,
          transcriptPath: transcript.path,
        });
      } finally {
        if (!opts.keep) ctx.cleanup();
      }
    }
    results.push(buildScenarioResult(scenario, runs));
  }

  const report = buildReport(suite.name, results, opts);
  const reportPath = writeReport(
    report,
    defaultReportsDir(suite),
    opts.reportPath,
  );
  return { report, reportPath };
}

function unavailableProviderRun(): AgentRunResult {
  return { ok: false, exitReason: "error", wallMs: 0 };
}

/** Resolve run completion from correlated session evidence; screen text alone is not completion. */
export function resolveAgentSentinel(
  transcriptSentinel: "complete" | "failed" | null,
  screenSentinel: "complete" | "failed" | null,
): "complete" | "failed" | null {
  return transcriptSentinel ?? (screenSentinel === "failed" ? "failed" : null);
}

function providerError(operation: string, error: unknown): AssertionResult {
  return {
    ok: false,
    failures: [
      `provider ${operation} failed: ${error instanceof Error ? error.message : String(error)}`,
    ],
  };
}

function normalizeMetrics(
  metrics: ScenarioMetrics | undefined,
): ScenarioMetrics {
  const fallback = unavailableMetrics();
  if (!metrics) return fallback;
  return {
    ...fallback,
    ...metrics,
    metricStatus: metrics.metricStatus ?? "available",
    tokenUsage: { ...fallback.tokenUsage, ...(metrics.tokenUsage ?? {}) },
    toolBreakdown: metrics.toolBreakdown ?? {},
    classified: metrics.classified ?? {},
  };
}

function getDriver<TContext extends EvalContext>(
  suite: EvalSuite<TContext>,
  opts: EvalRunOptions,
): AgentDriver<TContext> {
  if (!opts.agent)
    throw new Error("--agent is required for live agent scenarios");
  return resolveDriver<TContext>(opts.agent, suite.agents?.[opts.agent]);
}

async function runAgentScenario<TContext extends EvalContext>(
  suite: EvalSuite<TContext>,
  scenario: EvalScenario<TContext>,
  ctx: TContext,
  opts: EvalRunOptions,
  prepared?: { prompt: string; environment: Record<string, string> },
): Promise<AgentRunResult> {
  const driver = getDriver(suite, opts);
  const task =
    prepared?.prompt ??
    (typeof scenario.prompt === "function"
      ? scenario.prompt(ctx)
      : (scenario.prompt ?? ""));
  const brief = suite.buildTaskBrief?.(scenario, ctx) ?? defaultTaskBrief(task);
  writeFileSync(join(ctx.cwd, "EVAL_TASK.md"), brief);
  const kickoff = suite.kickoffLine?.(scenario, ctx) ?? defaultKickoffLine();
  const shimPath = suite.shimPath?.(ctx);
  const overrides = {
    PATH: pathWithShim(shimPath),
    ...(suite.extraEnv?.(ctx) ?? {}),
    ...(scenario.env?.(ctx) ?? {}),
    ...(prepared?.environment ?? {}),
  };
  const env = {
    ...process.env,
    ...overrides,
  };
  ctx.transcriptPath = driver.transcriptPath?.(ctx, opts);

  const mod = await import("@agent-ix/agent-pty");
  const command = driver.defaultCommand;
  const envArgs = Object.entries(overrides)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([key, value]) => `${key}=${value}`);
  const t0 = Date.now();
  const session = await mod.startSession({
    bin: "env",
    args: [...envArgs, command, ...driver.buildArgs(ctx, opts)],
    cwd: ctx.cwd,
    env,
    cols: 200,
    rows: SESSION_ROWS,
    sessionName: `clievals-${suite.name}-${scenario.id.toLowerCase()}-${ctx.sessionId.slice(0, 8)}`,
  });

  let exitReason: AgentRunResult["exitReason"] = "timeout";
  let screenTail = "";
  let failure: unknown;
  try {
    await driver.startup?.(session, { timeoutMs: 45_000, pollMs: 700 });
    await session.type(kickoff);
    // A submit sent in the same instant as the typed line can be absorbed by a
    // host's paste-burst detection and inserted as a newline instead.
    await delay(KICKOFF_SUBMIT_DELAY_MS);
    await session.enter();
    const deadline = Date.now() + 8 * 60_000;
    while (Date.now() < deadline) {
      ctx.transcriptPath ??= driver.finalTranscriptPath?.(ctx, opts, t0);
      const transcriptSentinel = ctx.transcriptPath
        ? findSentinelInTranscript(ctx.transcriptPath)
        : null;
      const screen = await session.capture().catch(() => null);
      if (screen === null) {
        exitReason = "exit";
        break;
      }
      const screenSentinel = findSentinelInText(screen);
      // A screen can contain task text or a prior command's output. Only the
      // transcript can associate completion output with the prescribed Bash
      // command; retain screen-based failure detection for host visibility.
      const sentinel = resolveAgentSentinel(transcriptSentinel, screenSentinel);
      if (sentinel === "complete") {
        exitReason = "complete";
        break;
      }
      if (sentinel === "failed") {
        exitReason = "failed";
        break;
      }
      await delay(2000);
    }
  } catch (error) {
    exitReason = "error";
    failure = error;
  } finally {
    screenTail = await session.capture().catch(() => "");
    await session.kill().catch(() => {});
  }
  if (failure !== undefined) {
    // A run that never became ready is not a scenario timeout. Name it, and
    // show the screen the host was sitting on, or the cause stays invisible.
    const detail = failure instanceof Error ? failure.message : String(failure);
    process.stderr.write(
      `${scenario.id}: ${driver.id} host run did not start: ${detail}\n` +
        `${scenario.id}: last screen:\n${screenTail}\n`,
    );
  }
  // Resolve again: a run can end before its first poll finds the transcript.
  ctx.transcriptPath =
    driver.finalTranscriptPath?.(ctx, opts, t0) ?? ctx.transcriptPath;
  return {
    ok: exitReason === "complete",
    exitReason,
    wallMs: Date.now() - t0,
    screenTail: screenTail.split("\n").slice(-60).join("\n"),
  };
}

function runDeterministic<TContext extends EvalContext>(
  scenario: EvalScenario<TContext>,
  ctx: TContext,
): AgentRunResult {
  const command =
    typeof scenario.deterministic === "function"
      ? scenario.deterministic(ctx)
      : scenario.deterministic;
  if (!command)
    throw new Error(`deterministic scenario ${scenario.id} has no command`);
  const t0 = Date.now();
  const res = spawnSync(command.command, command.args ?? [], {
    cwd: command.cwd ?? ctx.cwd,
    env: { ...process.env, ...(command.env ?? {}) },
    encoding: "utf8",
    timeout: command.timeoutMs,
  });
  return {
    ok: (res.status ?? 1) === 0,
    exitReason: (res.status ?? 1) === 0 ? "complete" : "failed",
    wallMs: Date.now() - t0,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    exitCode: res.status,
  };
}

async function assertRun<TContext extends EvalContext>(
  suite: EvalSuite<TContext>,
  ctx: TContext,
  scenario: EvalScenario<TContext>,
  run: AgentRunResult,
): Promise<AssertionResult> {
  if (suite.provider) {
    try {
      return assertProvider(suite.provider, ctx, scenario, run);
    } catch (error) {
      return providerError("assert", error);
    }
  }
  if (suite.assert) return await suite.assert(ctx, scenario, run);
  return {
    ok: run.ok,
    checks: { exitReason: run.exitReason },
    failures: run.ok ? [] : [`run ended ${run.exitReason}`],
  };
}
