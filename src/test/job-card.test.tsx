import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import JobCard, { type Job } from "@/components/JobCard";

const job: Job = {
  title: "Example Software Engineer",
  company: "Example Company",
  location: "Los Angeles, CA",
  fitScore: 76,
  reasons: ["Python aligns"],
  gaps: [],
  recommendation: "apply",
};

describe("JobCard recommendation labels", () => {
  it("uses the apply-first label and estimated fit wording", () => {
    render(<JobCard job={job} rank={1} />);
    expect(screen.getByText("Apply first")).toBeInTheDocument();
    expect(screen.getByText("Estimated fit · Good Fit")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Estimated fit 76 out of 100/ })).toBeInTheDocument();
  });

  it("labels incomplete and low-score recommendations distinctly", () => {
    const { rerender } = render(<JobCard job={{ ...job, fitScore: 57, recommendation: "maybe" }} rank={1} />);
    expect(screen.getByText("Review fit")).toBeInTheDocument();

    rerender(<JobCard job={{ ...job, fitScore: 18, recommendation: "skip" }} rank={1} />);
    expect(screen.getByText("Not recommended")).toBeInTheDocument();
  });

  it("shows Himalayas attribution and keeps the provider applicationLink byte-for-byte", () => {
    const applicationLink = "https://jobs.example.test/role?source=himalayas&token=%2f";
    const sourceLink = "https://himalayas.app/companies/example/jobs/role";
    render(<JobCard job={{ ...job, source: "Himalayas", sourceAttribution: "Himalayas", sourceUrl: sourceLink, applicationUrl: applicationLink }} rank={1} />);
    expect(screen.getByRole("link", { name: "Source · Himalayas" })).toHaveAttribute("href", sourceLink);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByRole("link", { name: "Apply via Himalayas" })).toHaveAttribute("href", applicationLink);
  });
});
