import { buildMatchingPresentation, type MatchingPresentation, type MatchingPresentationInput } from "@/lib/matching-presentation";

const recommendationLabel = { apply: "Apply", maybe: "Review", skip: "Skip" } as const;

export function MatchingEvidenceSummary({ input, presentation: suppliedPresentation, compact = false }: { input: MatchingPresentationInput; presentation?: MatchingPresentation; compact?: boolean }) {
  const presentation = suppliedPresentation ?? buildMatchingPresentation(input);
  const content = <section aria-label="Matching explanation" className={`rounded-lg border border-border bg-muted/20 p-3 text-sm ${compact ? "text-xs" : ""}`}>
    {presentation.recommendation && <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="font-semibold text-foreground">{typeof presentation.fitScore === "number" ? `Overall fit · ${presentation.fitScore}/100` : "Matching recommendation"}</h4>
      <span className="rounded-full border px-2 py-0.5 text-xs font-semibold">{recommendationLabel[presentation.recommendation]}</span>
    </div>}
    {!presentation.recommendation && <h4 className="font-semibold text-foreground">Historical matching record</h4>}
    <p className="mt-1 leading-5 text-muted-foreground">{presentation.explanation}</p>
    {presentation.sections.filter((section) => section.key !== "recommendation").map((section) => <div key={section.key} className="mt-2">
      <h5 className="font-medium text-foreground">{section.title}</h5>
      {section.key === "preferred" && <p className="text-xs text-muted-foreground">Preferred qualifications are separate from mandatory eligibility checks.</p>}
      <ul className="mt-0.5 list-disc space-y-0.5 pl-5 text-muted-foreground">
        {section.items.map((item, index) => <li key={`${section.key}-${index}`} className="break-words">{item}</li>)}
      </ul>
    </div>)}
    <p className="mt-2 text-[11px] text-muted-foreground">Fit is a heuristic based on available evidence, not a hiring probability. Missing evidence does not prove a qualification is absent.</p>
  </section>;
  if (compact) return <details className="rounded-lg">
    <summary className="min-h-10 cursor-pointer content-center rounded-lg border border-border bg-muted/20 px-3 text-xs font-semibold text-primary">
      {presentation.recommendation ? `Matching explanation · ${typeof presentation.fitScore === "number" ? `${presentation.fitScore}/100 · ` : ""}${recommendationLabel[presentation.recommendation]}` : "Historical matching explanation"}
    </summary>
    <div className="mt-2">{content}</div>
  </details>;
  return content;
}
