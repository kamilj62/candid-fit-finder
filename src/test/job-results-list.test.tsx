import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import JobResultsList from "@/components/JobResultsList";
import type { Job } from "@/components/JobCard";

const job = (title: string, recommendation: Job["recommendation"]): Job => ({
  externalId: title,
  title,
  company: "Synthetic Employer",
  location: "Remote",
  description: "Synthetic job description.",
  fitScore: recommendation === "apply" ? 82 : 58,
  recommendation,
  reasons: ["Synthetic matching evidence"],
  gaps: [],
});

describe("JobResultsList recommendation groups", () => {
  it("shows recommended and review-required results separately and keeps not-recommended jobs collapsed", () => {
    render(<JobResultsList
      jobs={[job("Recommended Software Engineer", "apply"), job("Review Python Developer", "maybe")]}
      notRecommendedJobs={[job("Not Recommended Staff Engineer", "skip")]}
    />);

    expect(screen.getByRole("heading", { name: "Recommended" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Review required" })).toBeTruthy();
    expect(screen.getByText("2 opportunities for review")).toBeTruthy();
    const details = screen.getByText("Skip recommendations · 1").closest("details");
    expect(details?.open).toBe(false);
    fireEvent.click(screen.getByText("Skip recommendations · 1"));
    expect(details?.open).toBe(true);
    expect(screen.getByText("Not Recommended Staff Engineer")).toBeTruthy();
  });

  it("shows the not-recommended stream by itself when there are no primary matches", () => {
    render(<JobResultsList jobs={[]} notRecommendedJobs={[job("Incompatible Role", "skip")]} />);
    expect(screen.queryByText(/opportunities for review/)).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("No suitable matches were found");
    expect(screen.getByText("Skip recommendations · 1")).toBeTruthy();
  });
});
