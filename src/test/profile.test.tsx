import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ProfilePage from "@/features/agent/profile";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/features/agent/data", () => ({
  messageFor: () => "",
  useAccount: () => ({ id: "fixture-owner", email: "owner@example.test" }),
  useRefreshWorkspace: () => vi.fn(),
  useProfile: () => ({
    data: {
      preferred_titles: [],
      technical_skills: [],
      education: [{ organization: "Example University", title: "Mathematics", verified: true }],
      employment: [{ organization: "Example Labs", title: "Engineer", verified: true }],
    },
  }),
}));

it("requires verification again after editing a verified history record", () => {
  render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  const education = within(screen.getByRole("group", { name: "Education record 1" }));
  const employment = within(screen.getByRole("group", { name: "Experience record 1" }));
  const educationVerified = education.getByRole("checkbox", { name: "I verified these details" });
  const employmentVerified = employment.getByRole("checkbox", { name: "I verified these details" });
  expect(educationVerified).toBeChecked();
  expect(employmentVerified).toBeChecked();

  fireEvent.change(employment.getByRole("textbox", { name: "Role or project title" }), { target: { value: "Senior Engineer" } });
  expect(employmentVerified).not.toBeChecked();
  expect(educationVerified).toBeChecked();
  fireEvent.click(employmentVerified);
  expect(employmentVerified).toBeChecked();
});
