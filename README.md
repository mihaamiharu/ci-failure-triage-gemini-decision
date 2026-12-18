# CI Failure & Flake Triage with Gemini Decision 2

A hands-on QA engineering learning experiment exploring how **calibrated multimodal decision models** (`gemini-decision-2` via the Gemini Decisions API) can triage noisy Playwright CI failures faster, cheaper, and more safely than log-only heuristics or free-form LLM text generation.

<!-- Tip: Drag and drop your recorded demo.mp4 here on GitHub to embed an auto-playing video preview -->

---

## Why This Experiment?

In real E2E test suites, a single Playwright `TimeoutError` can mean completely different things:
- **Infra Flake:** A staging API hung or returned `502`/`504` (safe to auto-retry).
- **Selector Drift:** The web app rendered cleanly and works fine, but a button copy or `data-testid` changed (test maintenance needed, not a product bug).
- **Product Bug:** A `500 Internal Server Error`, React ErrorBoundary crash, or broken `$NaN` calculation (must block merge, never auto-retry).
- **Test Data / Auth:** Expired staging session or missing nightly seed fixture.

Log-only regex rules fail on this distinction because timeouts look identical in stack traces. By feeding **both the Playwright log and the captured failure screenshot** into `gemini-decision-2`, we get calibrated probabilities across all 4 categories—with **0 output tokens**.

---

## Architecture

```mermaid
flowchart LR
    A["100 CI Failure Artifacts\n(Playwright Log + PNG Screenshot)"] --> B["Express SSE Server\n(50 concurrent requests)"]
    B --> C["Gemini Decision 2\n(v1beta Decisions API · 0 output tokens)"]
    C --> D{"Confidence >= 95%?"}
    D -- "Yes (89%)" --> E["Automated CI Action\n(Block Merge / Auto-Retry / Selector PR / Reseed)"]
    D -- "No (11%)" --> F["Needs Human QA Review\n(Calibrated uncertainty escalation)"]
```

---

## Decision Rubrics (4 Questions in 1 Pass)

Each CI failure artifact is evaluated in a single `ai.decisions.create()` call:

| Question | Decision Type | Output & Purpose |
|---|---|---|
| `root_cause` | `choice` | Calibrated distribution across `product_bug`, `infra_flake`, `selector_drift`, `test_data` |
| `safe_to_retry` | `noul` | Binary probability (`[0, 1]`) that CI can safely auto-retry without masking a real bug |
| `visible_crash` | `noul` | Binary probability (`[0, 1]`) that the screenshot shows a visible crash, 5xx page, or broken UI state |
| `severity` | `score` | Ordered `0–3` release-blocking severity rubric with per-level probabilities |

---

## Observed Live Benchmark Results

Tested on **100 synthetic Playwright CI failures** (92 clear failure archetypes + 8 intentionally ambiguous edge cases such as a blank white screen with a stalled JS chunk, generic 400 validation toast, slow modal skeleton, 403 RBAC vs. role reset, and empty analytics widget):

| Metric | Observed Result |
|---|---|
| **Batch Size** | 100 multimodal failures (log + PNG screenshot) |
| **Wall-Clock Time** | **~2.3s** (50 concurrent requests, ~829ms p50) |
| **Total API Cost** | **~$0.0098** (~98k input tokens, **0 output tokens** at $0.10 / 1M) |
| **Raw Accuracy vs. Ground Truth** | **97 / 100** (all 3 misses were on the ambiguous edge cases) |
| **Auto-Action Precision @ 95% Threshold** | **100%** (89 auto-triaged, 11 uncertain routed to **Needs Review**) |

**Calibration Highlight:** On `CI-038` (*Empty Revenue Widget Area*), `gemini-decision-2` split its confidence (`test_data 60.0%` / `infra_flake 17.8%` / `product_bug 15.7%` / `selector_drift 6.6%`). Because `60.0% < 95%`, the threshold gate automatically escalated it to **Needs Review** instead of letting CI take the wrong automated action.

---

## Project Structure

```text
├── data/
│   ├── failures.json        # 100 synthetic Playwright failure logs & ground-truth labels
│   └── replay-cache.json    # Real Gemini Decision 2 responses for zero-key Replay Mode
├── public/screenshots/      # 100 rendered PNG failure screenshots (ci-001.png .. ci-100.png)
├── server/
│   └── index.ts             # Express SSE backend calling @google/genai v1beta Decisions API
├── shared/
│   └── types.ts             # Shared TypeScript interfaces
└── src/
    ├── App.tsx              # Interactive 10x10 triage grid, KPI strip, filters & threshold slider
    ├── components/
    │   └── InspectorDialog.tsx  # Native <dialog> modal showing screenshot, logs & calibrated scores
    └── styles.css
```

---

## Run Locally

```bash
npm install

# Option 1: Run live against Gemini Decision 2
export GEMINI_API_KEY="your-api-key"
npm run dev

# Option 2: Zero-key Replay Mode (no API key required)
npm run dev
```

Open `http://localhost:5173` and click **Run 100 Failures Live** (or **Replay** if running without an API key). Adjust the **Auto-Action Threshold** slider to see how calibrated confidence controls the trade-off between automation coverage and human QA escalation.
