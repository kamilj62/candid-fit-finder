import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EstimatedFitIndicator } from "@/components/EstimatedFitIndicator";

describe("EstimatedFitIndicator", () => {
  it("exposes a heuristic explanation and renders a score-proportional arc", () => {
    render(<EstimatedFitIndicator score={76} recommendation="apply" />);

    const indicator = screen.getByRole("img", {
      name: "Estimated fit 76 out of 100. Heuristic score, not a hiring probability.",
    });
    const arc = indicator.querySelector("[data-fit-progress]");

    expect(arc).toHaveAttribute("stroke", "#047857");
    expect(Number(arc?.getAttribute("stroke-dashoffset"))).toBeCloseTo(2 * Math.PI * 19 * 0.24);
  });

  it("uses accessible recommendation colors for review and low-fit results", () => {
    const { rerender } = render(<EstimatedFitIndicator score={57} recommendation="maybe" />);
    let arc = screen.getByRole("img").querySelector("[data-fit-progress]");
    expect(arc).toHaveAttribute("stroke", "#b45309");

    rerender(<EstimatedFitIndicator score={18} recommendation="skip" />);
    arc = screen.getByRole("img").querySelector("[data-fit-progress]");
    expect(arc).toHaveAttribute("stroke", "#be123c");
  });
});
