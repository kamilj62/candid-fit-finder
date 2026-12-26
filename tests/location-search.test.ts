// @vitest-environment node

import { describe, expect, it } from "vitest";
import { createGeographicPlan, distanceFromOriginMiles, isWithinSearchRadius, normalizeSearchLocation, requiresLocationRegion } from "../supabase/functions/search-jobs/locations";

describe("provider-independent geographic search planning", () => {
  it("uses one metro-centered provider query for Marina del Rey and preserves the user's location", () => {
    const plan = createGeographicPlan(" Marina del Rey, CA ", 25);
    expect(plan.originalLocation).toBe("Marina del Rey, CA");
    expect(plan.primaryLocation).toBe("Los Angeles, CA");
    expect(plan.radiusMiles).toBe(25);
    expect(plan.radiusKm).toBe(41);
    expect(plan.primaryRadiusKm).toBeGreaterThan(plan.radiusKm);
    expect(normalizeSearchLocation("marina del rey, california")).toBe("Marina del Rey, CA");
  });

  it("verifies provider coordinates against the user's actual origin, not the metro center", () => {
    const tenMiles = createGeographicPlan("Marina del Rey, CA", 10);
    const twentyFiveMiles = createGeographicPlan("Marina del Rey, CA", 25);
    const fiftyMiles = createGeographicPlan("Marina del Rey, CA", 50);
    expect(isWithinSearchRadius(tenMiles, { latitude: 34.0211, longitude: -118.3965 })).toBe(true);
    expect(isWithinSearchRadius(tenMiles, { latitude: 33.8358, longitude: -118.3406 })).toBe(false);
    expect(isWithinSearchRadius(twentyFiveMiles, { latitude: 33.8358, longitude: -118.3406 })).toBe(true);
    expect(isWithinSearchRadius(twentyFiveMiles, { latitude: 33.8366, longitude: -117.9143 })).toBe(false);
    expect(isWithinSearchRadius(fiftyMiles, { latitude: 33.8366, longitude: -117.9143 })).toBe(true);
    expect(distanceFromOriginMiles(twentyFiveMiles, { latitude: 34.0211, longitude: -118.3965 })).toBeLessThan(25);
  });

  it("keeps unknown coordinates distinguishable rather than pretending to verify or discarding them", () => {
    const plan = createGeographicPlan("Marina del Rey, CA", 10);
    expect(distanceFromOriginMiles(plan)).toBeNull();
    expect(isWithinSearchRadius(plan)).toBe(false);
  });

  it("uses the direct provider radius for unmapped locations and does not invent a metro", () => {
    const plan = createGeographicPlan("Austin, TX", 25);
    expect(plan.primaryLocation).toBe("Austin, TX");
    expect(plan.primaryRadiusKm).toBe(41);
    expect(plan.metroId).toBeNull();
    expect(plan.originPlace).toBeNull();
  });

  it("uses the selected community as the metro center without widening its primary radius", () => {
    const plan = createGeographicPlan("Los Angeles, CA", 25);
    expect(plan.primaryLocation).toBe("Los Angeles, CA");
    expect(plan.radiusKm).toBe(41);
    expect(plan.primaryRadiusKm).toBe(41);
  });

  it("does not guess ambiguous or unknown unqualified locations", () => {
    expect(createGeographicPlan("Pasadena", 25).metroId).toBeNull();
    expect(createGeographicPlan("Springfield, IL", 25).metroId).toBeNull();
    expect(requiresLocationRegion("Pasadena")).toBe(true);
    expect(requiresLocationRegion("Springfield")).toBe(true);
    expect(requiresLocationRegion("Marina del Rey")).toBe(false);
    expect(requiresLocationRegion("Springfield, IL")).toBe(false);
  });
});
