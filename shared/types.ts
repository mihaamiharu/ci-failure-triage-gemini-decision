export type RootCause =
  | "product_bug"
  | "infra_flake"
  | "selector_drift"
  | "test_data";

export interface FailureArtifact {
  id: string;
  index: number;
  testName: string;
  specFile: string;
  suite: string;
  browser: "chromium" | "firefox" | "webkit";
  shard: string;
  durationMs: number;
  retries: number;
  commitSha: string;
  branch: string;
  errorSummary: string;
  stackTrace: string;
  networkLog: string;
  screenshotUrl: string;
  screenshotFile: string;
  groundTruth: RootCause;
  groundTruthScenario: string;
}

export interface DecisionEvaluation {
  id: string;
  index: number;
  latencyMs: number;
  inputTokens: number;
  estimatedCostUsd: number;
  rootCause: {
    choice: RootCause;
    confidence: number;
    probabilities: Record<RootCause, number>;
  };
  safeToRetry: {
    noul: number;
    confidence: number;
  };
  visibleCrash: {
    noul: number;
    confidence: number;
  };
  severity: {
    score: number;
    confidence: number;
    probabilities: Record<string, number>;
    legend: Record<string, string>;
  };
  matchesGroundTruth: boolean;
  error?: string;
}

export interface TriageSummary {
  total: number;
  completed: number;
  wallClockMs: number;
  p50LatencyMs: number;
  totalInputTokens: number;
  totalCostUsd: number;
  accuracy: number;
  mode: "live" | "replay";
  model: string;
  counts: Record<RootCause, number>;
}
