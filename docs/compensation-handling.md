# Compensation extraction and presentation

## Data flow

Provider adapters keep the existing normalized salary fields (`salaryMin`, `salaryMax`, `salaryCurrency`, and `salaryPeriod`) and, where required, provider-specific ranges. USAJOBS keeps its separate pay ranges and pay periods. Search results add a bounded `compensationDetails` view. When it fits within the existing provider-metadata limit, that view is persisted in `provider_metadata`; older saved jobs recompute it from the retained description and structured fields. This uses the existing job record and requires no schema migration.

The deterministic description parser examines at most 30,000 characters, 500 sentence/line segments, and 20 compensation items. It does not call a model, provider, currency service, or other network service. If the source description is incomplete or exceeds the parser bound, the result says that compensation may be missing.

## Source precedence and uncertainty

Valid structured provider amounts remain marked `provider_structured` and are never replaced by description text. Adzuna values explicitly marked as predicted are marked `third_party_estimate`, not employer-provided compensation. Description amounts are separately marked `description`. When a description appears to disagree with structured data, both are retained and the conflict is surfaced; the provider value remains the provider field value.

Amounts, currency, period, kind, source, and optional location scope are retained independently. A lone `$` does not establish USD. Explicit ISO currency codes and unambiguous currency symbols can establish currency; `¥` remains unresolved because it can refer to more than one currency. Missing range endpoints are not filled in. A numeric amount with unclear pay period remains `unknown`, not annual.

The parser recognizes annual, monthly, weekly, daily, hourly, fixed-contract, and task compensation; base, total, on-target earnings, bonus, commission, equity, and other compensation types; and explicit unpaid or undisclosed statements. Company revenue, financing, valuation, and selected benefits/reimbursements are excluded. Ambiguous amounts remain undisclosed as extracted compensation rather than being presented as salary.

Task amounts are not converted to hourly or annual pay. Fixed contracts are not called salary. Bonuses, commission, equity, and OTE are not treated as guaranteed base pay. Experience-dependent ranges carry a note that they are not guaranteed offers. Multiple location ranges remain separate when the listing clearly associates them with different locations.

## Preference comparison

Existing candidate profile fields (`minimum_salary`, `maximum_salary`, `salary_currency`) are already described as annual preferences. They are used for a nonbinding display comparison only; they do not filter a listing, change fit scoring, change eligibility, or change Apply/Review/Skip.

Only same-currency base compensation is compared with the existing annual salary preference. Total compensation and OTE are not compared because the existing preference does not say whether it includes bonuses, equity, or variable earnings. Annual values are compared directly; monthly values are multiplied by 12, weekly values by 52, and hourly values by 40 hours/week × 52 weeks/year. The interface discloses the hourly assumption. Daily, task, contract, OTE, total compensation, commission, equity, unknown-period, conflicting, multi-range, and cross-currency values are not treated as equivalent annual salary. A missing amount is not zero. Explicitly undisclosed or unpaid positions display as undisclosed rather than below preference.

An annualized hourly comparison is a preference-screening estimate, not a promise of annual earnings or an employer offer. Contract totals are never annualized.

## User interface and retention

Search results, saved jobs, and AI Agent results use the same bounded formatter and show source labels. Cards show one compact compensation summary, with additional items and uncertainty in the expanded details. Older records without `compensationDetails` remain readable; the UI recomputes details from fields already available to the authenticated application. No résumé text or candidate compensation preference is sent to job providers. No compensation text is sent to external AI services by this feature.

Provider lifecycle rules continue to govern retention. Himalayas parsed compensation details are returned in the live search response but not persisted. A database trigger also forces `jobs.provider_metadata` to `{}` on every Himalayas insert or update, and the additive retention migration clears any pre-existing nonempty metadata on Himalayas rows only. This protects expiration and closure redaction as well as delayed or alternate writes. Private application-history snapshots remain separate and retain only the authorized fields. Other providers' metadata is unaffected. A future proposal to persist Himalayas metadata would require a new lifecycle design and provider-term review first. USAJOBS authoritative structured compensation and external-AI restrictions remain unchanged.

## Evaluation

The original synthetic fixture `scripts/fixtures/compensation-benchmark.json` remains unchanged (SHA-256 `6ebf2dce94789b35baac84a2655e14f29f6b5ec1b5824e85fd0e2cd5793d19be`). It has 120 cases, split 60/60; its holdout is paraphrased and is not a fully independent generalization set. Current extraction item precision, recall, F1, currency accuracy, period accuracy, type accuracy, and range-boundary accuracy were 100% on both splits. No false compensation items or unsupported annualizations were measured. Preference comparison matched 58/60 cases per split (96.67%); the four disagreements are `total_comp-01` through `total_comp-04`, whose frozen expected labels compare total compensation with a base-salary preference. The implementation returns “cannot compare reliably,” which is the intended conservative behavior. Those labels were not changed.

This commit's pre-change baseline cannot be reproduced as an executable parser at the stated baseline commit: `supabase/functions/search-jobs/compensation.ts` did not exist there. The evaluator's structured-fields-only baseline is a model, not captured historical behavior. On the original fixture it had 2 TP, 0 FP, and 44 FN per split (precision 100%, recall 4.35%, F1 8.33%). It reflects coverage available from structured fields, not a complete historical run.

An additional frozen adversarial fixture, `scripts/fixtures/compensation-adversarial.json`, contains 69 varied cases (30 development, 39 holdout); SHA-256 `16c2f531a39a3a71f400d54d72ff7963a65a550212ae8945afeaa8a031350c55`. Its labels were frozen before the targeted parser corrections. Current exact item metrics were:

| Split | Exact cases | Precision | Recall | F1 | False items | Missed items | Disclosure accuracy | Conflict accuracy |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Development | 29/30 | 96.88% | 96.88% | 96.88% | 1 | 1 | 100% | 100% |
| Holdout | 36/39 | 94.59% | 94.59% | 94.59% | 2 | 2 | 100% | 97.44% |
| Combined | 65/69 | 95.65% | 95.65% | 95.65% | 3 | 3 | 100% | 98.55% |

The four remaining exact-case mismatches are conservative outcomes, not hidden failures: (1) the Associate salary band has no stated period, so it remains `unknown` despite a later Staff band saying “per year”; (2) an authoritative structured range with a null period and a matching description that says annual is shown as two sourced records, without a conflict because the description supplements rather than contradicts the provider amount; (3) sales-dependent “potential earnings” without an explicit commission or OTE statement remains `other`, rather than being promoted to commission; and (4) OTE without its own stated period remains `unknown` even when a separate base salary in the same sentence is annual. The fixture labels were preserved.

The broader adversarial descriptions exposed and led to corrections for accepted-task and completed-work-unit pay, fixed project contract totals, schedule-hour numbers mistaken for compensation, shared trailing cadence in multi-range statements, explicit regional scope, and generic prose mistakenly emitted as a scope. These results are synthetic and do not establish real-world accuracy.

## Limitations and extension

This parser is deterministic and intentionally conservative, but natural-language compensation is irregular. It can miss unusual phrasing, employer-specific bands, tax or benefit qualifications, equity valuation details, and complex location/experience tables. It cannot verify whether a provider field or employer statement is current. Ambiguous currencies, periods, alternatives, and conflicting claims should remain explicit rather than be normalized by guesswork.

To extend it, add general examples to a separately labeled synthetic development set and a frozen holdout set, then add focused parser tests for both the positive case and nearby false-positive controls. Preserve source provenance, do not infer a currency or missing range endpoint, and do not convert task or contract pay into wages. Re-evaluate saved-job formatting and provider lifecycle behavior whenever the persisted representation changes.
