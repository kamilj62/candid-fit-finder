# Multi-résumé selection

## Runtime behavior

Job search has two modes. Manual mode continues to score one résumé version. Automatic mode reads at most five active, owned résumé versions (default first, then newest) and runs the existing deterministic eligibility-adjusted ranking policy against the single provider result batch. The UI warns when more than five non-empty active versions exist; older versions beyond the comparison bound are not considered, and manual mode remains available to target one directly. Résumé text is not sent to a job provider, combined with another résumé, or passed to an LLM for routine selection.

For each listing the server stores a bounded owner-scoped score summary for each compared version. A candidate-level mandatory conflict found while comparing versions forces the listing to `skip` across the comparison set; selecting a different résumé cannot bypass it. The Agent passes its server-loaded comparison IDs to search-jobs so both endpoints score the same versions. When an existing per-job override is outside that comparison set, the Agent batch-loads that exact active owner résumé before assessment and draft preparation. If it is no longer active, the run stops instead of using another version's text. The best recommendation class, then adjusted score, then default preference, version, and ID determine a stable winner. Selection overrides change only the saved match's preparation binding. Skip listings cannot start new draft preparation. Existing applications, drafts, approved materials, and historical agent drafts remain bound to the résumé version from which they were prepared.

The additive migration creates private `job_match_resume_scores` rows and adds nullable résumé references and a mode to job matches and agent history. Existing rows default to manual mode. Comparison writes are restricted to the service-role persistence RPC; users can read only their own score summaries and use an authenticated owner-checked RPC to set an active résumé override. The existing provider activation controls, shared budgets, and one-provider-retrieval-per-search flow are unchanged.

## Reproducible offline benchmark

Run against the actual production ranking functions with synthetic fixtures and independent résumé suitability labels:

```sh
deno run --allow-read scripts/evaluate-multi-resume-selection.ts --split=development
deno run --allow-read scripts/evaluate-multi-resume-selection.ts --split=holdout
deno run --allow-read scripts/evaluate-multi-resume-selection.ts --split=all
```

The evaluator warms each policy five times and reports medians across 15 paired samples. P@5 and P@10 use `min(K, returned primary results)` as the denominator, with both micro (combined listing-weighted) and macro (mean per candidate) results reported. Recommendation counts and coverage make empty or short lists visible. No network/provider calls are made. The benchmark compares the user's default résumé (fixed selection) with per-listing automatic selection and reports independently labeled selected-résumé suitability, recall, ranking changes, CPU overhead, and provider request count. The `all` split reranks the full combined listing set and recomputes each top-K cutoff; its P@K is therefore not the arithmetic average or sum of the development and holdout P@K values. The current synthetic holdout is small (five listing templates evaluated for each of three candidates); its measurements are diagnostic, not a statistically stable estimate of live performance.

Suitability labels and candidate-to-résumé-family mappings are authored in the fixture before evaluation; unknown families or mappings fail validation. Two holdout templates are explicitly labeled as having no suitable résumé so false-positive recommendations are represented. Benchmark labels are synthetic and are not a prediction of real-world job-search performance. Runtime results are local microbenchmark measurements and vary with machine load.
