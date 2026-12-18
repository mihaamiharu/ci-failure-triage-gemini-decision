import { useEffect, useRef } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ShieldAlert,
  Wrench,
  X,
  Database,
} from "lucide-react";
import type {
  DecisionEvaluation,
  FailureArtifact,
  RootCause,
} from "../../shared/types.ts";

interface Props {
  artifact: FailureArtifact | null;
  evaluation: DecisionEvaluation | null;
  threshold: number;
  onClose: () => void;
}

const CAUSE_META: Record<
  RootCause,
  { label: string; color: string; action: string; bg: string }
> = {
  product_bug: {
    label: "Product Bug",
    color: "#ef4444",
    bg: "rgba(239, 68, 68, 0.14)",
    action: "Block Merge & Open Bug Ticket",
  },
  infra_flake: {
    label: "Infra Flake",
    color: "#38bdf8",
    bg: "rgba(56, 189, 248, 0.14)",
    action: "Auto-Retry CI Shard",
  },
  selector_drift: {
    label: "Selector Drift",
    color: "#f59e0b",
    bg: "rgba(245, 158, 11, 0.14)",
    action: "Queue Test Selector Maintenance",
  },
  test_data: {
    label: "Test Data / Auth",
    color: "#a78bfa",
    bg: "rgba(167, 139, 250, 0.14)",
    action: "Refresh Staging Fixtures / Auth Token",
  },
};

let supportsDisplayTransition: boolean | undefined;
function canTransitionDisplay(): boolean {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (
    !window.CSS?.supports?.("transition-behavior", "allow-discrete") ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText =
    "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  supportsDisplayTransition = getComputedStyle(probe).display === "block";
  probe.remove();
  return supportsDisplayTransition;
}

function supportsTopLayerExit(): boolean {
  return Boolean(
    window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay()
  );
}

export function InspectorDialog({
  artifact,
  evaluation,
  threshold,
  onClose,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const closeAnimated = async () => {
    const el = dialogRef.current;
    if (!el || !el.open) {
      onClose();
      return;
    }
    if (!supportsTopLayerExit()) {
      el.setAttribute("data-closing", "");
      const animations = el.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 400)),
        ]);
      }
      el.removeAttribute("data-closing");
    }
    el.close();
    onClose();
  };

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    if (artifact && !el.open) {
      el.showModal();
    } else if (!artifact && el.open) {
      el.close();
    }
  }, [artifact]);

  // Safari fallback for closedby="any" + animated Esc close
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    const handleCancel = (event: Event) => {
      event.preventDefault();
      void closeAnimated();
    };

    const handleClose = () => {
      onClose();
    };

    const handleBackdropClick = (event: MouseEvent) => {
      if ("closedBy" in HTMLDialogElement.prototype) return;
      if (event.target !== el) return;
      const rect = el.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) {
        void closeAnimated();
      }
    };

    el.addEventListener("cancel", handleCancel);
    el.addEventListener("close", handleClose);
    el.addEventListener("click", handleBackdropClick);
    return () => {
      el.removeEventListener("cancel", handleCancel);
      el.removeEventListener("close", handleClose);
      el.removeEventListener("click", handleBackdropClick);
    };
  }, [onClose]);

  const cause = evaluation?.rootCause.choice;
  const meta = cause ? CAUSE_META[cause] : null;
  const needsReview = evaluation
    ? evaluation.rootCause.confidence < threshold
    : false;

  const CauseIcon =
    cause === "product_bug"
      ? ShieldAlert
      : cause === "infra_flake"
        ? RefreshCw
        : cause === "selector_drift"
          ? Wrench
          : Database;

  return (
    <dialog
      ref={dialogRef}
      className="inspector-dialog"
      aria-labelledby="inspector-title"
      {...({ closedby: "any" } as Record<string, string>)}
    >
      {artifact && (
        <>
          <div className="dialog-header">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span className="mono" style={{ fontWeight: 700, fontSize: "1rem" }}>
                  {artifact.id}
                </span>
                <span style={{ color: "var(--text-muted)", fontSize: "0.86rem" }}>
                  {artifact.specFile}
                </span>
              </div>
              <h2
                id="inspector-title"
                style={{ fontSize: "0.95rem", fontWeight: 600, marginTop: 2 }}
              >
                {artifact.testName}
              </h2>
            </div>
            <button
              type="button"
              className="dialog-close"
              onClick={() => void closeAnimated()}
              aria-label="Close failure inspector"
            >
              <X size={16} />
            </button>
          </div>

          <div className="dialog-body">
            {/* Left column: Multimodal Artifact (Screenshot + Logs) */}
            <div>
              <div className="section-label">Captured Failure Screenshot</div>
              <div className="screenshot-frame">
                <img
                  src={artifact.screenshotUrl}
                  alt={`Failure screenshot for ${artifact.id}`}
                />
              </div>

              <div className="meta-chips">
                <span className="meta-chip mono">{artifact.suite}</span>
                <span className="meta-chip mono">{artifact.browser}</span>
                <span className="meta-chip mono">{artifact.shard}</span>
                <span className="meta-chip mono">
                  {(artifact.durationMs / 1000).toFixed(1)}s
                </span>
                <span className="meta-chip mono">
                  {artifact.branch}@{artifact.commitSha}
                </span>
              </div>

              <div className="section-label" style={{ marginTop: 16 }}>
                Playwright Stack Trace &amp; Network Log
              </div>
              <pre className="log-box mono">
                {`${artifact.errorSummary}\n\n${artifact.stackTrace}\n\n--- Network / Console ---\n${artifact.networkLog}`}
              </pre>
            </div>

            {/* Right column: Gemini Decision 2 Calibrated Outputs */}
            <div>
              <div className="section-label">
                Gemini Decision 2 Calibrated Output
              </div>

              {!evaluation ? (
                <div className="decision-card" style={{ color: "var(--text-muted)" }}>
                  Run triage to inspect calibrated probabilities from{" "}
                  <code className="mono">gemini-decision-2</code> for this failure.
                </div>
              ) : (
                <>
                  {meta && (
                    <div
                      className="action-banner"
                      style={{
                        background: needsReview
                          ? "rgba(250, 204, 21, 0.14)"
                          : meta.bg,
                        border: `1px solid ${needsReview ? "#facc15" : meta.color}`,
                        color: needsReview ? "#fef08a" : "#fafafa",
                      }}
                    >
                      <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {needsReview ? (
                          <AlertTriangle size={16} />
                        ) : (
                          <CauseIcon size={16} />
                        )}
                        {needsReview
                          ? `Confidence ${(evaluation.rootCause.confidence * 100).toFixed(1)}% < Threshold → Route to QA Review`
                          : meta.action}
                      </span>
                      <span className="mono" style={{ fontSize: "0.75rem" }}>
                        {evaluation.latencyMs}ms
                      </span>
                    </div>
                  )}

                  {/* 1. Root Cause (choice) */}
                  <div className="decision-card">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <span style={{ fontWeight: 600, fontSize: "0.84rem" }}>
                        1. Root Cause{" "}
                        <span className="mono" style={{ color: "var(--text-dim)", fontSize: "0.72rem" }}>
                          (choice)
                        </span>
                      </span>
                      <span className="mono" style={{ fontSize: "0.76rem", color: "#a5b4fc" }}>
                        conf {(evaluation.rootCause.confidence * 100).toFixed(1)}%
                      </span>
                    </div>

                    {(
                      [
                        "product_bug",
                        "infra_flake",
                        "selector_drift",
                        "test_data",
                      ] as RootCause[]
                    ).map((key) => {
                      const prob = evaluation.rootCause.probabilities[key] ?? 0;
                      const isWinner = evaluation.rootCause.choice === key;
                      return (
                        <div className="prob-row" key={key}>
                          <span
                            style={{
                              color: isWinner ? "#fff" : "var(--text-muted)",
                              fontWeight: isWinner ? 600 : 400,
                            }}
                          >
                            {CAUSE_META[key].label}
                          </span>
                          <div className="prob-track">
                            <div
                              className="prob-fill"
                              style={{
                                width: `${Math.max(prob * 100, 1)}%`,
                                background: CAUSE_META[key].color,
                              }}
                            />
                          </div>
                          <span className="mono" style={{ textAlign: "right" }}>
                            {(prob * 100).toFixed(1)}%
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* 2. Binary Decisions (noul) */}
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      gap: 10,
                      marginBottom: 12,
                    }}
                  >
                    <div className="decision-card" style={{ marginBottom: 0 }}>
                      <div style={{ fontSize: "0.78rem", fontWeight: 600 }}>
                        2. Safe to Auto-Retry{" "}
                        <span className="mono" style={{ color: "var(--text-dim)" }}>
                          (noul)
                        </span>
                      </div>
                      <div
                        className="mono"
                        style={{
                          fontSize: "1.15rem",
                          fontWeight: 700,
                          marginTop: 6,
                          color:
                            evaluation.safeToRetry.noul >= 0.5
                              ? "var(--flake)"
                              : "var(--bug)",
                        }}
                      >
                        Yes {(evaluation.safeToRetry.noul * 100).toFixed(1)}%
                      </div>
                      <div className="mono" style={{ fontSize: "0.72rem", color: "var(--text-dim)" }}>
                        No {((1 - evaluation.safeToRetry.noul) * 100).toFixed(1)}%
                      </div>
                    </div>

                    <div className="decision-card" style={{ marginBottom: 0 }}>
                      <div style={{ fontSize: "0.78rem", fontWeight: 600 }}>
                        3. Visible Crash{" "}
                        <span className="mono" style={{ color: "var(--text-dim)" }}>
                          (noul)
                        </span>
                      </div>
                      <div
                        className="mono"
                        style={{
                          fontSize: "1.15rem",
                          fontWeight: 700,
                          marginTop: 6,
                          color:
                            evaluation.visibleCrash.noul >= 0.5
                              ? "var(--bug)"
                              : "var(--ok)",
                        }}
                      >
                        Yes {(evaluation.visibleCrash.noul * 100).toFixed(1)}%
                      </div>
                      <div className="mono" style={{ fontSize: "0.72rem", color: "var(--text-dim)" }}>
                        No {((1 - evaluation.visibleCrash.noul) * 100).toFixed(1)}%
                      </div>
                    </div>
                  </div>

                  {/* 4. Severity Rubric (score) */}
                  <div className="decision-card">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <span style={{ fontWeight: 600, fontSize: "0.84rem" }}>
                        4. Release Severity{" "}
                        <span className="mono" style={{ color: "var(--text-dim)", fontSize: "0.72rem" }}>
                          (score 0–3)
                        </span>
                      </span>
                      <span className="mono" style={{ fontWeight: 700, color: "#fafafa" }}>
                        {evaluation.severity.score.toFixed(2)} / 3.00
                      </span>
                    </div>
                    {["0", "1", "2", "3"].map((lvl) => {
                      const prob = evaluation.severity.probabilities[lvl] ?? 0;
                      const labels = ["0 · Flake", "1 · Low", "2 · Medium", "3 · Critical"];
                      const colors = ["#38bdf8", "#a78bfa", "#f59e0b", "#ef4444"];
                      return (
                        <div className="prob-row" key={lvl}>
                          <span style={{ color: "var(--text-muted)" }}>
                            {labels[Number(lvl)]}
                          </span>
                          <div className="prob-track">
                            <div
                              className="prob-fill"
                              style={{
                                width: `${Math.max(prob * 100, 1)}%`,
                                background: colors[Number(lvl)],
                              }}
                            />
                          </div>
                          <span className="mono" style={{ textAlign: "right" }}>
                            {(prob * 100).toFixed(1)}%
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Ground truth & token telemetry */}
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      fontSize: "0.76rem",
                      color: "var(--text-muted)",
                      paddingTop: 4,
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        color: evaluation.matchesGroundTruth
                          ? "var(--ok)"
                          : "var(--bug)",
                        fontWeight: 600,
                      }}
                    >
                      <CheckCircle2 size={14} />
                      Ground Truth: {CAUSE_META[artifact.groundTruth].label} (
                      {artifact.groundTruthScenario})
                    </span>
                    <span className="mono">
                      {evaluation.inputTokens} in · 0 out · $
                      {evaluation.estimatedCostUsd.toFixed(5)}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
