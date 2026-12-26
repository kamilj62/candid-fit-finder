export type FitRecommendation = "apply" | "maybe" | "skip";

const recommendationColors: Record<FitRecommendation, string> = {
  apply: "#047857",
  maybe: "#b45309",
  skip: "#be123c",
};

export function EstimatedFitIndicator({ score, recommendation, className = "size-11" }: {
  score: number;
  recommendation: FitRecommendation;
  className?: string;
}) {
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const boundedScore = Math.max(0, Math.min(100, score));

  return (
    <span
      role="img"
      aria-label={`Estimated fit ${boundedScore} out of 100. Heuristic score, not a hiring probability.`}
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full ${className}`}
    >
      <svg viewBox="0 0 48 48" aria-hidden="true" className="absolute inset-0 size-full -rotate-90">
        <circle cx="24" cy="24" r={radius} fill="none" stroke="#cbd5e1" strokeWidth="3" />
        <circle
          cx="24"
          cy="24"
          r={radius}
          fill="none"
          stroke={recommendationColors[recommendation]}
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - boundedScore / 100)}
          data-fit-progress
        />
      </svg>
      <span aria-hidden="true" className="text-xs font-semibold tabular-nums text-foreground">{boundedScore}</span>
    </span>
  );
}
