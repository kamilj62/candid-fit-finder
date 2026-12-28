import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ResumeInput from "@/components/ResumeInput";
import type { Tables } from "@/integrations/supabase/types";

const profile = {
  preferred_location: "Marina del Rey, CA",
  preferred_titles: ["Software Engineer"],
  experience_level: "entry",
  search_mode: "nearby",
} as Tables<"candidate_profiles">;

describe("job search geographic preferences", () => {
  it("preserves the profile location and submits the visible radius choice", () => {
    const onSubmit = vi.fn();
    render(<ResumeInput onSubmit={onSubmit} isLoading={false} profile={profile} resumes={[]} />);

    fireEvent.change(screen.getByLabelText("Résumé or background"), { target: { value: "Synthetic verified Python experience." } });
    fireEvent.change(screen.getByLabelText("Nearby search radius"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Find matching jobs" }));

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      location: "Marina del Rey, CA",
      radiusMiles: 10,
      searchMode: "nearby",
    }));
    expect(screen.getByText(/not a driving or transit estimate; your saved commute preference is unchanged/i)).toBeInTheDocument();
  });

  it("keeps manual selection as the default and enables automatic comparison only with stored résumé versions", () => {
    const onSubmit = vi.fn();
    const resume = { id: "resume-a", label: "Software", category: "Software Engineer", version: 1, resume_text: "Synthetic Python résumé.", is_default: true } as Tables<"resumes">;
    render(<ResumeInput onSubmit={onSubmit} isLoading={false} profile={profile} resumes={[resume]} />);
    expect(screen.getByLabelText("Résumé selection")).toHaveValue("manual");
    fireEvent.change(screen.getByLabelText("Résumé selection"), { target: { value: "automatic" } });
    fireEvent.click(screen.getByRole("button", { name: "Find matching jobs" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ resumeSelectionMode: "automatic", resumeId: "resume-a" }));
    expect(screen.getByText(/default résumé and up to four other active versions/i)).toBeInTheDocument();
  });

  it("warns when the five-version comparison bound omits older résumés", () => {
    const resumes = Array.from({ length: 6 }, (_, index) => ({
      id: `resume-${index}`, label: `Version ${index + 1}`, category: "Software Engineer", version: index + 1,
      resume_text: `Synthetic version ${index + 1}`, is_default: index === 0,
    })) as Tables<"resumes">[];
    render(<ResumeInput onSubmit={vi.fn()} isLoading={false} profile={profile} resumes={resumes} />);
    fireEvent.change(screen.getByLabelText("Résumé selection"), { target: { value: "automatic" } });
    expect(screen.getByText(/You have 6 active versions; older versions beyond the five-version comparison limit are not included/)).toBeInTheDocument();
  });
});
