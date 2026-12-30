# Scoring transparency and résumé tie-breaking

## Scope and score model

The search scorer in `supabase/functions/search-jobs/fit.ts` remains the single source of matching points. This change exposes its existing decisions as a `ScoreBreakdown`; it does not introduce a parallel scorer or change point weights, eligibility penalties, recommendation thresholds, or score caps.

The existing point terms are title relevance (up to 25), mandatory skill and capability coverage (up to 40 combined, with the existing no-classified-requirement fallback), matched-skill breadth (up to 14), bonus qualifications (up to 4), seniority alignment (9), workplace alignment (8), and preferred qualifications (up to 4). They can overlap as before, so the raw total is not a probability and can exceed 100. The scorer then applies the existing first applicable cap: explicit clearance conflict (35), missing identified mandatory technical evidence (55), workplace metadata conflict (58), entry preference against explicit senior seniority (42), a remaining review condition (72), or no cap (100). `rawScore`, active cap and points removed are reported separately.

The breakdown also reports required-skill and required-capability group counts, résumé-supported evidence counts, preferred and bonus matches, seniority/workplace status, the eligibility penalty and its reasons, final adjusted score, and the final recommendation with policy reasons. The breakdown is produced from the same values that drive the score. It is not a hiring probability.

## Eligibility and evidence boundaries

Eligibility is still evaluated at candidate level, independently of résumé choice. A confirmed mandatory conflict remains Skip for every résumé. An unresolved mandatory condition remains Review and receives the existing penalty. Preferred criteria do not create mandatory conflicts. Automatic application drafting still requires the existing Apply and proceed safeguards.

Evidence excerpts in a live authenticated search response identify whether evidence came from the selected résumé or confirmed profile. Search and agent-history persistence remove scoring and eligibility-check evidence excerpts before their persistence RPCs; numeric counts, eligibility states, and labels remain. Authenticated live responses can still show the excerpts to their owner, but excerpts are not copied into `job_matches` or `agent_run_jobs.resume_scores`. Existing bounded-size and Himalayas-redaction safeguards remain. No scoring evidence is written to logs. The UI labels the source and makes clear that score components are matching signals, not hiring odds.

## Automatic résumé comparison order

Each listing is retrieved once. Active, owned résumé versions are scored internally with the existing policy and bounded by the current résumé comparison limit. Evidence from separate résumé versions is never combined. The deterministic ordering is:

1. Recommendation status (Apply, then Review, then Skip).
2. Eligibility-adjusted score.
3. Required skill coverage ratio.
4. Required capability coverage ratio.
5. Count of résumé-supported mandatory skill and capability evidence.
6. Direct/exact required capability evidence.
7. Raw matching score before caps.
8. Preferred qualification coverage ratio.
9. Existing title relevance points.
10. User default résumé, then version and stable ID for deterministic final fallback.

There is no résumé-name, category, or “AI job” bonus. Title relevance is the scorer's existing title term and is commonly identical for versions compared against the same listing. The default is a late fallback, not a substitute for qualification evidence. Candidate-level eligibility is shared across all comparisons, so switching versions cannot clear an eligibility conflict.

## Reproducible saturation example

The new synthetic case `cap-saturation-ml` uses an ML role with two mandatory skill groups and two mandatory capability groups. The software-focused version gets raw 57, supports one of two skill groups and one of two capability groups, and is capped at 55. The AI/ML-focused version gets raw 71, supports both skill groups and one of two capability groups, and is also capped at 55. Both remain Review because one mandatory capability is not evidenced. The previous displayed scores alone could not distinguish them; the comparison now picks the version with stronger mandatory coverage and explains the cap. This is a reproducible synthetic analogue, not proof of the cause of a historical live score.

## Frozen scoring benchmark and previous automatic baseline

`scripts/fixtures/scoring-transparency-benchmark.json` contains 120 synthetic cases: 72 development and 48 holdout. Its SHA-256 is `1a9df0b40afda75837505ed4f3cdabce73518a8fd3a13c39fc3a41d4b2b0f193`. The evaluator runs three distinct policies on identical candidate evidence and listing text: fixed default résumé, the c44ec03 automatic selector (recommendation, adjusted score, default, version, stable ID), and current automatic selection. The resume-selection denominator is 108 because the same 12 cases are excluded by the existing seniority policy; all 120 are compared for selected-ID changes, with excluded cases excluded consistently on both sides. Ranking P@5 uses each selector’s primary non-Skip results, a denominator of `min(5, returned primary results)`, and the same expected-Apply labels.

| Measure | Fixed default, all | Previous automatic, all | Current automatic, all | Fixed default, development | Previous/current automatic, development | Fixed default, holdout | Previous/current automatic, holdout |
|---|---:|---:|---:|---:|---:|---:|---:|
| Résumé choice accuracy | 58.33% (63/108) | 75.93% (82/108) | 75.93% (82/108) | 63.33% (38/60) | 75.00% (45/60) | 52.08% (25/48) | 77.08% (37/48) |
| Recommendation accuracy | 70.37% | 79.17% | 79.17% | 96.67% | 91.67% | 37.50% | 60.42% |
| False Apply | 1 | 2 | 2 | 1 | 2 | 0 | 0 |
| False Skip | 22 | 8 | 8 | 7 | 2 | 15 | 6 |
| Unnecessary Review | 21 | 15 | 15 | 6 | 2 | 15 | 13 |
| Ranking P@5 | 58.33% | 63.33% | 63.33% | 30.00% | 31.03% | 41.67% | 47.62% |
| Capped-score tie resolution | n/a | n/a | 72.41% (42/58) | n/a | 75.00% (27/36) | n/a | 68.18% (15/22) |

The current and previous automatic selectors changed **0/120 selected résumé IDs** on this original fixture. The initial Step 338D automatic selector also scored 78/108 before the independent cloud evidence correction; the current run is 82/108 after that correction. The scoring explanation is present and arithmetically consistent in 100% of the 108 scored cases; repeated runs are deterministic for all 12 candidates. The current dispositions are 25 Apply, 75 Review, and 20 Skip; the 12 seniority exclusions are represented as Skip in this evaluator’s case output. The fixed-default comparison is useful as a baseline but is not the previous automatic selector.

The two false Apply labels are `case-04-03` and `case-11-03`. Both state Python as required and list other items only as preferred. The selected résumé directly supports required Python; neither case contains a confirmed mandatory eligibility conflict. Their expected Review labels are inconsistent with the fixture’s own requirement scope. c44ec03 and the current selector both return Apply in `case-11-03`; the current selector changes `case-04-03` from the fixed default’s Skip to the other résumé’s Apply because that version supports the mandatory Python requirement. These are benchmark-label disagreements, not confirmed mandatory-eligibility bypasses. The original fixture is unchanged.

The 30 incorrect résumé labels reported by the initial Step 338D run were audited case by case. One was a reproducible capability false negative (`case-03-04`, described below). The remaining 29 generally demanded a named “specialized” résumé without evidence supporting that choice: seven optional-preference cases, six capped-score collisions (three genuine evidence ties and three where the selected résumé had equal or stronger measured evidence), four capability-activity cases (three unsupported expected choices), four unknown-eligibility cases with identical candidate-level status and no résumé distinction, four incomplete-description cases with no differentiating evidence, three overlapping-skill cases (one tie and two favoring the selected résumé), and two mandatory-capability cases where the expected résumé had less matched evidence. The captured initial implementation’s audited count was 30 incorrect labels (78/108 accuracy); after the justified cloud-workload evidence correction, four examples gained a meaningful capability distinction, producing the current 26 incorrect labels (82/108). No benchmark labels were changed.

## Independent adversarial selection fixture

`scripts/fixtures/scoring-transparency-adversarial.json` contains 100 independently written synthetic cases (60 development, 40 holdout; 10 manual override cases are in holdout), frozen at SHA-256 `8cc12d49705e402346fbc4c50c6e8958ab557ffbd220d642b4a0af4c0e9797f6`. Initial Step 338D selected IDs are stored separately in `scoring-transparency-adversarial-initial-baseline.json` (its fixture hash pointer is checked by the evaluator); the labels and main fixture were not changed. The baseline file hash is `62d786de0df415cc3946807e121ae0f294570e0d88ff9655bbb39255ead32025`.

| Split | Previous automatic | Initial Step 338D | Current corrected | Previous → initial ID changes | Initial → current ID changes | Capped tie resolution, current | P@5, current |
|---|---:|---:|---:|---:|---:|---:|---:|
| Development | 38.33% (23/60) | 45.00% (27/60) | 45.00% (27/60) | 4 | 0 | 39.62% (21/53) | 20.00% |
| Holdout selection cases | 46.67% (14/30) | 60.00% (18/30) | 60.00% (18/30) | 6 | 0 | 52.00% (13/25) | 38.46% |
| Combined automatic cases | 41.11% (37/90) | 50.00% (45/90) | 50.00% (45/90) | 10 | 0 | 43.59% (34/78) | 30.00% |

Ranking P@5 is computed within each candidate’s listings, then aggregated with a micro denominator of the sum of `min(5, returned primary listings)`; candidates are never mixed into one ranking. The 10 manual overrides were applied in 10/10 cases and are excluded from automatic-selection accuracy. Breakdown arithmetic was consistent and repeated selection deterministic in 90/90 automatic cases. Current dispositions are 55 Apply, 31 Review, 4 Skip across automatic cases. The fixture has low exact résumé-label accuracy and exposes a limitation; it is not a justification to use filenames, résumé categories, candidate labels, or extra score weights. Many expected Review labels are not supported by their own visible requirements and evidence: 37 rows are labeled false Apply, including exact/direct capability evidence and profiles with confirmed shared capability evidence. The four false Skip outcomes are all incomplete excerpts whose current policy applies an existing low-score Skip threshold. These recommendation labels are retained as frozen, but should not be read as proof of mandatory eligibility errors. No confirmed mandatory-eligibility bypass was found. Manual override, selection, and application approval behavior remain separate.

## Targeted corrections and remaining recommendation-label mismatches

Independent review found that “deployed and monitored cloud workloads” was not recognized as cloud deployment because the existing pattern required an application/service noun or a specific cloud platform token after the deployment verb. The general action/context pattern now recognizes deployed cloud workloads while a monitoring-only negative control remains unsupported. This corrected capability evidence and changed the selected résumé in four original synthetic items (`case-03-04`, `case-03-05`, `case-03-07`, and `case-03-10`); the specialized version has direct deployment evidence in each. The scorer’s existing points/caps were unchanged. A single-résumé explanation now says only one version was available rather than calling it a tie. Malformed persisted assessment and breakdown objects are bounded and ignored instead of being rendered as trusted structures.

The old fixture’s original false Apply cases remain label disagreements as described above. In the independent fixture, 37 false Apply labels and four false Skip labels remain. The evaluator’s recommendation outcomes are end-to-end SearchPolicy outcomes, not eligibility-only labels; no threshold or recommendation rule was changed to improve them. A user must still separately proceed through existing drafting safeguards; no score detail can grant approval or automatic submission.

## Existing benchmark results and integrity

The existing discovery benchmark remains at P@5/P@10 100%/100%, suitable recall@20 47.5%, zero primary seniority mismatches, 5% uncertainty, and 3/3 title coverage. The eligibility-ranking evaluator has one description fixture and separate first-unknown-penalty settings: no penalty P@5 85.19%, 15 points P@5 92.59%, and 25/35 points P@5 96.30%. Historical records separately document original-description P@5 92.59% and corrected-description P@5 96.30% at the same 25-point setting. The current evaluator does not contain separate original/corrected description inputs, so those two historical description configurations are documented but not independently reproduced by this run; the 15/25 penalty figures must not be substituted for that comparison.

Frozen fixture hashes checked for this work:

- Original degree: `0b67a6ccf9164e88dd3190927f6bf2e26eac98a2ca70a5a95dd92605e9d83e39`
- Supplemental degree: `c92ac16ea396968b3510c7b36f0bf21524c4fe621e81d10c02e6580eb4fce795`
- Original experience: `e83370eebc4ca52a57ddd072740d10d74b6593c44eea42877d369686b6e0e014`
- Adversarial experience: `52a2f480e49eeb095a77d91b015cb2febaef7bcbf9035fd1444e4296fd3d0e1c`
- Primary capability: `0d8186da64308e1bb6e0507bb458f167cefa1eb7869146925f91fd4298b08500`
- Independent capability holdout: `5cc17204bd6aef548c0b2de0a2010afa974add5c3a918addb2119cb07d651f6e`
- Capability regression: `155a2c5379eab863c65ea8e58b03c838f0d7183cb5428b36f0f97c281de86777`
- Multi-résumé: `d9757acd82f244d9a96a0390417b887f0fc192eed9ed8fe2d75463b782580ef2`

The recorded multi-résumé benchmark reports automatic P@5 93.33%, P@10 96.67%, suitable recall@20 86.11%, and selected-résumé accuracy 89.74% (fixed-default accuracy 51.28%). This final run's paired median automatic-comparison overhead was 6.95 ms across 15 paired samples after five warmups, with two résumé comparisons and zero additional provider requests. Runtime is machine/load dependent; benchmark command and paired method are unchanged.

## Persistence and compatibility

No database migration is required. New live responses carry the breakdown. Existing `job_matches` and `job_match_resume_scores` schemas do not store a detailed component breakdown, so legacy Saved Jobs cannot truthfully show reconstructed component values; the UI explicitly says the breakdown was not stored. Existing score, penalty, recommendation, résumé binding, manual override, application, approval, and provider payload fields remain compatible. Agent per-résumé JSON is already bounded and backward-compatible; old records without breakdown render without one.

## Step 338D.2: candidate fit versus résumé presentation

Candidate fit answers whether the candidate evidence available across the selected résumé and confirmed profile supports the listing and what Apply/Review/Skip policy follows. Résumé suitability answers which single active document demonstrates relevant evidence most clearly. Profile evidence can support candidate eligibility without giving every résumé equal presentation credit; a missing résumé mention is not evidence that the candidate lacks the qualification. The current breakdown exposes résumé-supported counts separately, but the candidate fit score and the presentation signal are still not an empirically validated suitability model.

The 100-case independent fixture has 45 automatic résumé-label disagreements (27 development, 18 holdout). The individual case IDs and classifications are:

| Classification | Cases | Count | Audit result |
|---|---|---:|---|
| Candidate-fit versus résumé-presentation conflation: a preferred item, or a responsibility not extracted as a mandatory qualification, is expected to select one document while both documents tie in candidate fit | `adv-01/02/03/04/05/06/07/08/09/10-04`; `adv-01/02/03/04/05/06/07/08/09/10-06` | 20 | The first group expects the alternate on preferred presentation despite identical candidate-fit evidence. The second expects the alternate on job responsibilities that do not become mandatory eligibility checks. Labels cannot be justified by the current fit score alone. |
| Profile evidence masks document-specific evidence, or direct résumé evidence is not extracted as a capability | `adv-02/05/06/07/09/10-03`; `adv-02/05/06/07/09/10-01` | 12 | The first six have shared confirmed profile evidence and a résumé-specific activity; the latter six expect a specialized résumé for explicit activity requirements. Several show zero extracted required capability groups despite explicit “Required” activity text, a requirement extraction limitation. |
| Unknown or incomplete evidence with no résumé-specific distinction | `adv-02/05/06/07/09/10-07`; `adv-02/05/06/07/09/10-08` | 12 | Versions receive the same mandatory penalty or the same incomplete-description score. The expected document cannot be inferred from available evidence; those labels are unsupported as unique selections. |
| Other: direct-general case | `adv-05-02` | 1 | The expected default is not distinguished by candidate fit; the alternate directly presents API work while the profile confirms Python. The unique default expectation is not supported by the listing evidence. |

This accounts for all 45 mismatches. The fixture does not establish that the current selector chose the wrong document in every case: 12 cases specifically lack a unique evidence-supported answer, and several labels prefer one version based on optional or responsibility language. The six explicit specialized-activity cases expose a real extraction limitation: for example, the agent role says “Required: Python and Design and orchestrate multiple autonomous agents and evaluate their task traces,” yet the scorer extracts no required capability group. The alternate résumé directly documents implementation, orchestration, and evaluation while the default says only that coding assistants were used. This is a missed presentation signal and requirement-extraction weakness; it did not reveal a confirmed degree, experience, citizenship, or approval bypass. Automatic drafting still cannot submit an application and retains the existing user approval steps.

All 35 false-Apply labels are in development: direct-general `adv-01-02`, `adv-05-02`, `adv-08-02`; direct-specialized `adv-02-01`, `adv-04-01`, `adv-05-01`, `adv-08-01`, `adv-09-01`, `adv-10-01`; profile-shared/specific `adv-02-03`, `adv-04-03`, `adv-05-03`, `adv-08-03`, `adv-09-03`, `adv-10-03`; genuine-evidence-tie `adv-01-05`, `adv-02-05`, `adv-03-05`, `adv-04-05`, `adv-05-05`, `adv-06-05`, `adv-07-05`, `adv-08-05`, `adv-09-05`, `adv-10-05`; distinct-responsibility `adv-01-06`, `adv-02-06`, `adv-03-06`, `adv-04-06`, `adv-05-06`, `adv-06-06`, `adv-07-06`, `adv-08-06`, `adv-09-06`, `adv-10-06`. Most labels expect Review even though mandatory evidence is present or the remaining wording is a responsibility/preference. The six `adv-02-01/03`, `adv-04-01/03`, `adv-05-01`, and `adv-08-01` cases warrant real-world review of how full activity requirements and résumé presentation are extracted; their synthetic labels alone do not prove candidate incompatibility. The four false-Skip labels are `adv-02-08`, `adv-05-08`, `adv-09-08`, and `adv-10-08`: each is an incomplete excerpt, both résumés score 33/100 with no extracted mandatory groups, and the existing low-score rule returns Skip. They do not distinguish résumé suitability. No labels were changed.

An offline experiment re-ranked only from résumé-attributed required-skill/capability coverage, direct capability evidence, and résumé-sourced evidence count, with default as the final tie-break. A hybrid first preserved the existing per-résumé recommendation status, then used that same presentation tuple before fit score and default. It did not change production code or eligibility. The experiment performed worse than the current selector: development selection accuracy was 30.00% for suitability and 31.67% for hybrid versus 45.00% current; holdout was 33.33% and 40.00% versus 60.00%. Combined accuracy was 31.11% and 34.44% versus 50.00%. The hybrid kept recommendation accuracy, false-Apply/Skip counts, and P@5 at the current values (41.67%/86.67% recommendation accuracy by split, 35/4 false Apply/Skip combined, P@5 20.00%/38.46%). Suitability-only changed recommendation outcomes and was worse (57.78% combined accuracy, 32 false Apply, six false Skip, P@5 30.00%). Both alternatives were deterministic. These metrics show that current résumé-attributed required-coverage counts are too sparse to be a reliable standalone presentation evaluator; adding a separate score or weight is not justified by this fixture.

On the independent fixture, the current selector changes 10 résumé IDs versus a c44-order replay using identical current scores, and expected-label agreement rises from 37/90 to 45/90 (38.33% to 50.00% development; 46.67% to 60.00% holdout). That is a measured synthetic difference, not a validated real-world improvement: multiple expected labels contradict the described requirements or the résumé evidence, and the holdout was already examined. On the original fixture, the current and previous-order replay select the same IDs and both have P@5 63.33%; the full c44-to-current selection-accuracy difference also includes changed score evidence. Thus the ordering has no independently established real-world benefit. The original-description/corrected-description ranking results remain separate from this experiment. No résumé suitability production layer was added. Realistic job descriptions and independently adjudicated résumé pairs are needed before adding one; stop synthetic optimization here.

The 90% résumé-selection objective was not reached. Some explicit technical activities are not extracted into required capability groups; some fixture expectations conflict with the visible evidence; and recommendation disagreements remain unresolved. No confirmed candidate-eligibility or application-approval bypass was identified. Synthetic outcomes do not establish real-world accuracy. Saved Jobs still cannot show detailed historical score components because they are not persisted.

The experiment adds no schema or migration. Search and agent persistence now also clear candidate evidence arrays from mandatory eligibility checks, because those arrays can contain résumé-derived excerpts. Live authenticated responses retain their evidence; persisted eligibility status and explanation remain. A future presentation model should persist only bounded provenance and metrics, not private résumé excerpts.

## Limits and extension

The current score is a hand-built evidence-matching score with overlapping terms and hard caps. Raw points can exceed 100; equal capped scores are expected. Explanations distinguish cap-caused ties from raw-score ties caused by rounding. Coverage ratios can make versions comparable when requirement-group counts differ, while evidence-count ordering still has a simple count-based component. The currently available title term does not provide a robust résumé-specific domain signal, so no domain-label heuristic is added. More complete score component persistence would require a separately reviewed additive schema change and is intentionally out of scope.

To extend the explanation, add the component at the same calculation site in `fit.ts`, pass final eligibility and recommendation adjustments through `policy.ts`, then add a narrow consumer test. To extend résumé selection, add an evidence metric only if it is attributable to one résumé version, deterministic, and does not alter candidate-level eligibility or combine versions. Add independently labeled benchmark controls before adopting such a metric.
