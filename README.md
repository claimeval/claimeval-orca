# claimeval Harness Advisor for Orca

Compare coding harnesses on matched runs with the same model and reasoning effort. Read the recommendation, inspect the trade-offs, and start the recommended setup in your Orca worktree.

## Install and try

1. Open the [Orca plugin directory](https://orca.dev/plugins) or **Settings → Plugins** in Orca desktop 1.4.314 or newer. Find **claimeval Harness Advisor**, install it, and review the access prompt.
2. Open **Harness Advisor**. Choose a **Model**, **Reasoning effort** and **Benchmark** under **Public Harness Leaderboard**, then click **Analyze trials**. The picker loads every combination in the live public index and fetches the matching harness trial files when needed. **Try the public Qwen example** works offline and compares Codex, DeepSeek Harness, Goose and Pi on bundled DeepSWE trials. Neither path requires Python or an API key.
3. To launch, choose a local Orca Git worktree, review the winner, enter the task prompt as needed, and select **Launch recommended harness**. The harness must already be configured for the exact evaluated model and effort. DeepSeek Harness needs its configured provider identifier. Orca and the selected harness manage credentials and permissions.

For your own workload, switch **Evidence source** to **Local trial file**, enter a CSV or CSV.gz path, and specify the model, effort, and benchmark. Optionally limit candidate harnesses, model spend, latency, or the acceptable loss in success. Click **Analyze trials**.

## Input and recommendation

Required columns are `model`, `effort`, `benchmark`, `harness`, `task`, `attempt`, and `cost_usd`. Include `success` (0 or 1) or `verdict` (pass, fail, or infra-excluded). Use `latency_seconds` or `trial_s`. An optional `group` column keeps related tasks together in the bootstrap. [Harness Leaderboard exports](https://huggingface.co/buckets/harness-hub/harness-leaderboard/tree/results) work directly.

The worker averages attempts within tasks and compares all candidates on the same set of shared tasks. It recommends the cheapest harness with a paired success bound within the allowed margin of the observed quality leader and within any configured cost or latency caps. Time breaks cost ties. A harness can clear the evidence threshold without having an Orca launch adapter. The first release supports **DeepSeek Harness in Chat** and **Codex in a terminal** on local worktrees.

Analysis runs locally in the Node worker. The public picker uses the displayed leaderboard version and checks each trial file against the publisher’s index hash. **Refresh leaderboard** loads the latest choices. If a board update interrupts an analysis, refresh the picker and try again. In the desktop trial, the bundled example took about **0.13 seconds**, with cached launch checks taking about **10 milliseconds**. The full public export took about **1.75 seconds** in a standalone local check. Launch uses the reviewed result. If the local CSV has changed, the panel requires a recompute.

## Access and validation

The plugin uses a trusted worker to read your chosen CSV and invoke Orca. It stores form defaults locally in Orca's plugin storage. The only network requests made by the plugin fetch the public leaderboard index and selected public trial files from Hugging Face. Local trial data and telemetry are never uploaded. No agent starts without an explicit launch action. The panel can find the CLI bundled with the macOS app or use the Orca CLI on PATH. The executable override in the panel is optional.

With Orca 1.4.314 and the official DeepSeek Harness 0.3.0-rc.4, the public example recommended DeepSeek Harness. The agent's request sent `Qwen/Qwen4-35B-A3B-FP8` and `reasoning_effort: high` to a local verification endpoint, and its reply appeared in Orca. Validation also checked gzip input, reuse of unchanged results, rejection of stale evidence, and a latency cap that leaves no recommendation. Hosted inference was not used in this test.

The live-picker validation exercised GLM on Terminal-Bench and Qwen on DeepSWE. The latter selected DeepSeek Harness from the complete public cohort and carried the pinned model and high reasoning effort into the first outbound request to the loopback endpoint.

The [example attribution](examples/README.md) records the source and its Apache 2.0 license. Plugin source is MIT.

For development, validate with `orca plugin validate .` and run `node --test tests/*.test.mjs` from this directory.
