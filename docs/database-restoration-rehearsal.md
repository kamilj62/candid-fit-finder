# Synthetic database restoration rehearsal

The database verification workflow exposes an opt-in `run_restoration_rehearsal`
input on manual dispatch. It defaults to `false`; ordinary pushes and pull
requests continue to run the existing migration, SQL, and concurrency checks
without the extra rehearsal.

When selected, the rehearsal uses two temporary local Supabase projects on the
GitHub runner. Both use the workflow's digest-pinned PostgreSQL image. It first
stops the ordinary CI database, applies migrations 001–016 to a fresh source,
and inserts only synthetic `example.test` Auth, profile, résumé, job, match,
application, and Storage metadata rows. It exports the source schema and
selected synthetic data in runner temporary storage. A second fresh project is
then built to migration 016 from the same migration files; the exported schema
is compared with the independently reconstructed schema and the synthetic data
is restored into that second database. Migrations 017–020 are applied locally
to the restored target.

The schema is reconstructed from the migration baseline rather than executed
as a schema dump. This preserves a trustworthy migration ledger and tests the
forward migration path. Data export is restricted to the synthetic Auth,
profile, résumé, job, match, application, event, and Storage metadata tables.
Provider configuration tables are seeded by migrations and are not copied.
Nothing is uploaded as an artifact. Temporary projects and dump files are
removed when the runner job ends.

The script refuses known hosted database credential environment variables and
uses only local Supabase CLI commands and `docker exec` against generated CI
container names. It has no `--remote` command path. The workflow has no hosted
database URL or provider secret configured for this rehearsal.

The workflow starts PostgreSQL with Storage API excluded. The rehearsal checks
synthetic `storage.objects` metadata, ownership, RLS, and policy state, but it
does **not** upload or restore object bytes and cannot verify an actual Storage
object hash. A future byte-level rehearsal would need a separately approved,
digest-pinned local Storage API/object-store service. This workflow deliberately
does not add that service or fetch an additional image.

After migrations, assertions cover the exact 20-entry migration ledger and disabled JSearch controls,
synthetic row counts and foreign-key relationships, owner versus cross-user
RLS visibility, valid and rejected USAJOBS deadline invariants, Himalayas
metadata clearing, the nine account write triggers, the Storage upload barrier,
pending-deletion rejection, and continued writes by an unaffected synthetic
account. Existing SQL and concurrency tests remain unchanged.

## Manual run

1. Open the repository's **Database verification** workflow in GitHub Actions.
2. Choose **Run workflow** on the reviewed release branch.
3. Enable `run_restoration_rehearsal` only when the extra CI run is intended.
4. Confirm both the existing verification job and the synthetic restoration
   step pass. The output intentionally contains only stage-level results and
   never prints SQL dumps or row values.

This rehearsal validates restoration mechanics against synthetic data. It is
not a production backup restore, does not use the local backup directory, and
does not verify hosted Auth/SMTP configuration or Storage object-byte recovery.
