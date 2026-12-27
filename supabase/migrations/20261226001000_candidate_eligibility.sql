-- Explicit candidate eligibility declarations live on the existing owned profile.
-- Existing profiles receive an empty object and retain all prior JSON records.
alter table public.candidate_profiles
  add column eligibility jsonb not null default '{}'::jsonb
    check (jsonb_typeof(eligibility) = 'object' and octet_length(eligibility::text) <= 8000);

comment on column public.candidate_profiles.eligibility is
  'User-confirmed eligibility declarations (enrollment, recent graduation, and professional experience); empty for legacy profiles.';
