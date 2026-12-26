import type { ReactNode } from "react";
import JobCard, { type Job } from "@/components/JobCard";

interface JobResultsListProps {
  jobs: Job[];
  resume?: string;
  resumeId?: string;
  actions?: (job: Job) => ReactNode;
}

const Section = ({
  title,
  subtitle,
  jobs,
  resume,
  resumeId,
  actions,
  startRank,
}: {
  title: string;
  subtitle: string;
  jobs: Job[];
  resume?: string;
  resumeId?: string;
  actions?: (job: Job) => ReactNode;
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
          />
        ))}
      </div>
    </div>
  );
};

const JobResultsList = ({ jobs, resume, resumeId, actions }: JobResultsListProps) => {
  const avgScore =
    jobs.length > 0
      ? Math.round(jobs.reduce((sum, j) => sum + j.fitScore, 0) / jobs.length)
      : 0;

  const applyJobs = jobs.filter((j) => j.recommendation === "apply");
  const maybeJobs = jobs.filter((j) => j.recommendation === "maybe");
  const skipJobs = jobs.filter((j) => j.recommendation === "skip");

  return (
    <div className="mt-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Found {jobs.length} Jobs
        </h2>

        <span className="text-sm text-muted-foreground">
          Average estimated fit: <span className="font-semibold text-primary">{avgScore}/100</span>
        </span>
      </div>

      <Section
        title="Apply First"
        subtitle="Score 74+ with no missing required skills and no clearance mention."
        jobs={applyJobs}
        resume={resume}
        resumeId={resumeId}
        actions={actions}
        startRank={1}
      />

      <Section
        title="Review Fit"
        subtitle="The score or available requirements need a closer look."
        jobs={maybeJobs}
        resume={resume}
        resumeId={resumeId}
        actions={actions}
        startRank={applyJobs.length + 1}
      />

      <Section
        title="Not Recommended"
        subtitle="Below 43, or a confirmed disqualifier was identified."
        jobs={skipJobs}
        resume={resume}
        resumeId={resumeId}
        actions={actions}
        startRank={applyJobs.length + maybeJobs.length + 1}
      />
    </div>
  );
};

export default JobResultsList;
