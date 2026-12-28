import { describe, expect, it } from "vitest";
import { historicalApplicationIdentity, isInactiveHimalayasListing } from "@/features/agent/application-history";

const now = Date.parse("2026-12-28T20:00:00.000Z");
const active = {
  source: "Himalayas",
  title: "Software Engineer",
  company: "Example Employer",
  source_attribution: "Himalayas",
  application_url: "https://apply.example.test/exact-provider-link?campaign=original",
  provider_expires_at: "2026-12-29T20:00:00.000Z",
};
const snapshots = {
  job_title_snapshot: "Software Engineer",
  company_snapshot: "Example Employer",
  source_attribution_snapshot: "Himalayas",
  application_url_snapshot: "https://apply.example.test/exact-provider-link?campaign=original",
};

describe("private Himalayas application history", () => {
  it("uses the exact private title, company, attribution and application URL after expiry", () => {
    const identity = historicalApplicationIdentity(snapshots, {
      ...active,
      title: "Listing details removed",
      company: "Listing details removed",
      application_url: null,
      provider_expires_at: "2026-12-28T19:59:59.000Z",
      provider_redacted_at: "2026-12-28T20:00:00.000Z",
    }, now);
    expect(identity).toEqual({
      historical: true,
      title: "Software Engineer",
      company: "Example Employer",
      attribution: "Himalayas",
      applicationUrl: snapshots.application_url_snapshot,
    });
  });

  it.each([
    ["expired", { ...active, provider_expires_at: "2026-12-28T19:59:59.000Z" }],
    ["missing expiry", { ...active, provider_expires_at: null }],
    ["malformed expiry", { ...active, provider_expires_at: "not-a-date" }],
    ["closed", { ...active, provider_closed_at: "2026-12-28T19:00:00.000Z" }],
    ["redacted", { ...active, provider_redacted_at: "2026-12-28T19:00:00.000Z" }],
  ])("fails closed for %s listing state", (_label, listing) => {
    expect(isInactiveHimalayasListing(listing, now)).toBe(true);
    expect(historicalApplicationIdentity(snapshots, listing, now).historical).toBe(true);
  });

  it("does not apply Himalayas expiry rules to other providers", () => {
    expect(isInactiveHimalayasListing({ ...active, source: "Jobicy", provider_expires_at: null }, now)).toBe(false);
  });

  it("prefers active listing details while the listing remains verified active", () => {
    expect(historicalApplicationIdentity({ ...snapshots, job_title_snapshot: "Older title" }, active, now)).toMatchObject({
      historical: false,
      title: active.title,
      company: active.company,
      attribution: active.source_attribution,
      applicationUrl: active.application_url,
    });
  });
});
