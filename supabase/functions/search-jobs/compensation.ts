import type { NormalizedJobRecord } from "./providers/types.ts";

export type CompensationPeriod = "annual" | "monthly" | "weekly" | "daily" | "hourly" | "contract" | "task" | "unknown";
export type CompensationKind = "base" | "total" | "ote" | "bonus" | "commission" | "equity" | "contract" | "task" | "other";
export type CompensationDisclosure = "disclosed" | "unpaid" | "undisclosed" | "unknown";
export const COMPENSATION_EXTRACTION_REVISION = 2;

export interface CompensationItem {
  minimum: number | null;
  maximum: number | null;
  currency: string | null;
  period: CompensationPeriod;
  type: CompensationKind;
  source: "provider_structured" | "third_party_estimate" | "description";
  scope?: string;
  partTimeSchedule?: boolean;
  variableHours?: boolean;
}

export interface CompensationDetails {
  version: 1;
  extractionRevision?: typeof COMPENSATION_EXTRACTION_REVISION;
  disclosure: CompensationDisclosure;
  items: CompensationItem[];
  conflict: boolean;
  notes: string[];
}

export function providerMetadataForPersistence(provider: string, providerMetadata: Record<string, unknown> | undefined, details: CompensationDetails): Record<string, unknown> | undefined {
  // Himalayas descriptions have a deletion requirement. Its derived details are
  // returned to the current search only, not copied into persisted provider data.
  if (provider === "himalayas") return {};
  const proposed = { ...(providerMetadata ?? {}), compensationDetails: details };
  return new TextEncoder().encode(JSON.stringify(proposed)).byteLength <= 7_500 ? proposed : providerMetadata;
}

const MAX_DESCRIPTION_CHARS = 30_000;
const MAX_ITEMS = 20;
const CURRENCY_CODES = "USD|CAD|AUD|NZD|EUR|GBP|JPY|CNY|INR|CHF|SEK|NOK|DKK|SGD|HKD|MXN|BRL|ZAR|PLN|CZK|AED";
const AMOUNT_TOKEN = new RegExp(`(?:(?<before>${CURRENCY_CODES})\\b\\s*)?(?<symbol>US\\$|CA\\$|A\\$|NZ\\$|C\\$|SG?\\$|HK\\$|€|£|₹|¥|\\$)?\\s*(?<amount>\\d{1,3}(?:[.,]\\d{3})+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?)(?<scale>\\s*(?:k|m|million|thousand)\\b)?(?:\\s*(?<after>${CURRENCY_CODES})\\b)?`, "gi");
const PAY_LABEL = /\b(?:(?:annual|yearly|monthly|weekly|daily|hourly|fixed)\s+)?(?:salary|compensation|total comp|remuneration|wages?|stipend|pay\s+(?:range|rate|band)|base band|pay|(?:hourly|daily|day|contractor)\s+rate|(?:potential|on[- ]target)\s+earnings|ote|bonus|commission|equity|(?:(?:fixed|contract|project|engagement|task|review)\s+)+fee|task\s+(?:rate|payment)|(?:jahres)?(?:grund)?gehalt|vergütung)(?:[\s:=()]+(?:range|band|starts?|starting|at|is|of|from|between|to|up|minimum|maximum|no|more|less|than|capped|expected|estimated|will|be|gross|net|annual|annually|monthly|weekly|daily|hourly|per|year|annum|month|week|day|hour|for this (?:role|position|job)))*[\s:=()]*$/i;
const PAY_UNIT_SUFFIX = /^\s*(?:\(\s*)?(?:(?:gross|brutto)\s+)?((?:per\s+|\/\s*|an?\s+)(?:hour|day|week|month|year|annum)|pro\s+(?:jahr|monat)|annually|yearly|monthly|weekly|daily|hourly|p\.a\.|(?:per|for each|each)\s+(?:(?:accepted|completed)\s+)?(?:task|review|item))(?=[\s.,;:)]|$)/i;
const NON_PAY_SUFFIX = /^\s*(?:[-–]\s*)?(?:thousand|million|billion|trillion|b|bn|tn|hours?|hrs?|days?|weeks?|months?|years?|transactions?|sales|customers?|users?|members?|employees?|partners?|requests?|shares?|points?|(?:in|of|worth of)\s+(?:(?:annual|total|gross|net|company)\s+)*(?:sales|transactions?|revenue|funding|financing|cashback|reimbursements?|expenses?)|(?:equipment|travel|office|marketing)\s+budget|(?:for|towards?|to cover)\s+(?:(?:the|your)\s+)?(?:equipment|travel|office space|application fees?|background checks?))\b/i;
const PAYMENT_ACTION = /\b(?:you|contributors?|interns?|employees?|candidates?|we|(?:this|the)\s+(?:role|position|job)|(?:project|engagement)\s+contract)\s+(?:(?:will|can|are|be|typically)\s+)*(?:paid|pays?|receives?|earns?)\s+(?:(?:a|an|fixed|gross|up to|at least)\s+)*$/i;
const PAY_KIND_SUFFIX = /^\s*(?:(?:annual|yearly|monthly|weekly|daily|hourly|fixed|signing|base)\s+)*(?:salary|wages?|stipend|bonus|commission|(?:engagement|contract|project|task|review)\s+fee)\b/i;

interface AmountToken { start: number; end: number; value: number; currency: string | null; explicitCurrency: boolean; scaled: boolean }

export function extractDescriptionCompensation(description: string, jobTitle?: string): { items: CompensationItem[]; disclosure: CompensationDisclosure; notes: string[] } {
  const text = description.slice(0, MAX_DESCRIPTION_CHARS);
  const notes = description.length > MAX_DESCRIPTION_CHARS ? ["Description compensation review was bounded; later text was not evaluated."] : [];
  const unpaidClaim = /\b(?:unpaid|without pay|no wages|no stipend|volunteer position)\b/i.test(text) &&
    /\b(?:internship|position|role|work|compensation|wages|pay)\b/i.test(text) && !/\bnot\s+(?:an?\s+)?unpaid\b/i.test(text);
  if (unpaidClaim) {
    return { items: [], disclosure: "unpaid", notes };
  }
  const explicitUndisclosed = /\b(?:compensation|salary|pay)\s+(?:is\s+)?(?:not disclosed|undisclosed|not provided|not specified|has not been provided)\b|\b(?:salary|compensation) details (?:are|were) not (?:listed|provided|disclosed)\b|\b(?:has|have) not provided (?:a|any) (?:salary|compensation|pay) (?:figure|information|details)\b|\bno (?:salary|compensation|pay) information (?:was|is) published\b/i.test(text);
  const items: CompensationItem[] = [];
  const sentences = text.replace(/(\b(?:salary|compensation|wages?|pay|stipend)(?:\s+(?:range|band|rate))?\s*:)\s*\n\s*(?=[^\n])/gi, "$1 ")
    .split(/(?<=[.!?])\s+|\n+/).slice(0, 500);
  let previousSentenceCompensationType: CompensationKind | undefined;
  for (const sentence of sentences) {
    const precedingType = previousSentenceCompensationType;
    previousSentenceCompensationType = undefined;
    if (refersToDifferentRole(sentence, jobTitle)) continue;
    const itemsBeforeSentence = items.length;
    const tokens: AmountToken[] = [];
    AMOUNT_TOKEN.lastIndex = 0;
    for (const match of sentence.matchAll(AMOUNT_TOKEN)) {
      const groups = match.groups ?? {};
      const tokenEnd = (match.index ?? 0) + match[0].length;
      if (/^\s*%/.test(sentence.slice(tokenEnd, tokenEnd + 2))) continue;
      const before = groups.before?.toUpperCase();
      const after = groups.after?.toUpperCase();
      const symbol = symbolCurrency(groups.symbol);
      const currencies = new Set([before, after, symbol].filter(Boolean));
      if (currencies.size > 1) continue;
      const currency = before || after || symbol;
      let value = parseAmount(groups.amount ?? "", currency, sentence);
      const scale = groups.scale?.trim().toLowerCase();
      if (value === null) continue;
      if (scale === "k" || scale === "thousand") value *= 1_000;
      if (scale === "m" || scale === "million") value *= 1_000_000;
      if (!Number.isFinite(value) || value < 0 || value > 1_000_000_000) continue;
      const start = match.index ?? 0;
      const malformedNegative = /[-−]\s*$/.test(sentence.slice(Math.max(0, start - 8), start));
      if (malformedNegative && !(tokens.length && /^\s*-\s*$/.test(sentence.slice(tokens.at(-1)!.end, start)))) continue;
      tokens.push({ start, end: start + match[0].length, value, currency, explicitCurrency: Boolean(before || after || groups.symbol), scaled: Boolean(scale) });
    }
    if (!tokens.length) {
      if (/\bcommission(?:-only|\s+only)\b/i.test(sentence)) items.push({ minimum: null, maximum: null, currency: null, period: "unknown", type: "commission", source: "description" });
      if (/\b(?:equity(?:-only|\s+only)|stock options only|shares only|consists? only of equity)\b/i.test(sentence)) items.push({ minimum: null, maximum: null, currency: null, period: "unknown", type: "equity", source: "description" });
      if (items.length === itemsBeforeSentence && /\bcommission\b/i.test(sentence) && /\b\d+(?:[.,]\d+)?\s*%/.test(sentence)) items.push({ minimum: null, maximum: null, currency: null, period: "unknown", type: "commission", source: "description" });
      continue;
    }
    let previousRangeEnd: number | undefined;
    for (let index = 0; index < tokens.length; index++) {
      const current = tokens[index];
      const next = tokens[index + 1];
      if (isScheduleHours(sentence, current.start, current.end)) continue;
      const localBefore = sentence.slice(Math.max(0, current.start - 65), current.start);
      const localAfter = sentence.slice(current.end, Math.min(sentence.length, current.end + 45));
      const type = classifyTypeAround(sentence, current.start);
      if (type === "other" && /\b(?:benefits?|reimbursements?|equipment|travel allowances?)\b/i.test(`${localBefore} ${localAfter}`)) continue;
      const precedingScope = sentence.slice(Math.max(0, current.start - 100), current.start);
      const scope = locationScopeBefore(precedingScope);
      if (next) {
        const gap = sentence.slice(current.end, next.start).replace(new RegExp(`\\b(?:${CURRENCY_CODES})\\b`, "gi"), " ").replace(/[€£₹¥$]/g, " ").trim();
        const rangeWord = /^(?:-|–|—|to|through|until)$/i.test(gap) || /^(?:\s*(?:-|–|—)\s*|\s+to\s+|\s+through\s+)$/.test(sentence.slice(current.end, next.start)) ||
          /^(?:and\s+(?:(?:tops?|caps?)\s+out\s+at|up\s+to|no\s+more\s+than|a\s+maximum\s+of)|to\s+up\s+to)$/i.test(gap) ||
          /^and$/i.test(gap) && /\b(?:between|range|band|from|starts?\s+at|minimum\s+of)\b/i.test(sentence.slice(Math.max(0, current.start - 70), current.start));
        if (rangeWord) {
          const previousItem = items.length > itemsBeforeSentence ? items[items.length - 1] : undefined;
          const explicitCurrency = current.explicitCurrency || next.explicitCurrency;
          const repeatedRangeLabel = /(?:^|;)\s*(?:In [A-Z][A-Za-z .'-]{1,35},\s*)?the range\s+(?:is\s*)?$/i.test(sentence.slice(0, current.start));
          const joinedRange = previousRangeEnd !== undefined && /^(?:\s+(?:in|for) [A-Z][\w .'-]{1,35})?\s*(?:[,;]\s*(?:and\s+)?|\band\s+)(?:(?:in|for) [A-Z][\w .'-]{1,35},\s*)?$/i
            .test(sentence.slice(previousRangeEnd, current.start));
          const contextualType = explicitCurrency && (repeatedRangeLabel || joinedRange)
            ? previousItem?.type ?? precedingType : undefined;
          const ambiguousScale = current.scaled !== next.scaled && (current.scaled ? next.value : current.value) < 1_000;
          if (isNonPayAmount(sentence, current.end) || isNonPayAmount(sentence, next.end) ||
            isScheduleHours(sentence, next.start, next.end) || ambiguousScale ||
            (current.currency && next.currency && current.currency !== next.currency) ||
            (!contextualType && !hasPayEvidence(sentence, current.start, next.end, explicitCurrency))) {
            index++;
            continue;
          }
          const nextType = classifyTypeAround(sentence, next.start);
          if (/(?:-|–|—|\bto\b|\bthrough\b)\s*$/.test(sentence.slice(next.end))) {
            index++;
            continue;
          }
          const afterRange = sentence.slice(next.end, tokens[index + 2]?.start ?? sentence.length);
          const locationScope = /\bother locations\b/i.test(sentence.slice(Math.max(0, current.start - 60), next.end)) ? "other locations" :
            /\b(?:[Ii][Nn])\s+([A-Z][A-Za-z .'-]{1,35}?)(?:\s+(?:and|the|salary|base|range|band|is)\b|,|;|$)/.exec(afterRange)?.[1]?.trim() ??
            /\bfor\s+((?:US|U\.S\.|United States|California|New York(?: City)?|Massachusetts|Texas|Washington|Ontario|British Columbia|Australia|Canada|Europe|EMEA|APAC)(?:\s+locations?)?)\b/i.exec(afterRange)?.[1] ??
            (/\bother locations\b/i.test(afterRange) ? "other locations" : undefined);
          const rangePeriod = periodAround(sentence, current.start, next.end);
          if (current.value > next.value) {
            notes.push("A reversed compensation range was ignored because its bounds are inconsistent.");
            index++;
            continue;
          }
          const scopeValue = index > 0 && locationScope ? locationScope : scope ?? locationScope;
          const resolvedScope = scopeValue ? cleanScope(scopeValue) : scope ? cleanScope(scope) : undefined;
          const itemType = nextType === type ? type : type === "other" ? nextType : type;
          const hours = scheduleFlags(sentence, current.start, next.end, text);
          items.push({ minimum: current.value, maximum: next.value, currency: current.currency ?? next.currency, period: rangePeriod, type: contextualType ?? itemType, source: "description", ...(resolvedScope ? { scope: resolvedScope } : {}), ...hours });
          previousRangeEnd = next.end;
          index++;
          continue;
        }
      }
      if (isNonPayAmount(sentence, current.end) || !hasPayEvidence(sentence, current.start, current.end, current.explicitCurrency)) continue;
      const beforeText = sentence.slice(Math.max(0, current.start - 90), current.start).toLowerCase();
      const afterText = sentence.slice(current.end, Math.min(sentence.length, current.end + 35)).toLowerCase();
      const period = periodAround(sentence, current.start, current.end);
      const cleanBefore = beforeText.replace(new RegExp(`\\b(?:${CURRENCY_CODES})\\b`, "gi"), " ").replace(/[€£₹¥$]/g, " ");
      if (/[-–—]\s*$/.test(afterText) || /\bto\s*$/.test(afterText)) continue;
      if (/^\s*(?:-|–|—|to\b)\s*[-−]?\s*(?:(?:USD|CAD|AUD|NZD|EUR|GBP|JPY|CNY|INR|CHF|SEK|NOK|DKK|SGD|HKD|MXN|BRL|ZAR|PLN|CZK|AED|US\$|CA\$|A\$|NZ\$|C\$|SG?\$|HK\$|€|£|₹|¥|\$)\s*)?\d/i.test(afterText)) {
        notes.push("A compensation range with an invalid or unsupported bound was ignored.");
        continue;
      }
      const minimumOnly = /\b(?:starting(?: base salary| salary| compensation| pay)?(?: is| at)?|starts? at|at least|minimum(?: of)?|from)\s*$/.test(cleanBefore);
      const maximumOnly = /\b(?:up to|maximum(?: of)?|no more than|capped at|caps? at|upper limit(?: for [a-z ]+)?(?: is)?)\s*$/.test(cleanBefore);
      if (minimumOnly) items.push({ minimum: current.value, maximum: null, currency: current.currency, period, type, source: "description", ...(scope ? { scope: cleanScope(scope) } : {}), ...scheduleFlags(sentence, current.start, current.end, text) });
      else if (maximumOnly) items.push({ minimum: null, maximum: current.value, currency: current.currency, period, type, source: "description", ...(scope ? { scope: cleanScope(scope) } : {}), ...scheduleFlags(sentence, current.start, current.end, text) });
      else {
        items.push({ minimum: current.value, maximum: current.value, currency: current.currency, period, type, source: "description", ...(scope ? { scope: cleanScope(scope) } : {}), ...scheduleFlags(sentence, current.start, current.end, text) });
      }
    }
    if (items.length === itemsBeforeSentence && /\bcommission\b/i.test(sentence) && /\b\d+(?:[.,]\d+)?\s*%/.test(sentence)) {
      items.push({ minimum: null, maximum: null, currency: null, period: "unknown", type: "commission", source: "description" });
    }
    if (items.length === itemsBeforeSentence && /\b(?:equity|stock options|shares)\b/i.test(sentence) && /\b(?:only|exclusively|consists? of)\b/i.test(sentence)) {
      items.push({ minimum: null, maximum: null, currency: null, period: "unknown", type: "equity", source: "description" });
    }
    previousSentenceCompensationType = items.length > itemsBeforeSentence ? items.at(-1)?.type : undefined;
  }
  const bounded = uniqueItems(items).slice(0, MAX_ITEMS);
  if (/\bdepending on experience\b/i.test(text) && bounded.length) notes.push("The employer states that this range varies by experience; it is not a guaranteed offer.");
  return { items: bounded, disclosure: bounded.length ? "disclosed" : explicitUndisclosed ? "undisclosed" : "unknown", notes };
}

export function resolveCompensation(job: Pick<NormalizedJobRecord, "salaryMin" | "salaryMax" | "salaryCurrency" | "salaryPeriod" | "salaryRanges" | "description" | "providerMetadata"> & { title?: string; descriptionCompleteness?: string; descriptionTruncated?: boolean }): CompensationDetails {
  const structured: CompensationItem[] = (job.salaryRanges?.length ? job.salaryRanges :
    job.salaryMin !== null || job.salaryMax !== null ? [{ minimum: job.salaryMin, maximum: job.salaryMax, currency: job.salaryCurrency ?? null, period: job.salaryPeriod ?? null }] : [])
    .flatMap((range) => {
      const minimum = typeof range.minimum === "number" && Number.isFinite(range.minimum) && range.minimum >= 0 && range.minimum <= 1_000_000_000 ? range.minimum : null;
      const maximum = typeof range.maximum === "number" && Number.isFinite(range.maximum) && range.maximum >= 0 && range.maximum <= 1_000_000_000 ? range.maximum : null;
      if (minimum !== null && maximum !== null && minimum > maximum) return [];
      if (minimum === null && maximum === null) return [];
      const estimated = job.providerMetadata?.salaryIsPredicted === true;
      return [{ minimum, maximum, currency: validCurrency(range.currency), period: periodFrom(String(range.period ?? "")), type: "base" as const,
        source: estimated ? "third_party_estimate" as const : "provider_structured" as const }];
    }).slice(0, MAX_ITEMS);
  const extracted = extractDescriptionCompensation(job.description, job.title);
  const descItems = extracted.items.filter((item) => !structured.some((authoritative) => sameItem(authoritative, item)));
  const conflict = structured.some((authoritative) => descItems.some((described) => {
    if (authoritative.type !== described.type) return false;
    const knownPeriodMismatch = authoritative.period !== "unknown" && described.period !== "unknown" && authoritative.period !== described.period;
    const compatiblePeriodAmountsDiffer = (authoritative.period === described.period || authoritative.period === "unknown" || described.period === "unknown") &&
      (authoritative.minimum !== described.minimum || authoritative.maximum !== described.maximum);
    return knownPeriodMismatch || compatiblePeriodAmountsDiffer;
  }));
  const items = [...structured, ...descItems].slice(0, MAX_ITEMS);
  const incompleteNote = job.descriptionTruncated || job.descriptionCompleteness === "excerpt" || job.descriptionCompleteness === "unknown"
    ? ["The job description is incomplete or excerpted; compensation details may be missing."] : [];
  return { version: 1, extractionRevision: COMPENSATION_EXTRACTION_REVISION, disclosure: items.length ? "disclosed" : extracted.disclosure, items, conflict,
    notes: [...new Set([...extracted.notes, ...incompleteNote, ...(conflict ? ["Structured provider compensation differs from compensation stated in the description; both are shown without overwriting provider data."] : [])])].slice(0, 8) };
}

function classifyTypeAround(text: string, position: number): CompensationKind {
  const activityWindow = text.slice(Math.max(0, position - 70), Math.min(text.length, position + 70));
  if (/\bon.target earnings\b|\bOTE\b/i.test(text.slice(Math.max(0, position - 70), Math.min(text.length, position + 18)))) return "ote";
  if (hasTaskUnitContext(text, position)) return "task";
  if (/\bpotential earnings\b/i.test(activityWindow)) return "other";
  if (/\b(?:fixed|project)\s+(?:USD|CAD|AUD|NZD|EUR|GBP|\$|€|£)?\s*\d[\d.,]*\s+(?:engagement\s+)?fee\b/i.test(activityWindow) ||
    /\b\d+\s*[- ]month\s+project contract\b/i.test(activityWindow) && /\b(?:fixed|fee|engagement)\b/i.test(activityWindow)) return "contract";
  if (/\bcontractor\s+(?:hourly\s+)?rate\b/i.test(activityWindow) && /\b(?:rate|pay)\b/i.test(text.slice(Math.max(0, position - 25), Math.min(text.length, position + 20)))) return "contract";
  const patterns: Array<[CompensationKind, RegExp]> = [
    ["ote", /on.target earnings|\bote\b/gi], ["total", /total compensation|total comp|total remuneration/gi],
    ["commission", /commission/gi], ["equity", /equity|stock options|shares/gi], ["bonus", /bonus|incentive/gi],
    ["task", /per (?:(?:accepted|completed) )?task|for each (?:(?:accepted|completed) )?(?:task|review|item)|each (?:(?:accepted|completed) )?(?:task|review|item)|task (?:fee|rate|compensation)/gi], ["contract", /(?:fixed|project|contract) (?:fee|rate|compensation|amount)|fixed engagement fee/gi],
    ["base", /base (?:salary|pay|band)|pay band|compensation band|salary|wage|pay|paid|rate|earnings|hourly pay|annual pay|compensation|remuneration|stipend|offers?|pays?|grundgehalt|gehalt|vergütung/gi],
  ];
  let closest: { type: CompensationKind; distance: number } | undefined;
  for (const [type, pattern] of patterns) for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const distance = position < start ? start - position : position > start + match[0].length ? position - (start + match[0].length) : 0;
    if (distance < (closest?.distance ?? 55)) closest = { type, distance };
  }
  if (!closest && /\b(?:base band|base pay|base salary|compensation band|salary range)\b/i.test(text)) return "base";
  return closest?.type ?? "other";
}

function locationScopeBefore(text: string): string | undefined {
  const cityMatches = [...text.matchAll(/\b(?:in|for)\s+((?:US|U\.S\.|United States|California|New York(?: City)?|Massachusetts|Texas|Washington|Ontario|British Columbia|Australia|Canada|Europe|EMEA|APAC|Remote locations)(?:\s+locations?)?)(?:\s+(?:and|the|salary|base|range|band|is)\b|,|;|$)/gi)];
  const city = cityMatches.at(-1);
  const namedCity = [...text.matchAll(/\b(?:[Ii][Nn]|[Ff][Oo][Rr])\s+([A-Z][A-Za-z .'-]{1,35}?)(?:\s+(?:the\s+)?(?:range|salary|base\s+pay|base\s+salary|base\s+band|compensation|role|position|rate)\b|,|;|$)/g)]
    .filter((match) => !/^(?:the|this|our|current|other)\b/i.test(match[1])).at(-1);
  const directRegion = [...text.matchAll(/\b(California|New York(?: City)?|Massachusetts|Texas|Washington|Ontario|British Columbia|US|U\.S\.|United States|Australia|Canada|Europe|EMEA|APAC)\s+(?:base\s+salary|salary|base\s+pay|pay|compensation)\b/gi)].at(-1);
  const namedLocation = [...text.matchAll(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s+(?:position|role|opening)\s+(?:offers?|pays?|has)\b/g)]
    .filter((match) => !/^(?:the|this|our|current)(?:\s+(?:role|position|opening))?$/i.test(match[1].trim())).at(-1);
  const namedRateLocation = [...text.matchAll(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s+(?:casual|contractor|hourly|annual)?\s+(?:rate|salary|base\s+pay)\b/g)]
    .filter((match) => !/^(?:the|this|our|current)\b/i.test(match[1])).at(-1);
  const otherIndex = text.toLowerCase().lastIndexOf("other locations");
  if (otherIndex >= 0 && otherIndex > Math.max(city?.index ?? -1, directRegion?.index ?? -1, namedLocation?.index ?? -1)) return "other locations";
  const level = [...text.matchAll(/\b(associate|junior|entry.level|mid.level|senior|staff|principal|director|executive)\s+(?:base\s+)?(?:salary|pay|compensation|rate|band)\b/gi)].at(-1);
  const location = [city, namedCity, directRegion, namedLocation, namedRateLocation].filter(Boolean)
    .sort((a, b) => ((a as RegExpExecArray | undefined)?.index ?? -1) - ((b as RegExpExecArray | undefined)?.index ?? -1)).at(-1);
  if (level && (!location || level.index! > location.index!)) return cleanScope(level[1]);
  if (location?.[1]) return cleanScope(location[1].replace(/^The\s+/, ""));
  return undefined;
}

function cleanScope(value: string): string {
  return value.trim().replace(/[\s.,;:]+$/g, "");
}

function parseAmount(raw: string, currency: string | null, sentence: string): number | null {
  let value = raw.replace(/\s/g, "");
  const lastDot = value.lastIndexOf("."), lastComma = value.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const decimalMark = lastDot > lastComma ? "." : ",";
    const groupingMark = decimalMark === "." ? "," : ".";
    value = value.split(groupingMark).join("");
    if (decimalMark === ",") value = value.replace(",", ".");
  } else if (lastDot >= 0 || lastComma >= 0) {
    const mark = lastDot >= 0 ? "." : ",";
    const tailLength = value.length - Math.max(lastDot, lastComma) - 1;
    if (tailLength === 3 && (mark === "," || currency === "EUR" || /\b(?:Jahres|Vergütung|Gehalt|pro\s+(?:Jahr|Monat))\b/i.test(sentence))) {
      value = value.replace(mark, "");
    } else if (tailLength <= 2) {
      value = value.replace(mark, ".");
    } else if (tailLength === 3 && mark === ".") {
      // A three-digit decimal suffix without locale evidence is ambiguous.
      return null;
    } else {
      value = value.split(mark).join("");
    }
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function refersToDifferentRole(sentence: string, jobTitle?: string): boolean {
  const match = /\b(?:salary|compensation|pay)\b.{0,35}?\bfor\s+(?:the\s+)?((?:(?:neighboring|other|different|another)\s+)?[A-Za-z][A-Za-z0-9 &'/-]{1,65}?)\s+(?:opening|position|role)\b/i.exec(sentence);
  if (!match) return false;
  const role = match[1].trim().toLowerCase();
  if (/^(?:this|current|same|listed)\b/.test(role)) return false;
  if (/^(?:neighboring|other|different|another)\b/.test(role)) return true;
  if (!jobTitle) return true;
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return !normalize(jobTitle).includes(normalize(role)) && !normalize(role).includes(normalize(jobTitle));
}

function scheduleFlags(text: string, start: number, end: number, fullDescription = text): Pick<CompensationItem, "partTimeSchedule" | "variableHours"> {
  const nearby = text.slice(Math.max(0, start - 90), Math.min(text.length, end + 60));
  const schedule = /\b(?:\d{1,3}(?:[.,]\d+)?\s*(?:-|–|to)\s*\d{1,3}(?:[.,]\d+)?|\d{1,3})\s*(?:hours?|hrs?)\s*(?:per|\/)\s*week\b/i.test(nearby);
  const hourlyListingContext = /\b(?:hourly|per hour|an hour)\b/i.test(nearby);
  const partTime = /\bpart[ -]time\b/i.test(nearby) || hourlyListingContext && /\bpart[ -]time\b/i.test(fullDescription) || schedule && /\bpart[ -]time\b/i.test(fullDescription);
  const variable = /\b(?:hours?\s+(?:vary|varies|are variable|may vary)|variable\s+(?:weekly\s+)?hours?)\b/i.test(nearby) ||
    hourlyListingContext && /\b(?:hours?\s+(?:vary|varies|are variable|may vary)|variable\s+(?:weekly\s+)?hours?)\b/i.test(fullDescription);
  return { ...(partTime ? { partTimeSchedule: true } : {}), ...(variable ? { variableHours: true } : {}) };
}

function isScheduleHours(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 65), start);
  const after = text.slice(end, Math.min(text.length, end + 38));
  if (/^\s*(?:hours?|hrs?)\s*(?:per|\/)\s*week\b/i.test(after)) return true;
  const variableSchedule = /\bhours?\s+(?:vary|varies|are variable|may vary)\b|\bvariable\s+(?:weekly\s+)?hours?\b/i.test(before);
  return variableSchedule && (/^\s*(?:-|–|to)?\s*\d{1,3}(?:[.,]\d+)?\s*(?:per|\/)\s*week\b/i.test(after) ||
    /^\s*(?:per|\/)\s*week\b/i.test(after) && /\d{1,3}(?:[.,]\d+)?\s*(?:-|–|to)\s*$/.test(before) ||
    /\b(?:hours?|hrs?)\s*,?\s*(?:generally|usually|typically|approximately|about)\s*$/i.test(before) && /^\s*\d{1,3}(?:[.,]\d+)?\s*(?:per|\/)\s*week\b/i.test(after) ||
    /^\s*(?:-|–|to)\s*\d{1,3}(?:[.,]\d+)?\s*(?:per|\/)\s*week\b/i.test(after));
}

function hasTaskUnitContext(text: string, position: number): boolean {
  const nearby = text.slice(Math.max(0, position - 35), Math.min(text.length, position + 85));
  return /\b(?:per|for each|each)\s+(?:(?:accepted|completed)\s+)?(?:task|review|item)\b/i.test(nearby) ||
    /\b(?:task|review|item)\s+(?:fee|rate|compensation|payment)\b/i.test(nearby);
}

function hasPayEvidence(text: string, start: number, end: number, explicitCurrency: boolean): boolean {
  const before = text.slice(Math.max(0, start - 100), start);
  const after = text.slice(end, end + 75);
  if (PAY_LABEL.test(before)) return true;
  if (!explicitCurrency) return false;
  if (PAYMENT_ACTION.test(before) || PAY_KIND_SUFFIX.test(after)) return true;
  // A price or a cadence can occur in business and scheduling statistics.
  // Permit a standalone monetary rate or a clearly joined additional rate.
  return PAY_UNIT_SUFFIX.test(after) && (/^\s*(?:[•*-]\s*)?$/.test(text.slice(0, start)) ||
    /(?:,|;|\bplus)\s+(?:(?:a|an|variable|fixed|additional)\s+)*$/i.test(before));
}

function isNonPayAmount(text: string, end: number): boolean {
  const after = text.slice(end, end + 100);
  const cadence = PAY_UNIT_SUFFIX.exec(after);
  return /^\s+\d/.test(after) || NON_PAY_SUFFIX.test(after) || Boolean(cadence && NON_PAY_SUFFIX.test(after.slice(cadence[0].length)));
}

function periodAround(text: string, start: number, end: number): CompensationPeriod {
  const after = text.slice(end, end + 75);
  const suffix = PAY_KIND_SUFFIX.exec(after)?.[0] ?? "";
  const trailing = PAY_UNIT_SUFFIX.exec(after.slice(suffix.length))?.[1];
  if (trailing) return classifyPeriod(trailing.replace(/^\//, "per "));
  const label = PAY_LABEL.exec(text.slice(Math.max(0, start - 100), start))?.[0] ?? "";
  if (/\bjahres(?:grund)?gehalt\b/i.test(label)) return "annual";
  return classifyPeriod(label || suffix);
}

function classifyPeriod(text: string): CompensationPeriod {
  if (/\b(?:(?:per|for each|each)\s+(?:(?:accepted|completed)\s+)?(?:task|review|item)|(?:task|review|item)\s+(?:fee|rate|compensation|payment))\b/i.test(text)) return "task";
  if (/\b(?:(?:fixed|engagement|project|contract)\s+)+fee\b|\bfixed contract (?:rate|compensation|amount)\b/i.test(text)) return "contract";
  if (/\b(?:hourly|per hour|\/\s*hour|an hour)\b/i.test(text)) return "hourly";
  if (/\b(?:daily|per day|a day|day rate|rate per day|\/\s*day)\b/i.test(text)) return "daily";
  if (/\b(?:weekly|per week|a week|\/\s*week)\b/i.test(text)) return "weekly";
  if (/\b(?:monthly|per month|a month|\/\s*month|pro monat)\b/i.test(text)) return "monthly";
  if (/\b(?:annual(?:ly)?|yearly|per year|a year|per annum|\/\s*year|pro jahr)\b|\bp\.a\.(?=\s|$)/i.test(text)) return "annual";
  return "unknown";
}

function periodFrom(value: string): CompensationPeriod {
  const normalized = value.toLowerCase();
  if (/annual|year|pa\b|per annum/.test(normalized)) return "annual";
  if (/month/.test(normalized)) return "monthly";
  if (/week/.test(normalized)) return "weekly";
  if (/day/.test(normalized)) return "daily";
  if (/hour|\bph\b/.test(normalized)) return "hourly";
  if (/task|item/.test(normalized)) return "task";
  if (/contract|project|fixed/.test(normalized)) return "contract";
  return "unknown";
}

function symbolCurrency(symbol: string | undefined): string | null {
  symbol = symbol?.toUpperCase();
  if (symbol === "€") return "EUR";
  if (symbol === "£") return "GBP";
  if (symbol === "₹") return "INR";
  if (symbol === "US$") return "USD";
  if (symbol === "CA$" || symbol === "C$") return "CAD";
  if (symbol === "A$") return "AUD";
  if (symbol === "NZ$") return "NZD";
  if (symbol === "S$" || symbol === "SG$") return "SGD";
  if (symbol === "HK$") return "HKD";
  return null;
}

function validCurrency(value: string | null): string | null {
  const upper = value?.trim().toUpperCase();
  return upper && new RegExp(`^(?:${CURRENCY_CODES})$`).test(upper) ? upper : null;
}

function sameItem(a: CompensationItem, b: CompensationItem): boolean {
  return a.minimum === b.minimum && a.maximum === b.maximum && a.currency === b.currency && a.period === b.period && a.type === b.type;
}

function uniqueItems(items: CompensationItem[]): CompensationItem[] {
  return items.filter((item, index) => items.findIndex((candidate) => sameItem(candidate, item)) === index);
}
