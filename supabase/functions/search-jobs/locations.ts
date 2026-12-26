export const SEARCH_RADIUS_MILES = [10, 25, 50] as const;
export type SearchRadiusMiles = typeof SEARCH_RADIUS_MILES[number];

export interface GeographicPlan {
  originalLocation: string;
  primaryLocation: string;
  radiusMiles: SearchRadiusMiles;
  radiusKm: number;
  primaryRadiusKm: number;
  metroId: string | null;
  originPlace: Place | null;
  metroCenter: Place | null;
}

interface Place {
  name: string;
  aliases?: string[];
  latitude: number;
  longitude: number;
  ambiguousWithoutRegion?: boolean;
}

interface MetroArea {
  id: string;
  region: string;
  regionCode: string;
  searchLocation: string;
  center: string;
  places: Place[];
}

// Curated place points are used to build a provider query that covers a
// selected community. Listing coordinates, when available, decide whether an
// opportunity is verified inside the requested radius. Add metros as data here.
const metroAreas: MetroArea[] = [{
  id: "los-angeles",
  region: "California",
  regionCode: "CA",
  searchLocation: "Los Angeles, CA",
  center: "Los Angeles",
  places: [
    { name: "Los Angeles", latitude: 34.0522, longitude: -118.2437 },
    { name: "Marina del Rey", aliases: ["Marina Del Rey"], latitude: 33.9803, longitude: -118.4517 },
    { name: "Venice", latitude: 33.9850, longitude: -118.4695 },
    { name: "Playa del Rey", latitude: 33.9561, longitude: -118.4488 },
    { name: "Playa Vista", latitude: 33.9750, longitude: -118.4187 },
    { name: "Culver City", latitude: 34.0211, longitude: -118.3965 },
    { name: "Westchester", latitude: 33.9597, longitude: -118.4004 },
    { name: "West Los Angeles", aliases: ["West LA"], latitude: 34.0403, longitude: -118.4480 },
    { name: "Santa Monica", latitude: 34.0195, longitude: -118.4912 },
    { name: "Inglewood", latitude: 33.9617, longitude: -118.3531 },
    { name: "El Segundo", latitude: 33.9192, longitude: -118.4165 },
    { name: "Manhattan Beach", latitude: 33.8847, longitude: -118.4109 },
    { name: "Beverly Hills", latitude: 34.0736, longitude: -118.4004 },
    { name: "West Hollywood", latitude: 34.0900, longitude: -118.3617 },
    { name: "Hollywood", latitude: 34.1016, longitude: -118.3267 },
    { name: "Downtown Los Angeles", aliases: ["Downtown LA"], latitude: 34.0407, longitude: -118.2468 },
    { name: "Pasadena", latitude: 34.1478, longitude: -118.1445, ambiguousWithoutRegion: true },
    { name: "Burbank", latitude: 34.1808, longitude: -118.3090 },
    { name: "Glendale", latitude: 34.1425, longitude: -118.2551, ambiguousWithoutRegion: true },
    { name: "Torrance", latitude: 33.8358, longitude: -118.3406 },
    { name: "Long Beach", latitude: 33.7701, longitude: -118.1937 },
    { name: "Anaheim", latitude: 33.8366, longitude: -117.9143 },
    { name: "Orange", latitude: 33.7879, longitude: -117.8531 },
    { name: "Irvine", latitude: 33.6846, longitude: -117.8265 },
    { name: "Malibu", latitude: 34.0259, longitude: -118.7798 },
  ],
}];

export function normalizeSearchLocation(value: string): string {
  const original = value.trim().replace(/\s+/g, " ");
  const parsed = parsePlace(original);
  return parsed ? `${parsed.place.name}, ${parsed.metro.regionCode}` : original;
}

export function requiresLocationRegion(value: string): boolean {
  const normalized = value.trim().replace(/\s+/g, " ");
  return Boolean(normalized && !normalized.includes(",") && !parsePlace(normalized));
}

export function createGeographicPlan(location: string, radiusMiles: SearchRadiusMiles): GeographicPlan {
  const originalLocation = location.trim().replace(/\s+/g, " ");
  const parsed = parsePlace(originalLocation);
  const radiusKm = Math.ceil(radiusMiles * 1.60934);
  if (!parsed) {
    return {
      originalLocation,
      primaryLocation: originalLocation,
      radiusMiles,
      radiusKm,
      primaryRadiusKm: radiusKm,
      metroId: null,
      originPlace: null,
      metroCenter: null,
    };
  }

  const center = parsed.metro.places.find((place) => place.name === parsed.metro.center) ?? parsed.place;
  const expandedMeters = (radiusMiles + distanceMiles(parsed.place, center)) * 1.60934;
  return {
    originalLocation,
    primaryLocation: parsed.metro.searchLocation,
    radiusMiles,
    radiusKm,
    primaryRadiusKm: Math.ceil(expandedMeters),
    metroId: parsed.metro.id,
    originPlace: parsed.place,
    metroCenter: center,
  };
}

/** Returns a measured straight-line distance only when this metro has a known origin point. */
export function distanceFromOriginMiles(
  plan: GeographicPlan,
  coordinates?: { latitude: number; longitude: number },
): number | null {
  if (!plan.originPlace || !coordinates || !Number.isFinite(coordinates.latitude) || !Number.isFinite(coordinates.longitude) ||
    coordinates.latitude < -90 || coordinates.latitude > 90 || coordinates.longitude < -180 || coordinates.longitude > 180) return null;
  return distanceMiles(plan.originPlace, coordinates);
}

export function isWithinSearchRadius(
  plan: GeographicPlan,
  coordinates?: { latitude: number; longitude: number },
): boolean {
  const distance = distanceFromOriginMiles(plan, coordinates);
  return distance !== null && distance <= plan.radiusMiles;
}

function parsePlace(value: string): { metro: MetroArea; place: Place } | null {
  const parts = value.split(",").map((part) => part.trim());
  const region = parts.length > 1 ? normalizeToken(parts.slice(1).join(" ")) : "";
  const city = normalizeToken(parts[0]);
  const matches = metroAreas.flatMap((metro) => metro.places.flatMap((place) => {
    const names = [place.name, ...(place.aliases ?? [])].map(normalizeToken);
    const matchesCity = names.includes(city);
    const matchesRegion = !region || [normalizeToken(metro.region), normalizeToken(metro.regionCode)].includes(region);
    return matchesCity && matchesRegion ? [{ metro, place }] : [];
  }));
  if (matches.length !== 1 || (!region && matches[0].place.ambiguousWithoutRegion)) return null;
  return matches[0];
}

function normalizeToken(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

function distanceMiles(a: Pick<Place, "latitude" | "longitude">, b: Pick<Place, "latitude" | "longitude">): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = radians(b.latitude - a.latitude);
  const longitudeDelta = radians(b.longitude - a.longitude);
  const arc = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(arc));
}
