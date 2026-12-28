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

  it("identifies the nearest USAJOBS duty station, preserves other stations, and keeps pay periods separate", () => {
    render(<JobCard job={{ ...job,
      source: "USAJOBS", sourceAttribution: "USAJOBS", sourceUrl: "https://www.usajobs.gov/job/123",
      applicationUrl: "https://apply.example.test/job/123", locationDistanceStatus: "verified",
      nearestDutyStation: "Los Angeles, CA", nearestDutyStationMiles: 8.4,
      dutyStations: [{ name: "Los Angeles, CA" }, { name: "Washington, DC" }],
      salaryRanges: [
        { minimum: 80000, maximum: 110000, currency: "USD", period: "Per Year" },
        { minimum: 50, maximum: 70, currency: "USD", period: "Per Hour" },
      ],
      providerMetadata: { provider: "usajobs", remoteStateRestrictions: ["California", "Oregon"] },
    }} rank={1} />);
    expect(screen.getByText(/Nearest verified duty station · Los Angeles, CA · 8.4 mi straight-line distance · not a commute estimate/)).toBeInTheDocument();
    expect(screen.getByText("$80,000 - $110,000 / Per Year; $50 - $70 / Per Hour")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText(/All announced duty stations/)).toBeInTheDocument();
    expect(screen.getByText("Los Angeles, CA; Washington, DC")).toBeInTheDocument();
    expect(screen.getByText("Candidate Fit Finder is not affiliated with or endorsed by OPM.")).toBeInTheDocument();
    expect(screen.getByText("Remote work restricted to · California, Oregon")).toBeInTheDocument();
  });
});
