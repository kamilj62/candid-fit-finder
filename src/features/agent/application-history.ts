export type HimalayasLifecycle = {
  source?: string | null;
  provider_expires_at?: string | null;
  provider_closed_at?: string | null;
  provider_redacted_at?: string | null;
};

/** Fail closed for Himalayas when an active deadline cannot be verified. */
export function isInactiveHimalayasListing(job: HimalayasLifecycle | null | undefined, now = Date.now()): boolean {
  if (job?.source?.trim().toLowerCase() !== "himalayas") return false;
  if (job.provider_closed_at || job.provider_redacted_at || !job.provider_expires_at) return true;
  const deadline = Date.parse(job.provider_expires_at);
  return !Number.isFinite(deadline) || deadline <= now;
}

export function historicalApplicationIdentity(application: {
  job_title_snapshot?: string | null;
  company_snapshot?: string | null;
  source_attribution_snapshot?: string | null;
  application_url_snapshot?: string | null;
}, listing: (HimalayasLifecycle & {
  title?: string | null;
  company?: string | null;
  source_attribution?: string | null;
  application_url?: string | null;
  url?: string | null;
}) | null | undefined, now = Date.now()) {
  const historical = isInactiveHimalayasListing(listing, now);
  return {
    historical,
    title: historical ? application.job_title_snapshot ?? "Application" : listing?.title ?? application.job_title_snapshot ?? "Application",
    company: historical ? application.company_snapshot ?? "Company details unavailable" : listing?.company ?? application.company_snapshot ?? "Company details unavailable",
    attribution: historical ? application.source_attribution_snapshot ?? "Himalayas" : listing?.source_attribution ?? application.source_attribution_snapshot ?? null,
    applicationUrl: historical ? application.application_url_snapshot ?? null : listing?.application_url ?? listing?.url ?? null,
  };
}
