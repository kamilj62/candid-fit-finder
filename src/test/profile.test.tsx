import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ProfilePage from "@/features/agent/profile";

const profileState = vi.hoisted(() => ({ data: null as Record<string, unknown> | null, save: vi.fn() }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ upsert: async (payload: Record<string, unknown>) => {
      profileState.save(payload);
      profileState.data = { ...payload, updated_at: `saved-${profileState.save.mock.calls.length}` };
      return { error: null };
    } }),
  },
}));
vi.mock("@/features/agent/data", () => ({
  messageFor: () => "",
  useAccount: () => ({ id: "fixture-owner", email: "owner@example.test" }),
  useRefreshWorkspace: () => vi.fn(),
  useProfile: () => ({
    data: profileState.data,
  }),
}));

beforeEach(() => {
  profileState.save.mockClear();
  profileState.data = {
    preferred_titles: [], technical_skills: [], education: [{ organization: "Example University", title: "Mathematics", verified: true }],
    employment: [{ organization: "Example Labs", title: "Engineer", verified: true }], eligibility: {},
  };
});

it("requires verification again after editing a verified history record", () => {
  render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  const education = within(screen.getByRole("group", { name: "Education record 1" }));
  const employment = within(screen.getByRole("group", { name: "Experience record 1" }));
  const educationStatus = education.getByRole("combobox", { name: "Information status" });
  const employmentStatus = employment.getByRole("combobox", { name: "Information status" });
  expect(educationStatus).toHaveValue("confirmed");
  expect(employmentStatus).toHaveValue("confirmed");

  fireEvent.change(employment.getByRole("textbox", { name: "Role or project title" }), { target: { value: "Senior Engineer" } });
  expect(employmentStatus).toHaveValue("unconfirmed");
  expect(educationStatus).toHaveValue("confirmed");
  fireEvent.change(employmentStatus, { target: { value: "contradicted" } });
  expect(employmentStatus).toHaveValue("contradicted");
});

it("saves and reloads confirmed eligibility fields from the profile", async () => {
  const first = render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  const currentStatus = screen.getByRole("combobox", { name: "Current enrollment declaration" });
  fireEvent.change(screen.getByRole("combobox", { name: "Current degree level" }), { target: { value: "doctoral" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Current field of study" }), { target: { value: "Economics" } });
  fireEvent.change(currentStatus, { target: { value: "confirmed" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Recently completed degree level" }), { target: { value: "masters" } });
  fireEvent.change(screen.getByLabelText("Graduation date"), { target: { value: "2025-06-01" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Recent graduate declaration" }), { target: { value: "confirmed" } });
  fireEvent.change(screen.getByLabelText("Confirmed professional years"), { target: { value: "2.5" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Professional experience duration status" }), { target: { value: "confirmed" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "I have listed all completed degrees in my education history" }));
  fireEvent.submit(first.container.querySelector("form")!);

  await waitFor(() => expect(profileState.save).toHaveBeenCalledTimes(1));
  expect(profileState.data?.eligibility).toEqual({
    education_history_complete: true,
    current_enrollment: { status: "confirmed", degree_level: "doctoral", field_of_study: "Economics" },
    recent_graduate: { status: "confirmed", degree_level: "masters", field_of_study: "", graduation_date: "2025-06-01" },
    professional_experience_years: { status: "confirmed", years: 2.5 },
  });

  first.unmount();
  render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  expect(screen.getByRole("combobox", { name: "Current enrollment declaration" })).toHaveValue("confirmed");
  expect(screen.getByRole("combobox", { name: "Current degree level" })).toHaveValue("doctoral");
  expect(screen.getByRole("textbox", { name: "Current field of study" })).toHaveValue("Economics");
  expect(screen.getByRole("combobox", { name: "Recent graduate declaration" })).toHaveValue("confirmed");
  expect(screen.getByLabelText("Graduation date")).toHaveValue("2025-06-01");
  expect(screen.getByRole("combobox", { name: "Professional experience duration status" })).toHaveValue("confirmed");
  expect(screen.getByLabelText("Confirmed professional years")).toHaveValue(2.5);
  expect(screen.getByRole("checkbox", { name: "I have listed all completed degrees in my education history" })).toBeChecked();
});
