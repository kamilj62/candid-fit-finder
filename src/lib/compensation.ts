import { COMPENSATION_EXTRACTION_REVISION, resolveCompensation, type CompensationDetails, type CompensationDisclosure, type CompensationItem, type CompensationKind, type CompensationPeriod } from "../../supabase/functions/search-jobs/compensation";

export type { CompensationDetails, CompensationDisclosure, CompensationItem, CompensationKind, CompensationPeriod };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export interface CompensationPreference {
  minimum: number | null;
  maximum: number | null;
  currency: string | null;
}

export function readCompensationDetails(value: unknown): CompensationDetails | undefined {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.items) || value.items.length > 20 ||
    !["disclosed", "unpaid", "undisclosed", "unknown"].includes(String(value.disclosure)) || typeof value.conflict !== "boolean") return undefined;
  const items: CompensationItem[] = [];
  for (const item of value.items) {
    if (!isRecord(item) || !["base", "total", "ote", "bonus", "commission", "equity", "contract", "task", "other"].includes(String(item.type)) ||
      !["annual", "monthly", "weekly", "daily", "hourly", "contract", "task", "unknown"].includes(String(item.period)) ||
      !["provider_structured", "third_party_estimate", "description"].includes(String(item.source)) ||
      (item.minimum !== null && (typeof item.minimum !== "number" || !Number.isFinite(item.minimum) || item.minimum < 0 || item.minimum > 1_000_000_000)) ||
      (item.maximum !== null && (typeof item.maximum !== "number" || !Number.isFinite(item.maximum) || item.maximum < 0 || item.maximum > 1_000_000_000)) ||
      (item.minimum === null && item.maximum === null && item.type !== "commission" && item.type !== "equity") || (typeof item.currency !== "string" && item.currency !== null) ||
      (typeof item.currency === "string" && !/^[A-Z]{3}$/.test(item.currency)) || (item.scope !== undefined && (typeof item.scope !== "string" || item.scope.length > 120)) ||
      (item.partTimeSchedule !== undefined && typeof item.partTimeSchedule !== "boolean") || (item.variableHours !== undefined && typeof item.variableHours !== "boolean")) return undefined;
    items.push({ minimum: item.minimum as number | null, maximum: item.maximum as number | null, currency: item.currency as string | null,
      period: item.period as CompensationPeriod, type: item.type as CompensationKind, source: item.source as CompensationItem["source"],
      ...(typeof item.scope === "string" ? { scope: item.scope } : {}),
      ...(item.partTimeSchedule === true ? { partTimeSchedule: true } : {}), ...(item.variableHours === true ? { variableHours: true } : {}) });
  }
  const notes = Array.isArray(value.notes) ? value.notes.slice(0, 8).filter((item): item is string => typeof item === "string" && item.length <= 240) : [];
  return { version: 1, disclosure: value.disclosure as CompensationDisclosure, items, conflict: value.conflict, notes,
    ...(value.extractionRevision === COMPENSATION_EXTRACTION_REVISION ? { extractionRevision: COMPENSATION_EXTRACTION_REVISION } : {}) };
}

export function readProviderSalaryRanges(value: unknown): Parameters<typeof resolveCompensation>[0]["salaryRanges"] {
  if (!Array.isArray(value)) return undefined;
  const numeric = (amount: unknown) => typeof amount === "number" && Number.isFinite(amount) ? amount : null;
  return value.flatMap((item) => {
    if (!isRecord(item) || (typeof item.currency !== "string" && item.currency !== null)) return [];
    return { minimum: numeric(item.minimum), maximum: numeric(item.maximum), currency: item.currency,
      period: typeof item.period === "string" ? item.period : null };
  });
}

export function compensationForDisplay(job: Parameters<typeof resolveCompensation>[0], cached: unknown = job.providerMetadata?.compensationDetails): CompensationDetails {
  const details = readCompensationDetails(cached);
  if (details?.extractionRevision === COMPENSATION_EXTRACTION_REVISION) return details;
  return resolveCompensation({ ...job,
    salaryRanges: job.salaryRanges ?? readProviderSalaryRanges(job.providerMetadata?.salaryRanges),
  });
}

export type CompensationPreferenceResult = "meets preference" | "overlaps preference" | "below preference" | "cannot compare reliably" | "undisclosed";

export function usesHourlyAnnualization(item: CompensationItem | undefined, result: CompensationPreferenceResult | undefined): boolean {
  return Boolean(item?.type === "base" && item.period === "hourly" && !item.partTimeSchedule && !item.variableHours &&
    result && result !== "cannot compare reliably" && result !== "undisclosed");
}

export function compareCompensation(item: CompensationItem | undefined, disclosure: CompensationDisclosure | undefined, preference?: CompensationPreference | null): CompensationPreferenceResult | undefined {
  if (!preference || (preference.minimum === null && preference.maximum === null)) return undefined;
  if (!item) return disclosure === "undisclosed" || disclosure === "unpaid" ? "undisclosed" : "cannot compare reliably";
  // Candidate preferences are entered as salary targets. Total compensation
  // and OTE are not comparable without a separate user-confirmed preference.
  if (item.type !== "base") return "cannot compare reliably";
  if (item.partTimeSchedule || item.variableHours) return "cannot compare reliably";
  if (!item.currency || !preference.currency || item.currency !== preference.currency) return "cannot compare reliably";
  const multiplier = periodMultiplier(item.period);
  if (multiplier === null || (item.minimum === null && item.maximum === null)) return "cannot compare reliably";
  const low = item.minimum === null ? null : item.minimum * multiplier;
  const high = item.maximum === null ? null : item.maximum * multiplier;
  const prefLow = preference.minimum;
  const prefHigh = preference.maximum;
  if (high !== null && prefLow !== null && high < prefLow) return "below preference";
  if (prefHigh !== null && low !== null && low > prefHigh) return "cannot compare reliably";
  if ((prefLow === null || (low !== null && low >= prefLow)) && (prefHigh === null || (high !== null && high <= prefHigh))) return "meets preference";
  if ((prefLow !== null && (high === null || high >= prefLow)) && (prefHigh === null || low === null || low <= prefHigh)) return "overlaps preference";
  return "cannot compare reliably";
}

function periodMultiplier(period: CompensationPeriod): number | null {
  if (period === "annual") return 1;
  if (period === "monthly") return 12;
  if (period === "weekly") return 52;
  // Daily hours vary and should not be guessed.
  if (period === "hourly") return 40 * 52;
  return null;
}

export function formatCompensationItem(item: CompensationItem): string {
  if (item.minimum === null && item.maximum === null) return `${item.type === "commission" ? "Commission-only" : item.type === "equity" ? "Equity-only" : "Compensation"} · amount not stated · ${item.source === "description" ? "extracted from description" : item.source === "third_party_estimate" ? "third-party estimate" : "provider-reported"}`;
  const amount = (value: number) => item.currency && /^[A-Z]{3}$/.test(item.currency)
    ? new Intl.NumberFormat("en-US", { style: "currency", currency: item.currency, minimumFractionDigits: Number.isInteger(value) ? 0 : undefined, maximumFractionDigits: 20 }).format(value)
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: 20 }).format(value);
  let value = item.minimum !== null && item.maximum !== null
    ? item.minimum === item.maximum ? amount(item.minimum) : `${amount(item.minimum)}–${amount(item.maximum)}`
    : item.minimum !== null ? `${amount(item.minimum)}+` : `Up to ${amount(item.maximum!)}`;
  if (!item.currency) value += " · currency not specified";
  const periodLabel: Record<CompensationPeriod, string> = {
    annual: "per year", monthly: "per month", weekly: "per week", daily: "per day", hourly: "per hour",
    contract: "fixed contract", task: "per task", unknown: "pay period not specified",
  };
  value += ` · ${periodLabel[item.period]}`;
  if (item.type === "ote") value += " · on-target earnings, variable";
  else if (item.type === "total") value += " · total compensation";
  else if (item.type !== "base") value += ` · ${item.type}`;
  value += item.source === "provider_structured" ? " · provider-reported"
    : item.source === "third_party_estimate" ? " · third-party estimate" : " · extracted from description";
  if (item.partTimeSchedule) value += " · part-time schedule";
  if (item.variableHours) value += " · hours vary; no annual equivalent inferred";
  if (item.scope) value += ` · ${item.scope}`;
  return value;
}
