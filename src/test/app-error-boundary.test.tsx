import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AppErrorBoundary from "@/components/AppErrorBoundary";

afterEach(() => vi.restoreAllMocks());

it("shows a recoverable workspace error instead of blanking the application", () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  function BrokenRoute(): never {
    throw new Error("synthetic route render failure");
  }

  render(<AppErrorBoundary><BrokenRoute /></AppErrorBoundary>);

  expect(screen.getByRole("alert")).toHaveTextContent("This page hit a problem");
  expect(screen.getByRole("button", { name: "Reload workspace" })).toBeInTheDocument();
});
