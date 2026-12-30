# Technical capability matching

Candidate Fit Finder keeps technical skills and demonstrated engineering capabilities as separate evidence. A technology in a résumé's skills list can support the existing skill matcher, but it does not by itself establish that the candidate built, evaluated, deployed, or operated a system with that technology.

## Taxonomy

The deterministic ontology lives in `supabase/functions/search-jobs/capability-ontology.ts`. It groups capabilities by AI and machine learning, software, data and infrastructure, and delivery. It covers classical model development, training, model evaluation, feature engineering, statistical analysis, deep learning, computer vision, NLP, LLM integration, prompt engineering, retrieval-augmented generation, embeddings and vector search, agent development, multi-agent orchestration, agent evaluation, inference and serving, MLOps, frontend, backend, full-stack and mobile development, API development and integration, databases, ETL, testing, CI/CD, cloud deployment, containers, production operations, distributed systems, authentication and authorization, and product delivery.

Parent links are directional. For example, a demonstrated model-training activity supports the broader applied-AI category; an applied-AI integration does not prove model training. The matcher collapses overlapping parent and child requirements in the same mandatory assessment to avoid double credit.

## Candidate evidence

Résumé evidence is recognized in bounded sentence or line segments using an activity and an object or outcome. A tool name alone does not establish a capability. Confirmed profile evidence is loaded separately and retains `source: profile`; résumé evidence retains `source: resume`. The currently selected résumé is evaluated independently. The implementation does not combine evidence from other résumé versions.

Confirmed project descriptions and employment summaries can establish activities. A project may demonstrate implementation without being classified as paid employment. Project technology lists and employment technology lists are not converted into capability claims without supporting activity text. Explicit user-confirmed project capability labels are accepted as profile evidence. Coursework or training mentions are not automatically elevated to professional or production experience.

Evidence excerpts are bounded and returned through the existing assessment shape. Candidate text is never logged by this matching code. If a selected résumé exceeds 120,000 characters, extraction scans the bounded prefix, marks the scan incomplete, adds an uncertainty, and prevents an automatic Apply result; it does not report the omitted tail as a confirmed absence.

## Job requirements

The matcher uses the existing section-aware qualification extraction to separate mandatory, preferred, bonus, responsibility, technology-context, and general text. Responsibilities and technology-context statements are not promoted into mandatory capability requirements. Explicit examples are not split into separate requirements. Negated capability requirements are removed from mandatory groups. A capability in a preferred or bonus section remains preferred or bonus.

Capability expressions joined only by OR become one alternative group. Separate AND requirements become distinct groups. Contrastive clauses such as “A is not required, but B is required” are evaluated separately; the parser does not split general AND/OR expressions. A mixed mandatory/preferred clause or mixed AND/OR scope that cannot be safely represented is marked unresolved instead of being treated as satisfied. A mandatory technical statement that is recognized as technical language but has no supported ontology mapping is surfaced as unresolved and blocks automatic Apply, even when the same statement also names a recognized tool. Missing evidence stays an uncertainty rather than a finding that the candidate lacks the capability.

The deterministic parser is intentionally conservative. It does not infer a capability from a product name, tool list, organization description, or broad label unless an activity pattern or confirmed profile label supports it. Similar terms remain distinct unless an explicit directional parent relation says otherwise. For example, LLM application integration is not model training; vector search alone is not a full RAG pipeline; using an AI coding assistant is not agent development; prototype deployment is not production operations.

The independent review removed noun-only evidence paths for model evaluation and LLM integration and removed bare “dispatch” from agent action recognition, where it could match a phrase such as “agent dispatch workflow” without candidate authorship. API consumption by an application is treated as API integration, not API development. Model evaluation and deep-learning development are also separated: ordinary endpoint tests do not establish model evaluation, and evaluating a neural network does not establish deep-learning development. The related regression tests require an implementation or evaluation activity with an appropriate object.

## Extending the ontology

1. Add a stable capability ID, plain-language label, and one domain in `capabilityDefinitions`.
2. Add only directional parents whose broader meaning is genuinely demonstrated by the child.
3. Keep candidate patterns tied to a concrete activity and job patterns tied to a capability statement; do not add aliases that equate tool usage with implementation.
4. Add positive, tool-only, coursework-only, unrelated-context, and negated controls to synthetic fixtures and tests.
5. Check parent/child overlap, alternative grouping, selected-résumé isolation, and downstream recommendation changes.
6. Run the frozen development and holdout evaluator, all existing matching benchmarks, and the full verification suite. Do not update frozen labels to fit an implementation.

## Evaluation and limitations

`scripts/fixtures/technical-capability-benchmark.json` is the 124-case frozen primary synthetic benchmark (92 development, 32 held-out capability-family cases). Its expected support labels and section labels are based on the stated synthetic evidence and listing sections. A separate 24-case regression fixture adds targeted negation, alternatives, long-context, and résumé-isolation controls; it was written after the primary benchmark and is not independent holdout evidence.

Step 338C.1 added `scripts/fixtures/technical-capability-independent.json`, 153 independently written cases (81 development, 72 held out), including 51 capability/context families. Its frozen SHA-256 is `5cc17204bd6aef548c0b2de0a2010afa974add5c3a918addb2119cb07d651f6e`. Expected labels were fixed before the targeted corrections and have not been changed. The benchmark is synthetic and curated; it tests distinctions but cannot establish real-world accuracy.

The evaluator keeps candidate evidence classification separate from job-section classification. For requirement-section accuracy, it checks the existing section parser's mandatory, preferred, and bonus statements against the relevant capability pattern, and removes clearly negated requirements. This metric does not say whether a candidate has the capability. `--details` emits case IDs, labels, the production fit score, recommendation, missing capabilities, and uncertainty text; it never emits résumé excerpts.

### Step 338C.1 independent results

| Split | Cases | Candidate TP / FP / FN / TN | Precision | Recall | F1 | Requirement-section accuracy |
|---|---:|---:|---:|---:|---:|---:|
| Development | 81 | 27 / 0 / 0 / 54 | 100% | 100% | 100% | 100% |
| Holdout | 72 | 22 / 0 / 3 / 47 | 100% | 88.00% | 93.62% | 98.61% |
| Combined | 153 | 49 / 0 / 3 / 101 | 100% | 94.23% | 97.03% | 99.35% |

The three candidate-label mismatches remain reported. `independent-38-1` describes a project entry with tool dispatch, retries, and traces but does not say the candidate built or orchestrated it. `independent-41-1` describes what an internal workflow does without attributing its implementation to the candidate. `independent-43-1` describes two agents passing data but does not establish candidate authorship. The parser leaves these without demonstrated capability evidence rather than inferring ownership. The remaining section mismatch is `independent-39-1`: the frozen expected label says `required`, while its source text says “Preferred qualifications” and “is preferred”; the implementation returns preferred. The fixture label was preserved and this accuracy is not inflated.

The independent baseline used the 9aa5503 source and the same frozen input, run through the evaluator's explicitly marked legacy projection from broad capability IDs to current labels. That projection is an approximation, not semantic equivalence: primary candidate evidence was TP 17 / FP 8 / FN 45 / TN 54 (P 68.00%, R 27.42%, F1 39.08%); independent candidate evidence was TP 3 / FP 7 / FN 49 / TN 94 (P 30.00%, R 5.77%, F1 9.68%). The current ontology results are above. The legacy projection is useful as a same-input diagnostic, but its estimates should not be read as a direct old-vs-new real-world accuracy claim.

The primary frozen capability fixture remains SHA-256 `0d8186da64308e1bb6e0507bb458f167cefa1eb7869146925f91fd4298b08500`: current results are 124/124 candidate labels and 124/124 requirement-section labels, with TP 62, FP 0, FN 0, TN 62. The separate 24-case regression fixture remains SHA-256 `155a2c5379eab863c65ea8e58b03c838f0d7183cb5428b36f0f97c281de86777`; all candidate labels and section labels pass. It is a targeted regression corpus, not independent holdout evidence.

The legacy primary evaluation had Apply 1 / Review 5 / Skip 118; the current direct `scoreFit` evaluation has Apply 1 / Review 31 / Skip 92. The 26 changed cases are Skip-to-Review, not Apply. Their required capability evidence is now recognized, but the synthetic generic job title leaves seniority unconfirmed and the score is 73, below the unchanged Apply threshold of 74. This evaluator calls `scoreFit` directly and is not an end-to-end `SearchPolicy` disposition benchmark. In particular, these counts do not substitute for search ranking or agent workflow tests.

The separate discovery benchmark remains at P@5/P@10 100%/100%, suitable recall@20 47.5%, zero primary seniority mismatches, 5% uncertainty, and title coverage 3/3. The eligibility-ranking runner in this repository has one description fixture and separate zero/15/25/35 first-unknown-penalty configurations: the respective P@5 values are 85.19%, 92.59%, 96.30%, and 96.30%. The prior acceptance record also cites original-description P@5 92.59% and corrected-description P@5 96.30%; those are distinct historical description configurations, not the 15/25 penalty runs. The current tracked evaluator has no separate original/corrected-description inputs, so those historical comparisons cannot be independently rerun from this checkout and are not claimed as reproduced. The multi-résumé evaluator remains an independent fixture: automatic selection P@5 93.33%, P@10 96.67%, suitable recall@20 86.11%, and selected-résumé accuracy 89.74% versus fixed-default 86.67%, 64.29%, 50.00%, and 51.28%. Its current observed median overhead was 7.59 ms for two résumé comparisons, with zero additional provider requests.

The bounded capability scan is capped at 120,000 résumé characters; exceeding it produces uncertainty and prevents automatic Apply. Local timing samples on this machine were 1.14 ms warm median for a 6,240-character text and 13.34 ms warm median for a 112,100-character long input. First-parse samples in separate Deno processes were 64.37 ms and 78.37 ms respectively. These are local synthetic measurements, not production latency guarantees. Regex interpretation can still miss paraphrases, unusual layouts, multilingual wording, implicit activities, and evidence whose actor or action is absent. Unsupported or unclear mandatory wording remains review-required rather than becoming a confirmed match.

To reproduce the baseline result, export the baseline source and place the frozen fixture and evaluator into that tree, then run the legacy projection:

```sh
mkdir -p /tmp/cff-step338c-baseline
git archive 9aa5503edbfcde335cc99384ebd8c32ae4ca6cd9 | tar -x -C /tmp/cff-step338c-baseline
cp scripts/evaluate-technical-capabilities.ts /tmp/cff-step338c-baseline/scripts/
cp scripts/fixtures/technical-capability-benchmark.json /tmp/cff-step338c-baseline/scripts/fixtures/
cp supabase/functions/search-jobs/capability-ontology.ts /tmp/cff-step338c-baseline/supabase/functions/search-jobs/
cd /tmp/cff-step338c-baseline
deno run --allow-read=scripts/fixtures/technical-capability-benchmark.json scripts/evaluate-technical-capabilities.ts --legacy-projection
```

The projection maps the baseline's broad capability IDs to frozen target labels without changing expected outcomes. It supports a same-input comparison; it does not claim that the old broad categories were semantically identical to the more specific target capabilities.

The matching changes do not add provider requests or LLM calls, and do not change scoring weights, caps, résumé tie-breaking, degree or experience eligibility, or application approval rules. A selected résumé is evaluated independently; evidence from another résumé version is not blended into its score. A project capability can support its explicitly defined parents only, not sibling capabilities.
