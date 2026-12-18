import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Clock,
  DollarSign,
  Film,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
} from "lucide-react";
import type {
  DecisionEvaluation,
  FailureArtifact,
  RootCause,
  TriageSummary,
} from "../shared/types.ts";
import { InspectorDialog } from "./components/InspectorDialog.tsx";

type FilterMode = "all" | RootCause | "needs_review";

interface HealthInfo {
  ok: boolean;
  hasApiKey: boolean;
  hasReplayCache: boolean;
  model: string;
  totalArtifacts: number;
}

const BADGE_LABEL: Record<RootCause, string> = {
  product_bug: "BUG",
  infra_flake: "FLAKE",
  selector_drift: "DRIFT",
  test_data: "DATA",
};

export function App() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [batchSize, setBatchSize] = useState<25 | 50 | 100>(100);
  const [artifacts, setArtifacts] = useState<FailureArtifact[]>([]);
  const [evaluations, setEvaluations] = useState<
    Record<string, DecisionEvaluation>
  >({});
  const [isRunning, setIsRunning] = useState(false);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const [summary, setSummary] = useState<TriageSummary | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [threshold, setThreshold] = useState(0.95);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isDemoPlaying, setIsDemoPlaying] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const timerRef = useRef<number | null>(null);
  const demoCancelRef = useRef(false);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d: HealthInfo) => setHealth(d))
      .catch(() => setErrorMsg("Unable to connect to TriageGrid API server."));
  }, []);

  useEffect(() => {
    fetch(`/api/failures?limit=${batchSize}`)
      .then((r) => r.json())
      .then((d: { failures: FailureArtifact[] }) => {
        setArtifacts(d.failures);
        setEvaluations({});
        setSummary(null);
        setLiveElapsedMs(0);
        setFilter("all");
      })
      .catch(() => setErrorMsg("Failed to load CI failure dataset."));
  }, [batchSize]);

  const stopStream = useCallback(() => {
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      demoCancelRef.current = true;
      stopStream();
    };
  }, [stopStream]);

  const handleCloseInspector = useCallback(() => {
    setSelectedId(null);
  }, []);

  const runTriage = (
    mode: "live" | "replay" = "live",
    onComplete?: (items: Record<string, DecisionEvaluation>) => void
  ) => {
    stopStream();
    setEvaluations({});
    setSummary(null);
    setErrorMsg(null);
    setIsRunning(true);
    setFilter("all");

    const startedAt = performance.now();
    setLiveElapsedMs(0);
    timerRef.current = window.setInterval(() => {
      setLiveElapsedMs(Math.round(performance.now() - startedAt));
    }, 35);

    const collected: Record<string, DecisionEvaluation> = {};
    const es = new EventSource(
      `/api/triage/stream?limit=${batchSize}&mode=${mode}&concurrency=50`
    );
    eventSourceRef.current = es;

    es.addEventListener("result", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as DecisionEvaluation;
      collected[data.id] = data;
      setEvaluations((prev) => ({ ...prev, [data.id]: data }));
    });

    es.addEventListener("item_error", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        id: string;
        message: string;
      };
      setErrorMsg(`Item ${data.id} failed: ${data.message}`);
    });

    es.addEventListener("done", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as TriageSummary;
      setSummary(data);
      setLiveElapsedMs(data.wallClockMs);
      setIsRunning(false);
      stopStream();
      onComplete?.(collected);
    });

    es.addEventListener("error", (ev) => {
      const msgEvent = ev as MessageEvent;
      if (msgEvent.data) {
        try {
          const parsed = JSON.parse(msgEvent.data) as { message?: string };
          setErrorMsg(parsed.message ?? "Stream error");
        } catch {
          setErrorMsg("Triage stream interrupted.");
        }
      }
      setIsRunning(false);
      stopStream();
    });
  };

  const stopDemo = () => {
    demoCancelRef.current = true;
    setIsDemoPlaying(false);
    stopStream();
    setIsRunning(false);
  };

  const playAutoDemo = async () => {
    if (isDemoPlaying) {
      stopDemo();
      return;
    }
    demoCancelRef.current = false;
    setIsDemoPlaying(true);
    setSelectedId(null);
    setFilter("all");
    setThreshold(0.95);

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, ms);
      });

    await sleep(600);
    if (demoCancelRef.current) return;

    const results = await new Promise<Record<string, DecisionEvaluation>>(
      (resolve) => {
        runTriage(health?.hasReplayCache ? "replay" : "live", resolve);
      }
    );
    if (demoCancelRef.current) return;

    await sleep(1100);
    if (demoCancelRef.current) return;

    // Step 1: Highlight flagged Product Bugs and inspect one
    setFilter("product_bug");
    await sleep(900);
    if (demoCancelRef.current) return;

    const bugTile = Object.values(results).find(
      (e) => e.rootCause.choice === "product_bug" && e.rootCause.confidence >= 0.95
    );
    if (bugTile) {
      setSelectedId(bugTile.id);
      await sleep(3600);
      if (demoCancelRef.current) return;
      setSelectedId(null);
      await sleep(500);
      if (demoCancelRef.current) return;
    }

    // Step 2: Highlight Needs Review (< 95% confidence) and inspect the most uncertain edge case
    setFilter("needs_review");
    await sleep(900);
    if (demoCancelRef.current) return;

    const uncertainTile = [...Object.values(results)]
      .filter((e) => e.rootCause.confidence < 0.95)
      .sort((a, b) => a.rootCause.confidence - b.rootCause.confidence)[0];

    if (uncertainTile) {
      setSelectedId(uncertainTile.id);
      await sleep(3600);
      if (demoCancelRef.current) return;
      setSelectedId(null);
      await sleep(500);
      if (demoCancelRef.current) return;
    }

    // Step 3: Return to full triaged 10x10 board
    setFilter("all");
    setIsDemoPlaying(false);
  };

  const evalList = useMemo(() => Object.values(evaluations), [evaluations]);

  const liveCounts = useMemo(() => {
    const counts = {
      product_bug: 0,
      infra_flake: 0,
      selector_drift: 0,
      test_data: 0,
      needs_review: 0,
      correct: 0,
      totalCostUsd: 0,
      totalTokens: 0,
    };
    for (const e of evalList) {
      counts[e.rootCause.choice]++;
      if (e.rootCause.confidence < threshold) counts.needs_review++;
      if (e.matchesGroundTruth) counts.correct++;
      counts.totalCostUsd += e.estimatedCostUsd;
      counts.totalTokens += e.inputTokens;
    }
    return counts;
  }, [evalList, threshold]);

  const progressPct =
    artifacts.length > 0 ? (evalList.length / artifacts.length) * 100 : 0;

  const selectedArtifact = useMemo(
    () => artifacts.find((a) => a.id === selectedId) ?? null,
    [artifacts, selectedId]
  );

  const displayAccuracy =
    evalList.length > 0
      ? `${((liveCounts.correct / evalList.length) * 100).toFixed(1)}%`
      : "—";

  const displayCost =
    evalList.length > 0
      ? `$${liveCounts.totalCostUsd.toFixed(4)}`
      : "—";

  const displaySeconds =
    liveElapsedMs > 0 ? `${(liveElapsedMs / 1000).toFixed(2)}s` : "—";

  return (
    <div className="app-shell">
      <header className="header">
        <div>
          <div className="brand-row">
            <div className="brand-icon">
              <Activity size={18} />
            </div>
            <h1 className="brand-title">CI Failure &amp; Flake Triage</h1>
            <span className="model-pill mono">
              <Sparkles size={12} />
              gemini-decision-2 · v1beta
            </span>
          </div>
          <p className="subtitle">
            Multimodal CI Failure &amp; Flake Triage — evaluates{" "}
            <strong>{batchSize} Playwright logs + failure screenshots</strong> in
            parallel using calibrated <code>choice</code>, <code>noul</code>, and{" "}
            <code>score</code> decisions with 0 output tokens.
          </p>
        </div>

        <div className="header-actions">
          <div className="segment-group" role="group" aria-label="Batch size">
            {([25, 50, 100] as const).map((size) => (
              <button
                key={size}
                type="button"
                className={`segment-btn mono ${batchSize === size ? "active" : ""}`}
                onClick={() => !isRunning && setBatchSize(size)}
                disabled={isRunning}
              >
                {size} CI runs
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn-primary"
            onClick={() => runTriage(health?.hasApiKey ? "live" : "replay")}
            disabled={isRunning}
          >
            {isRunning ? (
              <>
                <Loader2 size={16} className="spin" />
                Triaging {evalList.length}/{batchSize}...
              </>
            ) : (
              <>
                <Play size={15} fill="currentColor" />
                {evalList.length > 0
                  ? "Re-run Live Triage"
                  : health?.hasApiKey
                    ? `Run ${batchSize} Failures Live`
                    : `Run ${batchSize} Failures (Replay)`}
              </>
            )}
          </button>

          <button
            type="button"
            className="btn-secondary"
            onClick={() => void playAutoDemo()}
            disabled={isRunning && !isDemoPlaying}
            title="Hands-free 15s demo walkthrough ideal for screen recording (Cmd+Shift+5)"
          >
            {isDemoPlaying ? (
              <>
                <Square size={13} fill="currentColor" />
                Stop Demo
              </>
            ) : (
              <>
                <Film size={14} />
                Auto-Demo
              </>
            )}
          </button>

          {health?.hasReplayCache && health?.hasApiKey && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => runTriage("replay")}
              disabled={isRunning}
              title="Replay cached real Gemini Decision 2 run without spending API quota"
            >
              <RefreshCw size={14} />
              Replay
            </button>
          )}
        </div>
      </header>

      {/* Telemetry Strip */}
      <section className="kpi-grid" aria-label="Triage benchmark metrics">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Wall-Clock Time</span>
            <Clock size={14} />
          </div>
          <div className="kpi-value mono">{displaySeconds}</div>
          <div className="kpi-sub mono">
            {summary
              ? `p50 ${summary.p50LatencyMs}ms · ${Math.round(
                  summary.completed / Math.max(summary.wallClockMs / 1000, 0.01)
                )} items/s`
              : `${evalList.length} / ${batchSize} evaluated`}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Total API Cost</span>
            <DollarSign size={14} />
          </div>
          <div className="kpi-value mono">{displayCost}</div>
          <div className="kpi-sub mono">
            {liveCounts.totalTokens > 0
              ? `${liveCounts.totalTokens.toLocaleString()} in · 0 out tokens`
              : "$0.10 / 1M input tokens"}
          </div>
        </div>

        <div className="kpi-card bug">
          <div className="kpi-label">
            <span>Product Bugs Flagged</span>
            <ShieldAlert size={14} color="#ef4444" />
          </div>
          <div className="kpi-value mono">{liveCounts.product_bug}</div>
          <div className="kpi-sub">Block merge · do not auto-retry</div>
        </div>

        <div className="kpi-card flake">
          <div className="kpi-label">
            <span>Safe Auto-Retry Flakes</span>
            <RefreshCw size={14} color="#38bdf8" />
          </div>
          <div className="kpi-value mono">{liveCounts.infra_flake}</div>
          <div className="kpi-sub">Transient staging / network noise</div>
        </div>

        <div className="kpi-card ok">
          <div className="kpi-label">
            <span>Accuracy vs Ground Truth</span>
            <CheckCircle2 size={14} color="#22c55e" />
          </div>
          <div className="kpi-value mono">{displayAccuracy}</div>
          <div className="kpi-sub">
            {evalList.length > 0
              ? `${liveCounts.correct}/${evalList.length} exact matches`
              : "4 questions per artifact"}
          </div>
        </div>
      </section>

      <div className="progress-track" aria-hidden="true">
        <div className="progress-fill" style={{ width: `${progressPct}%` }} />
      </div>

      {errorMsg && <div className="error-banner">{errorMsg}</div>}

      {/* Filters & Confidence Threshold */}
      <div className="toolbar">
        <div className="filter-pills" role="group" aria-label="Filter grid by root cause">
          <button
            type="button"
            className={`pill ${filter === "all" ? "active" : ""}`}
            onClick={() => setFilter("all")}
          >
            All <span className="mono">{artifacts.length}</span>
          </button>
          <button
            type="button"
            className={`pill ${filter === "product_bug" ? "active" : ""}`}
            onClick={() => setFilter("product_bug")}
          >
            <span className="pill-dot" style={{ background: "var(--bug)" }} />
            Product Bug <span className="mono">{liveCounts.product_bug}</span>
          </button>
          <button
            type="button"
            className={`pill ${filter === "infra_flake" ? "active" : ""}`}
            onClick={() => setFilter("infra_flake")}
          >
            <span className="pill-dot" style={{ background: "var(--flake)" }} />
            Infra Flake <span className="mono">{liveCounts.infra_flake}</span>
          </button>
          <button
            type="button"
            className={`pill ${filter === "selector_drift" ? "active" : ""}`}
            onClick={() => setFilter("selector_drift")}
          >
            <span className="pill-dot" style={{ background: "var(--drift)" }} />
            Selector Drift{" "}
            <span className="mono">{liveCounts.selector_drift}</span>
          </button>
          <button
            type="button"
            className={`pill ${filter === "test_data" ? "active" : ""}`}
            onClick={() => setFilter("test_data")}
          >
            <span className="pill-dot" style={{ background: "var(--data)" }} />
            Test Data <span className="mono">{liveCounts.test_data}</span>
          </button>
          <button
            type="button"
            className={`pill ${filter === "needs_review" ? "active" : ""}`}
            onClick={() => setFilter("needs_review")}
          >
            <span className="pill-dot" style={{ background: "#fde047" }} />
            Needs Review <span className="mono">{liveCounts.needs_review}</span>
          </button>
        </div>

        <label className="threshold-control">
          <span>Auto-Action Threshold</span>
          <input
            type="range"
            min={0.5}
            max={0.99}
            step={0.01}
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
          />
          <span className="mono" style={{ color: "#fafafa", fontWeight: 600 }}>
            {Math.round(threshold * 100)}%
          </span>
        </label>
      </div>

      {/* 10x10 Visual Triage Grid */}
      <main className="triage-grid" aria-label="CI failure triage grid">
        {artifacts.map((item) => {
          const ev = evaluations[item.id];
          const cause = ev?.rootCause.choice;
          const needsReview = ev ? ev.rootCause.confidence < threshold : false;

          const matchesFilter =
            filter === "all"
              ? true
              : filter === "needs_review"
                ? needsReview
                : cause === filter;

          return (
            <button
              key={item.id}
              type="button"
              className={[
                "tile",
                cause ? `state-${cause}` : "",
                needsReview ? "needs-review" : "",
                !matchesFilter ? "dimmed" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onClick={() => setSelectedId(item.id)}
              title={`${item.id} · ${item.specFile} — Click to inspect`}
            >
              <div className="tile-thumb-wrap">
                <img
                  src={item.screenshotUrl}
                  alt={`${item.id} failure screenshot`}
                  className="tile-thumb"
                  loading="lazy"
                />
                <span
                  className={`tile-badge mono ${
                    cause ? `badge-${cause}` : "badge-pending"
                  }`}
                >
                  {cause ? BADGE_LABEL[cause] : "WAIT"}
                </span>
              </div>
              <div className="tile-meta">
                <span className="tile-id mono">{item.id}</span>
                <span className="tile-conf mono">
                  {ev ? `${Math.round(ev.rootCause.confidence * 100)}%` : item.suite}
                </span>
              </div>
            </button>
          );
        })}
      </main>

      <InspectorDialog
        artifact={selectedArtifact}
        evaluation={selectedId ? evaluations[selectedId] ?? null : null}
        threshold={threshold}
        onClose={handleCloseInspector}
      />
    </div>
  );
}
