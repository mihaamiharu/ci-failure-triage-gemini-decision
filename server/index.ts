import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { GoogleGenAI } from "@google/genai";
import type {
  DecisionEvaluation,
  FailureArtifact,
  RootCause,
  TriageSummary,
} from "../shared/types.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const DATA_PATH = join(ROOT, "data", "failures.json");
const REPLAY_PATH = join(ROOT, "data", "replay-cache.json");
const SCREENSHOTS_DIR = join(ROOT, "public", "screenshots");

const MODEL = "gemini-decision-2";
const PRICE_PER_MILLION_INPUT_TOKENS = 0.1; // $0.10 / 1M input tokens, 0 output tokens

const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
const ai = apiKey ? new GoogleGenAI({ apiKey, apiVersion: "v1beta" }) : null;

// Load artifacts & pre-cache base64 PNGs in memory so disk I/O never skews latency
const artifacts: FailureArtifact[] = JSON.parse(readFileSync(DATA_PATH, "utf-8"));
const screenshotBase64Map = new Map<string, string>();
for (const item of artifacts) {
  const fullPath = join(SCREENSHOTS_DIR, item.screenshotFile);
  screenshotBase64Map.set(item.id, readFileSync(fullPath).toString("base64"));
}

const TRIAGE_QUESTIONS = {
  root_cause: {
    type: "choice" as const,
    instructions:
      "Inspect BOTH the Playwright failure log and the failure screenshot. What is the primary root cause of this CI test failure?",
    criteria: {
      product_bug:
        "A real application bug or regression: HTTP 500 server error, uncaught React/JS exception, ErrorBoundary crash, broken $NaN calculation, or payment/checkout bug.",
      infra_flake:
        "Transient infrastructure or staging flake: 502/504 gateway timeout, 429 rate limit, connection reset, or infinite loading spinner waiting on a slow/unresponsive staging API.",
      selector_drift:
        "The web page in the screenshot rendered cleanly and looks healthy, but the test timed out looking for a renamed or refactored CSS selector, data-testid, or button label.",
      test_data:
        "Test environment fixture or auth data issue: expired staging session redirecting to login, missing seeded database record (404/empty state), or expired test coupon code.",
    },
  },
  safe_to_retry: {
    type: "noul" as const,
    instructions:
      "Can CI safely auto-retry this failed test without hiding a real product bug? Answer yes only for transient infra/network flakes.",
  },
  visible_crash: {
    type: "noul" as const,
    instructions:
      "Does the failure screenshot visibly display an application crash, 500 error page, ErrorBoundary overlay, or broken $NaN UI state?",
  },
  severity: {
    type: "score" as const,
    instructions:
      "Rate the release-blocking severity of this CI failure for end users.",
    criteria: [
      "No user impact: transient CI/staging infrastructure flake only.",
      "Low: test maintenance needed (selector drift or stale test fixture).",
      "Medium: non-blocking functional defect or degraded workflow.",
      "Critical: release-blocking application crash, 500 error, or checkout/billing failure.",
    ],
  },
};

function buildArtifactPrompt(item: FailureArtifact): string {
  return [
    `CI Failure ID: ${item.id}`,
    `Suite: ${item.suite} | Browser: ${item.browser} | Duration: ${item.durationMs}ms | Retries: ${item.retries}`,
    `Spec: ${item.specFile} — "${item.testName}"`,
    `Error Summary: ${item.errorSummary}`,
    `Stack Trace:\n${item.stackTrace}`,
    `Network & Console Log:\n${item.networkLog}`,
  ].join("\n");
}

function extractInputTokens(result: unknown): number {
  const r = result as {
    usage?: {
      total_input_tokens?: number;
      input_tokens?: number;
      total_tokens?: number;
    };
  };
  return (
    r.usage?.total_input_tokens ??
    r.usage?.input_tokens ??
    r.usage?.total_tokens ??
    520
  );
}

async function evaluateOne(item: FailureArtifact): Promise<DecisionEvaluation> {
  if (!ai) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const started = performance.now();
  const imgB64 = screenshotBase64Map.get(item.id)!;

  const result = await ai.decisions.create({
    model: MODEL,
    input: [
      { type: "text", text: buildArtifactPrompt(item) + "\n" },
      {
        type: "image",
        data: imgB64,
        mime_type: "image/png",
        resolution: "low",
      },
    ],
    questions: TRIAGE_QUESTIONS,
  });

  const latencyMs = Math.round(performance.now() - started);
  const inputTokens = extractInputTokens(result);
  const estimatedCostUsd = (inputTokens / 1_000_000) * PRICE_PER_MILLION_INPUT_TOKENS;

  const answers = result.answers as Record<string, any>;
  const rc = answers.root_cause;
  const retry = answers.safe_to_retry;
  const crash = answers.visible_crash;
  const sev = answers.severity;

  const choice = rc.choice as RootCause;

  return {
    id: item.id,
    index: item.index,
    latencyMs,
    inputTokens,
    estimatedCostUsd,
    rootCause: {
      choice,
      confidence: Number(rc.confidence ?? 0),
      probabilities: rc.probabilities as Record<RootCause, number>,
    },
    safeToRetry: {
      noul: Number(retry.noul ?? 0),
      confidence: Number(retry.confidence ?? 0),
    },
    visibleCrash: {
      noul: Number(crash.noul ?? 0),
      confidence: Number(crash.confidence ?? 0),
    },
    severity: {
      score: Number(sev.score ?? 0),
      confidence: Number(sev.confidence ?? 0),
      probabilities: sev.probabilities ?? {},
      legend: sev.legend ?? {},
    },
    matchesGroundTruth: choice === item.groundTruth,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

const app = express();
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    hasApiKey: Boolean(ai),
    hasReplayCache: existsSync(REPLAY_PATH),
    model: MODEL,
    totalArtifacts: artifacts.length,
  });
});

app.get("/api/failures", (req, res) => {
  const limit = Math.min(
    Math.max(Number(req.query.limit) || 100, 1),
    artifacts.length
  );
  res.json({
    total: limit,
    failures: artifacts.slice(0, limit),
  });
});

app.get("/api/triage/stream", async (req, res) => {
  const limit = Math.min(
    Math.max(Number(req.query.limit) || 100, 1),
    artifacts.length
  );
  const requestedMode = req.query.mode === "replay" ? "replay" : "live";
  const mode: "live" | "replay" =
    requestedMode === "replay" || !ai ? "replay" : "live";
  const concurrency = Math.min(Math.max(Number(req.query.concurrency) || 50, 1), 100);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let aborted = false;
  req.on("close", () => {
    aborted = true;
  });

  const batch = artifacts.slice(0, limit);
  const startedAt = performance.now();
  const evaluations: DecisionEvaluation[] = [];
  const counts: Record<RootCause, number> = {
    product_bug: 0,
    infra_flake: 0,
    selector_drift: 0,
    test_data: 0,
  };

  sendEvent("start", { total: batch.length, mode, model: MODEL });

  if (mode === "replay") {
    if (!existsSync(REPLAY_PATH)) {
      sendEvent("error", {
        message:
          "No GEMINI_API_KEY found and no replay cache exists yet. Set GEMINI_API_KEY to run live Gemini Decision 2 triage.",
      });
      res.end();
      return;
    }
    const cached: DecisionEvaluation[] = JSON.parse(
      readFileSync(REPLAY_PATH, "utf-8")
    ).slice(0, limit);

    // Stream cached real Decision 2 evaluations at realistic ~1s pace
    for (const ev of cached) {
      if (aborted) break;
      evaluations.push(ev);
      counts[ev.rootCause.choice]++;
      sendEvent("result", ev);
      await new Promise((r) => setTimeout(r, 12));
    }
  } else {
    // Live concurrent fan-out to Gemini Decision 2
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, batch.length) },
      async () => {
        while (!aborted) {
          const idx = cursor++;
          if (idx >= batch.length) break;
          const item = batch[idx];
          try {
            const ev = await evaluateOne(item);
            if (aborted) break;
            evaluations.push(ev);
            counts[ev.rootCause.choice]++;
            sendEvent("result", ev);
          } catch (err) {
            if (aborted) break;
            const message = err instanceof Error ? err.message : String(err);
            sendEvent("item_error", { id: item.id, index: item.index, message });
          }
        }
      }
    );
    await Promise.all(workers);

    // Save 100-item live run as replay snapshot for zero-key portfolio demos
    if (!aborted && evaluations.length === artifacts.length) {
      const sorted = [...evaluations].sort((a, b) => a.index - b.index);
      writeFileSync(REPLAY_PATH, JSON.stringify(sorted, null, 2), "utf-8");
    }
  }

  if (!aborted) {
    const wallClockMs = Math.round(performance.now() - startedAt);
    const totalInputTokens = evaluations.reduce((s, e) => s + e.inputTokens, 0);
    const totalCostUsd = evaluations.reduce((s, e) => s + e.estimatedCostUsd, 0);
    const correct = evaluations.filter((e) => e.matchesGroundTruth).length;

    const summary: TriageSummary = {
      total: batch.length,
      completed: evaluations.length,
      wallClockMs,
      p50LatencyMs: median(evaluations.map((e) => e.latencyMs)),
      totalInputTokens,
      totalCostUsd,
      accuracy: evaluations.length > 0 ? correct / evaluations.length : 0,
      mode,
      model: MODEL,
      counts,
    };

    sendEvent("done", summary);
    res.end();
  }
});

// Serve static assets in production
if (process.env.NODE_ENV === "production") {
  app.use(express.static(join(ROOT, "dist")));
  app.use("/screenshots", express.static(SCREENSHOTS_DIR));
} else {
  app.use("/screenshots", express.static(SCREENSHOTS_DIR));
}

const PORT = Number(process.env.PORT) || 3001;
app.listen(PORT, () => {
  console.log(
    `[TriageGrid API] http://localhost:${PORT} | model=${MODEL} | key=${ai ? "configured" : "missing"}`
  );
});
