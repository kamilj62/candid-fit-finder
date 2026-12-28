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
  const currentStatus = screen.getByRole("combobox", { name: "Are you currently enrolled in a college or university degree program?" });
  expect(screen.queryByRole("combobox", { name: "What level is your current degree program?" })).not.toBeInTheDocument();
  fireEvent.change(currentStatus, { target: { value: "confirmed" } });
  fireEvent.change(screen.getByRole("combobox", { name: "What level is your current degree program?" }), { target: { value: "doctoral" } });
  fireEvent.change(screen.getByRole("textbox", { name: "What is your field of study?" }), { target: { value: "Economics" } });
  // Editing a confirmed claim requires the user to confirm the revised value.
  fireEvent.change(currentStatus, { target: { value: "confirmed" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Have you recently graduated from a degree program?" }), { target: { value: "confirmed" } });
  fireEvent.change(screen.getByRole("combobox", { name: "What level was the completed degree?" }), { target: { value: "masters" } });
  fireEvent.change(screen.getByLabelText("When did you graduate? (optional)"), { target: { value: "2025-06-01" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Have you recently graduated from a degree program?" }), { target: { value: "confirmed" } });
  fireEvent.change(screen.getByRole("combobox", { name: "How many years of relevant professional experience do you have?" }), { target: { value: "confirmed" } });
  fireEvent.change(screen.getByLabelText("Years (enter 0 if none; leave unknown if you’re unsure)"), { target: { value: "2.5" } });
  fireEvent.change(screen.getByRole("combobox", { name: "How many years of relevant professional experience do you have?" }), { target: { value: "confirmed" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Have you listed all your completed college or university degrees?" }));
  fireEvent.click(screen.getByText("Federal hiring details (optional)"));
  fireEvent.change(screen.getByRole("combobox", { name: "Citizenship or work eligibility for federal roles" }), { target: { value: "us_citizen" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Current security clearance (if you choose to provide it)" }), { target: { value: "secret" } });
  fireEvent.submit(first.container.querySelector("form")!);

  await waitFor(() => expect(profileState.save).toHaveBeenCalledTimes(1));
  expect(profileState.data?.eligibility).toEqual({
    education_history_complete: true,
    current_enrollment: { status: "confirmed", degree_level: "doctoral", field_of_study: "Economics" },
    recent_graduate: { status: "confirmed", degree_level: "masters", field_of_study: "", graduation_date: "2025-06-01" },
    professional_experience_years: { status: "confirmed", years: 2.5 },
    federal: { citizenship: "us_citizen", veteran: "unknown", federal_employment: "unknown", clearance: "secret" },
  });

  first.unmount();
  render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  expect(screen.getByRole("combobox", { name: "Are you currently enrolled in a college or university degree program?" })).toHaveValue("confirmed");
  expect(screen.getByRole("combobox", { name: "What level is your current degree program?" })).toHaveValue("doctoral");
  expect(screen.getByRole("textbox", { name: "What is your field of study?" })).toHaveValue("Economics");
  expect(screen.getByRole("combobox", { name: "Have you recently graduated from a degree program?" })).toHaveValue("confirmed");
  expect(screen.getByLabelText("When did you graduate? (optional)")).toHaveValue("2025-06-01");
  expect(screen.getByRole("combobox", { name: "How many years of relevant professional experience do you have?" })).toHaveValue("confirmed");
  expect(screen.getByLabelText("Years (enter 0 if none; leave unknown if you’re unsure)")).toHaveValue(2.5);
  expect(screen.getByRole("checkbox", { name: "Have you listed all your completed college or university degrees?" })).toBeChecked();
  fireEvent.click(screen.getByText("Federal hiring details (optional)"));
  expect(screen.getByRole("combobox", { name: "Citizenship or work eligibility for federal roles" })).toHaveValue("us_citizen");
  expect(screen.getByRole("combobox", { name: "Current security clearance (if you choose to provide it)" })).toHaveValue("secret");
});

function legacyDuplicateProfile() {
  const education = [
    { institution: "University of Example", program: "zoology", degree_level: "unknown", field_of_study: "unknown", credential_type: "unknown", end: "2020", verified: true },
    { institution: "Univ. Example", program: "B.S. Zoology", degree_level: "bachelors", field_of_study: "Zoology", credential_type: "degree", graduation_date: "2020-05-15", verified: false, confirmation_status: "unconfirmed" },
    { institution: "University of Example", program: "Certificate in Data Analytics", degree_level: "unknown", field_of_study: "Data Analytics", credential_type: "certificate", end: "2021", verified: false },
    { institution: "Univ Example", program: "Data Analytics Certificate", degree_level: "unknown", field_of_study: "Data Analytics", credential_type: "certificate", end: "2021", verified: false, confirmation_status: "unconfirmed" },
    { institution: "Sample Institute", program: "Master of Science Computer Science", degree_level: "masters", field_of_study: "Computer Science", credential_type: "degree", end: "2024", verified: true },
    { institution: "Sample Inst.", program: "M.S. in Computer Science", degree_level: "masters", field_of_study: "Computer Science", credential_type: "degree", end: "2024", verified: false, confirmation_status: "unconfirmed" },
  ];
  return { preferred_titles: [], technical_skills: [], education, employment: [], certifications: [], projects: [], eligibility: {} };
}

it("lets the user review and save merges for existing profile duplicates while preserving confirmed values", async () => {
  profileState.data = legacyDuplicateProfile();
  render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Review 3 possible duplicates" }));
  expect(screen.getAllByText(/Possible education duplicate/)).toHaveLength(3);
  expect(screen.getAllByRole("checkbox", { name: "Merge this pair when I save the profile" })).toHaveLength(3);
  fireEvent.change(screen.getByRole("combobox", { name: "Value to keep for field_of_study in education:0:1" }), { target: { value: "import" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Value to keep for degree_level in education:0:1" }), { target: { value: "import" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Value to keep for credential_type in education:0:1" }), { target: { value: "import" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Value to keep for graduation_date in education:0:1" }), { target: { value: "import" } });
  expect(screen.getByRole("checkbox", { name: /I reviewed the selected second-record values and confirm/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed the selected second-record values and confirm/ }));
  for (const [index, checkbox] of screen.getAllByRole("checkbox", { name: "Merge this pair when I save the profile" }).entries()) {
    expect(checkbox, `duplicate pair ${index}`).toBeEnabled();
    fireEvent.click(checkbox);
  }
  expect(profileState.save).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(profileState.save).toHaveBeenCalledTimes(1));
  const saved = profileState.save.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(saved.education).toHaveLength(3);
  expect(saved.education).toEqual(expect.arrayContaining([
    expect.objectContaining({ institution: "University of Example", program: "zoology", field_of_study: "Zoology", degree_level: "bachelors", credential_type: "degree", verified: true, confirmation_status: "confirmed", end: "2020", graduation_date: "2020-05-15" }),
    expect.objectContaining({ institution: "University of Example", credential_type: "certificate", program: "Certificate in Data Analytics" }),
    expect.objectContaining({ institution: "Sample Institute", program: "Master of Science Computer Science", verified: true, confirmation_status: "confirmed" }),
  ]));
});

it("does not merge different credentials from the same institution", () => {
  profileState.data = {
    preferred_titles: [], technical_skills: [], employment: [], certifications: [], projects: [], eligibility: {},
    education: [
      { institution: "Example University", program: "Bachelor of Arts in Biology", degree_level: "bachelors", field_of_study: "Biology", credential_type: "degree", verified: true },
      { institution: "Example University", program: "Certificate in Data Analytics", degree_level: "unknown", field_of_study: "Data Analytics", credential_type: "certificate", verified: false },
    ],
  };
  render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  expect(screen.queryByRole("button", { name: /Review .* possible duplicate/ })).not.toBeInTheDocument();
  expect(screen.getAllByRole("group", { name: /Education record/ })).toHaveLength(2);
});

it("cancels duplicate review without removing rows and surfaces conflicting dates before approval", async () => {
  profileState.data = {
    preferred_titles: [], technical_skills: [], employment: [], certifications: [], projects: [], eligibility: {},
    education: [
      { institution: "Example University", program: "B.S. Biology", degree_level: "bachelors", field_of_study: "Biology", credential_type: "degree", graduation_date: "2020", verified: false },
      { institution: "Univ Example", program: "Bachelor of Science in Biology", degree_level: "bachelors", field_of_study: "Biology", credential_type: "degree", graduation_date: "2022", verified: false, confirmation_status: "unconfirmed" },
    ],
  };
  const view = render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Review 1 possible duplicate" }));
  expect(screen.getByText(/graduation date ·/i)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel duplicate review" }));
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(profileState.save).toHaveBeenCalledTimes(1));
  expect(profileState.save.mock.calls[0]?.[0]).toMatchObject({ education: expect.arrayContaining([expect.objectContaining({ graduation_date: "2020" }), expect.objectContaining({ graduation_date: "2022" })]) });

  view.unmount();
  profileState.save.mockClear();
  render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Review 1 possible duplicate" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Value to keep for graduation_date in education:0:1" }), { target: { value: "import" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Merge this pair when I save the profile" }));
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(profileState.save).toHaveBeenCalledTimes(1));
  expect(profileState.save.mock.calls[0]?.[0]).toMatchObject({ education: [expect.objectContaining({ graduation_date: "2022", confirmation_status: "unconfirmed", verified: false })] });
});
