const displayNames = new Intl.DisplayNames(["en"], { type: "region" });

const countryAliases: Record<string, string> = {
  usa: "US", "u s a": "US", "united states": "US", "united states of america": "US",
  uk: "GB", "u k": "GB", britain: "GB", "united kingdom": "GB", england: "GB",
  "south korea": "KR", "north korea": "KP", "russia": "RU", "czech republic": "CZ",
  "ivory coast": "CI", "vietnam": "VN", "laos": "LA", "cape verde": "CV",
  "uae": "AE", "u a e": "AE", "united arab emirates": "AE",
};
const usRegions = new Set([
  "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware", "florida", "georgia", "hawaii", "idaho", "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana", "maine", "maryland", "massachusetts", "michigan", "minnesota", "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey", "new mexico", "new york", "north carolina", "north dakota", "ohio", "oklahoma", "oregon", "pennsylvania", "rhode island", "south carolina", "south dakota", "tennessee", "texas", "utah", "vermont", "virginia", "washington", "west virginia", "wisconsin", "wyoming", "district of columbia",
]);
const canadaRegions = new Set(["alberta", "british columbia", "manitoba", "new brunswick", "newfoundland and labrador", "nova scotia", "ontario", "prince edward island", "quebec", "saskatchewan", "northwest territories", "nunavut", "yukon"]);

function canonical(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

function countryCode(value: string): string | null {
  const normalized = canonical(value);
  if (!normalized) return null;
  const direct = countryAliases[normalized];
  if (direct) return direct;
  if (/^[a-z]{2}$/.test(normalized)) {
    const label = displayNames.of(normalized.toUpperCase());
    if (label && label.toUpperCase() !== normalized.toUpperCase()) return normalized.toUpperCase();
  }
  for (let first = 65; first <= 90; first++) for (let second = 65; second <= 90; second++) {
    const code = String.fromCharCode(first, second);
    const label = displayNames.of(code);
    if (label && label.toUpperCase() !== code && canonical(label) === normalized) return code;
  }
  return null;
}

/** Infer only a country that is explicit in a location string or US/Canadian region. */
export function countryForLocation(value: string): string | null {
  const text = canonical(value);
  const segments = value.split(/[|,;]/).map(canonical).filter(Boolean);
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index]!;
    if (index > 0 && segment.length === 2) {
      const stateCodes = new Set(["ca", "ny", "tx", "wa", "fl", "il", "ma", "nj", "co", "az", "or", "ga", "mi", "nc", "va", "oh", "pa", "ct", "md", "mn", "wi", "ut", "nv", "tn", "sc", "la", "ky", "ok", "ia", "ks", "ar", "ms", "al", "ne", "nm", "id", "hi", "me", "nh", "ri", "mt", "de", "sd", "nd", "ak", "vt", "wv", "wy", "dc"]);
      const provinceCodes = new Set(["ab", "bc", "mb", "nb", "nl", "ns", "nt", "nu", "on", "pe", "qc", "sk", "yt"]);
      if (stateCodes.has(segment)) return "US";
      if (provinceCodes.has(segment)) return "CA";
    }
    const code = countryCode(segment);
    if (code) return code;
    if (/\b(?:united states|usa|u s a)\b/i.test(segment)) return "US";
  }
  const last = segments.at(-1) ?? text;
  if (/^(?:[a-z]{2})$/.test(last)) {
    if (["ca", "ny", "tx", "wa", "fl", "il", "ma", "nj", "co", "az", "or", "ga", "mi", "nc", "va", "oh", "pa", "ct", "md", "mn", "wi", "ut", "nv", "tn", "sc", "la", "ky", "ok", "ia", "ks", "ar", "ms", "al", "ne", "nm", "id", "hi", "me", "nh", "ri", "mt", "de", "sd", "nd", "ak", "vt", "wv", "wy", "dc"].includes(last)) return "US";
    if (["ab", "bc", "mb", "nb", "nl", "ns", "nt", "nu", "on", "pe", "qc", "sk", "yt"].includes(last)) return "CA";
  }
  if (segments.some((segment) => usRegions.has(segment))) return "US";
  if (segments.some((segment) => canadaRegions.has(segment))) return "CA";
  return null;
}

export type CountryEligibility = "eligible" | "ineligible" | "unknown";

/** Empty restriction arrays mean worldwide; absent restriction data stays unknown. */
export function assessCountryEligibility(restrictions: string[] | null | undefined, candidateCountry: string | null | undefined): CountryEligibility {
  if (restrictions === undefined || restrictions === null) return "unknown";
  if (!restrictions.length || restrictions.some((item) => /\b(worldwide|global|anywhere)\b/i.test(item))) return "eligible";
  if (!candidateCountry) return "unknown";
  const candidate = countryCode(candidateCountry);
  if (!candidate) return "unknown";
  const resolved = restrictions.map(countryCode);
  if (resolved.includes(candidate)) return "eligible";
  return resolved.every(Boolean) ? "ineligible" : "unknown";
}
