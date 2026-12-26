import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ManualJobAssessment from "@/components/ManualJobAssessment";
import type { Tables } from "@/integrations/supabase/types";

const profile = {
  preferred_titles: ["Software Engineer"],
  experience_level: "entry",
} as Tables<"candidate_profiles">;

describe("manual job assessment form", () => {
  it("collects a pasted listing and verified résumé text without a provider search", () => {
    const onSubmit = vi.fn();
    render(<ManualJobAssessment profile={profile} resumes={[]} isLoading={false} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByText("Assess a pasted job description"));
    fireEvent.change(screen.getByLabelText("Job title"), { target: { value: "Software Engineer" } });
    fireEvent.change(screen.getByLabelText("Company"), { target: { value: "Synthetic Company" } });
    fireEvent.change(screen.getByLabelText("Résumé or verified background"), { target: { value: "Synthetic verified Python, React, and SQL experience." } });
    fireEvent.change(screen.getByLabelText("Job description"), { target: { value: "Required: Python and React. Preferred: Docker. Build safe products with a collaborative engineering team." } });
    fireEvent.click(screen.getByRole("button", { name: "Assess and save this job" }));

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      assessmentMode: "manual",
      resumeText: "Synthetic verified Python, React, and SQL experience.",
      job: expect.objectContaining({ title: "Software Engineer", company: "Synthetic Company" }),
    }));
  });

  it("prevents a duplicate submit while the assessment is running", () => {
    render(<ManualJobAssessment profile={profile} resumes={[]} isLoading onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByText("Assess a pasted job description"));
    expect(screen.getByRole("button", { name: "Assessing…" })).toBeDisabled();
  });
});
