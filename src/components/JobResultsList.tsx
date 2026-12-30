import type { ReactNode } from "react";
import JobCard, { type Job } from "@/components/JobCard";
import type { Tables } from "@/integrations/supabase/types";
import type { CompensationPreference } from "@/lib/compensation";

interface JobResultsListProps {
  jobs: Job[];
  notRecommendedJobs?: Job[];
  resume?: string;
  resumeId?: string;
  actions?: (job: Job) => ReactNode;
  resumeOptions?: Tables<"resumes">[];
  onResumeSelection?: (job: Job, resumeId: string | null) => Promise<void>;
  compensationPreference?: CompensationPreference | null;
}

const Section = ({
  title,
  subtitle,
  jobs,
  resume,
  resumeId,
  actions,
  resumeOptions,
  onResumeSelection,
  compensationPreference,
  startRank,
}: {
  title: string;
  subtitle: string;
  jobs: Job[];
  resume?: string;
  resumeId?: string;
  actions?: (job: Job) => ReactNode;
  resumeOptions?: Tables<"resumes">[];
  onResumeSelection?: (job: Job, resumeId: string | null) => Promise<void>;
  compensationPreference?: CompensationPreference | null;
  startRank: number;
}) => {
  if (jobs.length === 0) return null;

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-base font-semibold tracking-tight text-foreground">{title}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
      </div>

      <div className="space-y-3">
        {jobs.map((job, i) => (
          <JobCard
            key={job.id ?? `${job.title}-${job.company}-${startRank + i}`}
            job={job}
            rank={startRank + i}
            resume={resume}
            resumeId={resumeId}
            actions={actions?.(job)}
            resumeOptions={resumeOptions}
            onResumeSelection={onResumeSelection}
            compensationPreference={compensationPreference}
          />
        ))}
      </div>
    </div>
  );
};

const JobResultsList = ({ jobs, notRecommendedJobs = [], resume, resumeId, actions, resumeOptions, onResumeSelection, compensationPreference }: JobResultsListProps) => {
  const primaryJobs = jobs.filter((job) => job.recommendation !== "skip");
  const separatedNotRecommended = [...notRecommendedJobs, ...jobs.filter((job) => job.recommendation === "skip")];
  const avgScore =
    primaryJobs.length > 0
      ? Math.round(primaryJobs.reduce((sum, j) => sum + j.fitScore, 0) / primaryJobs.length)
      : 0;

  const applyJobs = primaryJobs.filter((j) => j.recommendation === "apply");
  const maybeJobs = primaryJobs.filter((j) => j.recommendation === "maybe");

  if (!jobs.length && !separatedNotRecommended.length) return null;

  return (
    <div className="mt-8 space-y-6">
      {primaryJobs.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          {primaryJobs.length} {primaryJobs.length === 1 ? "opportunity" : "opportunities"} for review
        </h2>

        <span className="text-sm text-muted-foreground">
          Average estimated fit: <span className="font-semibold text-primary">{avgScore}/100</span>
        </span>
      </div>}

      {primaryJobs.length === 0 && separatedNotRecommended.length > 0 && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
        No suitable matches were found in the primary recommendations. Not-recommended listings are available below for review.
      </p>}

      <Section
        title="Recommended"
        subtitle="Meets the current fit threshold based on available evidence. Review the listing before applying."
        jobs={applyJobs}
        resume={resume}
        resumeId={resumeId}
        actions={actions}
        resumeOptions={resumeOptions}
        onResumeSelection={onResumeSelection}
        compensationPreference={compensationPreference}
        startRank={1}
      />

      <Section
        title="Review required"
        subtitle="A qualification, experience requirement, employer level, or incomplete description needs your review."
        jobs={maybeJobs}
        resume={resume}
        resumeId={resumeId}
        actions={actions}
        resumeOptions={resumeOptions}
        onResumeSelection={onResumeSelection}
        compensationPreference={compensationPreference}
        startRank={applyJobs.length + 1}
      />

      {separatedNotRecommended.length > 0 && <details className="rounded-xl border border-border bg-white px-4 py-3">
        <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold text-foreground">
          Skip recommendations · {separatedNotRecommended.length}
        </summary>
        <p className="pb-3 text-sm text-muted-foreground">These listings did not meet the existing fit threshold or contain a confirmed incompatibility. They are kept separate from primary recommendations.</p>
        <div className="space-y-3">
          {separatedNotRecommended.map((job, index) => <JobCard
            key={job.id ?? job.externalId ?? `${job.title}-${job.company}-${index}`}
            job={job}
            rank={index + 1}
            resume={resume}
            resumeId={resumeId}
            resumeOptions={resumeOptions}
            onResumeSelection={onResumeSelection}
            compensationPreference={compensationPreference}
          />)}
        </div>
      </details>}
    </div>
  );
};

export default JobResultsList;
