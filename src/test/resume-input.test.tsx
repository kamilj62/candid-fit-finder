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
});
