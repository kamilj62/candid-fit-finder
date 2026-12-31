import { describe, expect, it } from "vitest";
import { extractDescriptionCompensation, providerMetadataForPersistence, resolveCompensation } from "../supabase/functions/search-jobs/compensation";
import { compareCompensation, compensationForDisplay, formatCompensationItem, readCompensationDetails, usesHourlyAnnualization } from "../src/lib/compensation";

const shopBackDescription = "ShopBack now powers over US$5.5 billion in annual sales and half a million transactions a day. Minimum commitment period of 6 months, full-time.";

describe("compensation extraction", () => {
  it("does not extract ShopBack's annual sales or commitment period as intern pay", () => {
    expect(extractDescriptionCompensation(shopBackDescription, "Software Engineer Intern"))
      .toMatchObject({ items: [], disclosure: "unknown" });
  });

  it.each([
    "The business processes USD 27 million per year in sales.",
    "We have 6 years of experience and process 25 transactions per day.",
    "The salary review takes place after 6 months.",
    "The pay rate is confidential. Expect to handle 25 requests per hour.",
    "The company paid USD 250,000 per month for office space.",
    "The salary bands run from USD 90,000 to CAD 115,000 per year.",
    "Base salary is USD 90–125k per year.",
    "Base salary is USD 85 000 per year.",
    "Base salary is USD 90,000 - -USD 120,000 per year.",
  ])("does not turn unrelated or inconsistent figures into compensation (%s)", (description) => {
    expect(extractDescriptionCompensation(description).items).toEqual([]);
  });

  it("keeps cents, actual low rates, and valid ranges next to unrelated business figures", () => {
    const items = extractDescriptionCompensation(
      "ShopBack powers over US$5.5 billion in annual sales, but base pay is SGD 1,200-1,800 per month. Contributors receive USD 6.50 per task.",
    ).items;
    expect(items).toEqual([
      expect.objectContaining({ minimum: 1_200, maximum: 1_800, currency: "SGD", period: "monthly", source: "description" }),
      expect.objectContaining({ minimum: 6.5, maximum: 6.5, currency: "USD", period: "task", source: "description" }),
    ]);
    expect(formatCompensationItem(items[1])).toBe("$6.50 · per task · task · extracted from description");
  });

  it("does not borrow currency from a location or cadence from a neighboring statement", () => {
    const items = extractDescriptionCompensation("For candidates in the USA, salary is $75,000–$95,000 plus an annual bonus of $5,000.").items;
    expect(items).toEqual([
      expect.objectContaining({ minimum: 75_000, maximum: 95_000, currency: null, period: "unknown", type: "base" }),
      expect.objectContaining({ minimum: 5_000, maximum: 5_000, currency: null, period: "annual", type: "bonus" }),
    ]);
  });

  it("revalidates old description amounts while preserving structured provider pay and attribution", () => {
    const stale = { version: 1, disclosure: "disclosed", conflict: false, notes: [], items: [
      { minimum: 5.5, maximum: 5.5, currency: "USD", period: "annual", type: "other", source: "description" },
    ] };
    const job = { title: "Software Engineer Intern", description: shopBackDescription, salaryMin: null, salaryMax: null };
    expect(readCompensationDetails(stale)?.version).toBe(1);
    expect(compensationForDisplay(job, stale)).toMatchObject({ version: 1, extractionRevision: 2, disclosure: "unknown", items: [] });
    expect(compensationForDisplay({ ...job, salaryMin: 1_200, salaryMax: 1_800, salaryCurrency: "SGD", salaryPeriod: "monthly" }, stale).items)
      .toEqual([expect.objectContaining({ minimum: 1_200, maximum: 1_800, currency: "SGD", period: "monthly", source: "provider_structured" })]);
  });

  it("preserves multiple currency-bearing ranges connected to an explicit salary heading", () => {
    const result = extractDescriptionCompensation("Salary range:\nUSD 90,000–110,000 for California and USD 75,000–95,000 annually for other locations.");
    expect(result.items).toEqual([
      expect.objectContaining({ minimum: 90_000, maximum: 110_000, currency: "USD", period: "unknown" }),
      expect.objectContaining({ minimum: 75_000, maximum: 95_000, currency: "USD", period: "annual" }),
    ]);
  });

  it("extracts annual base ranges and keeps an explicitly separate signing bonus", () => {
    const result = extractDescriptionCompensation("Base salary is USD 100,000–USD 125,000 per year plus a signing bonus of USD 5,000.");
    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ minimum: 100000, maximum: 125000, currency: "USD", period: "annual", type: "base" }),
      expect.objectContaining({ minimum: 5000, maximum: 5000, currency: "USD", type: "bonus" }),
    ]));
  });

  it("supports multiple periods, single-sided bounds, and unambiguous currencies", () => {
    expect(extractDescriptionCompensation("Hourly pay is USD 45–USD 62 per hour.").items[0]).toMatchObject({ minimum: 45, maximum: 62, currency: "USD", period: "hourly" });
    expect(extractDescriptionCompensation("Starting base salary is EUR 72,000 annually.").items[0]).toMatchObject({ minimum: 72000, maximum: null, currency: "EUR", period: "annual" });
    expect(extractDescriptionCompensation("Salary up to GBP 55,000 per year.").items[0]).toMatchObject({ minimum: null, maximum: 55000, currency: "GBP" });
    expect(extractDescriptionCompensation("Compensation range: $80,000–$95,000.").items[0].currency).toBeNull();
  });

  it("distinguishes fixed contract, variable task compensation, commission and equity", () => {
    expect(extractDescriptionCompensation("Fixed contract fee of USD 18,000 for the engagement.").items[0]).toMatchObject({ type: "contract", period: "contract" });
    expect(extractDescriptionCompensation("USD 250 per completed task; volume varies.").items[0]).toMatchObject({ type: "task", period: "task" });
    expect(extractDescriptionCompensation("Commission-only role; earnings depend on sales.").items[0]).toMatchObject({ type: "commission", minimum: null, maximum: null });
    expect(extractDescriptionCompensation("Equity-only compensation; no cash salary is stated.").items[0]).toMatchObject({ type: "equity" });
  });

  it("does not turn funding, revenue, equipment budgets, benefits, or signing bonuses into base salary", () => {
    for (const description of [
      "The company raised USD 20 million in funding.",
      "Annual revenue exceeded USD 8 million.",
      "A USD 1,500 equipment budget is available.",
      "Benefits include USD 2,000 in annual wellness reimbursement.",
    ]) expect(extractDescriptionCompensation(description).items).toHaveLength(0);
    expect(extractDescriptionCompensation("One-time signing bonus of USD 7,000.").items[0]).toMatchObject({ type: "bonus" });
    expect(extractDescriptionCompensation("Five years of experience are required. Base salary is USD 120,000 annually with 15% bonus.").items).toEqual(expect.arrayContaining([
      expect.objectContaining({ minimum: 120000, type: "base" }),
    ]));
    expect(extractDescriptionCompensation("Five years of experience are required. Base salary is USD 120,000 annually with 15% bonus.").items.some((item) => item.minimum === 5 || item.minimum === 15)).toBe(false);
  });

  it("labels unpaid and undisclosed statements without representing them as zero", () => {
    expect(extractDescriptionCompensation("This is an unpaid internship; no stipend is provided.").disclosure).toBe("unpaid");
    expect(extractDescriptionCompensation("Compensation is not disclosed by the employer.").disclosure).toBe("undisclosed");
  });

  it("marks incomplete salary ranges as uncertain instead of filling missing boundaries", () => {
    expect(extractDescriptionCompensation("Base salary range: USD 90,000–").items).toHaveLength(0);
  });

  it("keeps structured provider values and description conflicts separately", () => {
    const resolved = resolveCompensation({ description: "Base salary is USD 120,000–USD 140,000 annually.", salaryMin: 90000, salaryMax: 110000, salaryCurrency: "USD", salaryPeriod: "annual" });
    expect(resolved.items[0]).toMatchObject({ minimum: 90000, maximum: 110000, source: "provider_structured" });
    expect(resolved.items).toContainEqual(expect.objectContaining({ minimum: 120000, maximum: 140000, source: "description" }));
    expect(resolved.conflict).toBe(true);
  });

  it("uses description detail to supplement an incomplete provider period without replacing provider data", () => {
    const resolved = resolveCompensation({ description: "Base pay is USD 75,000–95,000 annually.", salaryMin: 75_000, salaryMax: 95_000, salaryCurrency: "USD", salaryPeriod: null });
    expect(resolved.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ minimum: 75_000, maximum: 95_000, period: "unknown", source: "provider_structured" }),
      expect.objectContaining({ minimum: 75_000, maximum: 95_000, period: "annual", source: "description" }),
    ]));
    expect(resolved.conflict).toBe(false);
  });

  it("flags same-number structured and descriptive values with contradictory periods", () => {
    const resolved = resolveCompensation({ description: "Base pay is USD 40,000 annually.", salaryMin: 40_000, salaryMax: 40_000, salaryCurrency: "USD", salaryPeriod: "hour" });
    expect(resolved.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ minimum: 40_000, period: "hourly", source: "provider_structured" }),
      expect.objectContaining({ minimum: 40_000, period: "annual", source: "description" }),
    ]));
    expect(resolved.conflict).toBe(true);
  });

  it("keeps derived Himalayas compensation out of persisted provider metadata", () => {
    const details = resolveCompensation({ description: "Base pay is USD 80,000–100,000 annually.", salaryMin: null, salaryMax: null, salaryCurrency: null, salaryPeriod: null });
    expect(providerMetadataForPersistence("himalayas", undefined, details)).toEqual({});
    expect(providerMetadataForPersistence("himalayas", { compensationDetails: details, stableProviderFlag: true }, details)).toEqual({});
    expect(providerMetadataForPersistence("jobicy", undefined, details)?.compensationDetails).toEqual(details);
  });

  it("labels third-party predicted values without calling them employer guarantees", () => {
    const resolved = resolveCompensation({ description: "", salaryMin: 80000, salaryMax: 100000, salaryCurrency: "USD", salaryPeriod: "annual", providerMetadata: { salaryIsPredicted: true } });
    expect(resolved.items[0].source).toBe("third_party_estimate");
    expect(formatCompensationItem(resolved.items[0])).toContain("third-party estimate");
    const persisted = readCompensationDetails({ version: 1, disclosure: "disclosed", items: [resolved.items[0]], conflict: false, notes: [] });
    expect(persisted?.items[0].source).toBe("third_party_estimate");
    expect(formatCompensationItem(persisted!.items[0])).toContain("third-party estimate");
  });

  it("deduplicates matching provider and description values", () => {
    const resolved = resolveCompensation({ description: "Base salary is USD 100,000–USD 120,000 per year.", salaryMin: 100000, salaryMax: 120000, salaryCurrency: "USD", salaryPeriod: "annual" });
    expect(resolved.items).toHaveLength(1);
    expect(resolved.items[0].source).toBe("provider_structured");
    expect(resolved.conflict).toBe(false);
  });

  it("compares only compatible, disclosed compensation with annual preferences", () => {
    const preference = { minimum: 90000, maximum: 150000, currency: "USD" };
    expect(compareCompensation({ minimum: 100000, maximum: 120000, currency: "USD", period: "annual", type: "base", source: "description" }, "disclosed", preference)).toBe("meets preference");
    expect(compareCompensation({ minimum: 40, maximum: 50, currency: "USD", period: "hourly", type: "base", source: "description" }, "disclosed", preference)).toBe("overlaps preference");
    expect(compareCompensation({ minimum: 40, maximum: 43, currency: "USD", period: "hourly", type: "base", source: "description" }, "disclosed", preference)).toBe("below preference");
    expect(compareCompensation({ minimum: 100, maximum: 120, currency: "EUR", period: "annual", type: "base", source: "description" }, "disclosed", preference)).toBe("cannot compare reliably");
    expect(compareCompensation(undefined, "undisclosed", preference)).toBe("undisclosed");
    expect(compareCompensation({ minimum: 300, maximum: 300, currency: "USD", period: "task", type: "task", source: "description" }, "disclosed", preference)).toBe("cannot compare reliably");
    expect(compareCompensation({ minimum: 100_000, maximum: 120_000, currency: "USD", period: "annual", type: "base", source: "description" }, "disclosed", { minimum: 90_000, maximum: 150_000, currency: "" })).toBe("cannot compare reliably");
    expect(compareCompensation({ minimum: null, maximum: 80_000, currency: "USD", period: "annual", type: "base", source: "description" }, "disclosed", preference)).toBe("below preference");
    expect(compareCompensation({ minimum: 120_000, maximum: 150_000, currency: "USD", period: "annual", type: "base", source: "description" }, "disclosed", { minimum: 90_000, maximum: null, currency: "USD" })).toBe("meets preference");
    expect(compareCompensation({ minimum: 100_000, maximum: 120_000, currency: "USD", period: "annual", type: "base", source: "description" }, "disclosed", { minimum: 110_000, maximum: 130_000, currency: "USD" })).toBe("overlaps preference");
    expect(compareCompensation({ minimum: 100_000, maximum: 120_000, currency: "USD", period: "annual", type: "total", source: "description" }, "disclosed", preference)).toBe("cannot compare reliably");
    expect(compareCompensation({ minimum: 40, maximum: 50, currency: "USD", period: "hourly", type: "base", source: "description", partTimeSchedule: true }, "disclosed", preference)).toBe("cannot compare reliably");
    expect(compareCompensation({ minimum: 40, maximum: 50, currency: "USD", period: "hourly", type: "base", source: "description", variableHours: true }, "disclosed", preference)).toBe("cannot compare reliably");
    expect(usesHourlyAnnualization({ minimum: 40, maximum: 50, currency: "USD", period: "hourly", type: "base", source: "description", partTimeSchedule: true }, "overlaps preference")).toBe(false);
    expect(usesHourlyAnnualization({ minimum: 40, maximum: 50, currency: "USD", period: "hourly", type: "base", source: "description" }, "overlaps preference")).toBe(true);
  });

  it("uses European separators, keeps local scope, rejects reversed bounds, and preserves part-time context", () => {
    expect(extractDescriptionCompensation("Jahresgrundgehalt: €45.000–€60.000 brutto pro Jahr.").items[0]).toMatchObject({ minimum: 45_000, maximum: 60_000, currency: "EUR", period: "annual" });
    expect(extractDescriptionCompensation("The hourly rate is €24,50–€31,75 per hour.").items[0]).toMatchObject({ minimum: 24.5, maximum: 31.75, currency: "EUR", period: "hourly" });
    expect(extractDescriptionCompensation("Vergütung: EUR 3.500,00–4.250,00 pro Monat.").items[0]).toMatchObject({ minimum: 3500, maximum: 4250, currency: "EUR", period: "monthly" });
    expect(extractDescriptionCompensation("Salary range: USD 140,000–USD 100,000 per year.")).toMatchObject({ items: [], disclosure: "unknown" });
    const partTime = extractDescriptionCompensation("Part-time schedule of 20 hours per week. Hourly pay is USD 32–40 per hour.").items[0];
    expect(partTime).toMatchObject({ minimum: 32, maximum: 40, partTimeSchedule: true });
    expect(formatCompensationItem(partTime)).toContain("part-time schedule");
  });

  it("does not read another role's salary or expense reimbursement as this role's compensation", () => {
    expect(extractDescriptionCompensation("The salary table is for the Data Analyst opening: USD 75,000–90,000.", "Senior Platform Engineer").items).toHaveLength(0);
    expect(extractDescriptionCompensation("Unpaid internship; necessary travel expenses may be reimbursed up to USD 600.").disclosure).toBe("unpaid");
    expect(extractDescriptionCompensation("This is not an unpaid role; compensation has not been provided yet.").disclosure).toBe("undisclosed");
  });

  it("keeps schedule quantities separate from pay and marks variable hourly schedules", () => {
    const result = extractDescriptionCompensation("Hourly pay: USD 38–52. This temporary part-time assignment has variable hours, generally 10–24 per week.");
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ minimum: 38, maximum: 52, period: "hourly", partTimeSchedule: true, variableHours: true });
    expect(compareCompensation(result.items[0], result.disclosure, { minimum: 60_000, maximum: null, currency: "USD" })).toBe("cannot compare reliably");
  });

  it("recognizes accepted-task and completed-review pay as task compensation", () => {
    expect(extractDescriptionCompensation("Contributors receive USD 180 per accepted task; volume is not guaranteed.").items[0])
      .toMatchObject({ minimum: 180, maximum: 180, period: "task", type: "task" });
    expect(extractDescriptionCompensation("Pay is USD 12 for each completed review, plus a variable USD 3 per accepted review.").items)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ minimum: 12, type: "task", period: "task" }),
        expect.objectContaining({ minimum: 3, type: "task", period: "task" }),
      ]));
  });

  it("recognizes fixed project contracts without annualizing their totals", () => {
    expect(extractDescriptionCompensation("A 12-month project contract pays a fixed USD 96,000 engagement fee.").items[0])
      .toMatchObject({ minimum: 96_000, maximum: 96_000, period: "contract", type: "contract" });
    expect(compareCompensation({ minimum: 96_000, maximum: 96_000, currency: "USD", period: "contract", type: "contract", source: "description" }, "disclosed", { minimum: 80_000, maximum: null, currency: "USD" }))
      .toBe("cannot compare reliably");
  });

  it("does not inherit annual cadence from base salary for a separate discretionary bonus", () => {
    const items = extractDescriptionCompensation("Base salary of USD 110,000–140,000 annually, plus a discretionary bonus of up to USD 20,000.").items;
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ minimum: 110_000, maximum: 140_000, period: "annual", type: "base" }),
      expect.objectContaining({ minimum: null, maximum: 20_000, period: "unknown", type: "bonus" }),
    ]));
  });

  it("does not invent scope for generic prose and preserves location-specific range context", () => {
    expect(extractDescriptionCompensation("Monthly compensation: EUR 4,000–5,500 per month.").items[0].scope).toBeUndefined();
    const ranges = extractDescriptionCompensation("In Boston, base salary is USD 130,000–155,000 per year. In Austin, the range is USD 115,000–140,000 per year.").items;
    expect(ranges).toEqual(expect.arrayContaining([
      expect.objectContaining({ minimum: 130_000, scope: "Boston", type: "base" }),
      expect.objectContaining({ minimum: 115_000, scope: "Austin", type: "base" }),
    ]));
  });

  it("does not classify an unspecified potential earnings ceiling as base salary", () => {
    const item = extractDescriptionCompensation("Potential earnings up to USD 150,000, entirely dependent on sales results; no base salary is guaranteed.").items[0];
    expect(item).toMatchObject({ minimum: null, maximum: 150_000, period: "unknown", type: "other" });
  });

  it("marks annualization assumptions when formatting is hourly and bounds response metadata", () => {
    const item = { minimum: 55, maximum: 70, currency: "USD", period: "hourly" as const, type: "base" as const, source: "description" as const };
    expect(formatCompensationItem(item)).toContain("per hour");
    expect(readCompensationDetails({ version: 1, disclosure: "disclosed", items: [item], conflict: false, notes: [] })?.items).toHaveLength(1);
    expect(readCompensationDetails({ version: 1, disclosure: "disclosed", items: Array(21).fill(item), conflict: false, notes: [] })).toBeUndefined();
  });
});
