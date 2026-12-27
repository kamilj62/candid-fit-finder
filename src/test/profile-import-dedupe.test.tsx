import { describe, expect, it } from "vitest";
import { conflictingImportFields, findExistingProfileDuplicates, findImportDuplicate, importRecordValues, mergeImportedRecord, reviewImportFields } from "@/features/agent/profile-import-dedupe";

describe("résumé import record deduplication", () => {
  it("matches education aliases, capitalization, punctuation, and date variations", () => {
    const existing = [{ institution: "University of Michigan", program: "B.S. in Zoology", degree_level: "bachelors", field_of_study: "Zoology", credential_type: "degree", end: "2024", verified: false }];
    const imported = { institution: "UNIV. OF MICHIGAN", program: "Bachelor of Science in Zoology", degree_level: "bachelors", field_of_study: "Zoology", credential_type: "degree", graduation_date: "2024-05-01" };
    const duplicate = findImportDuplicate("education", imported, existing);
    expect(duplicate?.index).toBe(0);
    const fields = conflictingImportFields("education", existing[0], importRecordValues("education", imported));
    expect(fields).toEqual([]);
    expect(findImportDuplicate("education", { institution: "Univ. of Mich.", program: "Bachelor of Science in Zoology", degree_level: "bachelors", field_of_study: "Zoology", credential_type: "degree" }, existing)?.index).toBe(0);
  });

  it("does not merge different credentials from the same institution", () => {
    const existing = [{ institution: "Example University", program: "Bachelor of Science in Biology", degree_level: "bachelors", field_of_study: "Biology", credential_type: "degree" }];
    expect(findImportDuplicate("education", { institution: "Example University", program: "Master of Science in Biology", degree_level: "masters", field_of_study: "Biology", credential_type: "degree" }, existing)).toBeNull();
    expect(findImportDuplicate("education", { institution: "Example University", program: "Bachelor of Arts in Biology", degree_level: "bachelors", field_of_study: "Biology", credential_type: "degree" }, existing)).toBeNull();
    expect(findImportDuplicate("education", { institution: "Example University", program: "Certificate in Data Analytics", degree_level: "unknown", field_of_study: "Data Analytics", credential_type: "certificate" }, existing)).toBeNull();
  });

  it("detects a field-only credential label as a possible duplicate without matching different explicit degree levels", () => {
    const bachelor = { institution: "Example University", program: "B.S. Zoology", degree_level: "bachelors", credential_type: "degree" };
    expect(findImportDuplicate("education", { institution: "Example University", program: "zoology", degree_level: "unknown", credential_type: "unknown" }, [bachelor])?.index).toBe(0);
    expect(findImportDuplicate("education", { institution: "Example University", program: "M.S. Zoology", degree_level: "masters", credential_type: "degree" }, [bachelor])).toBeNull();
    expect(findImportDuplicate("education", { institution: "Example University", program: "zoology", degree_level: "masters", credential_type: "degree" }, [bachelor])).toBeNull();
  });

  it("finds duplicates already accumulated across repeated résumé imports, including legacy wording", () => {
    const profile = {
      education: [
        { institution: "Massachusetts Institute of Technology", program: "B.S. Computer Science", degree_level: "bachelors", field_of_study: "Computer Science", verified: true },
        { institution: "MIT", program: "Bachelor of Science in Computer Science", degree_level: "bachelors", field_of_study: "Computer Science", confirmation_status: "unconfirmed", source: "resume_import" },
        { institution: "MIT", program: "BS Computer Science", degree_level: "bachelors", field_of_study: "Computer Science", confirmation_status: "unconfirmed", source: "resume_import" },
        { institution: "Example College", program: "Certificate in Accounting", credential_type: "certificate" },
      ],
    };
    expect(findExistingProfileDuplicates(profile)).toEqual([
      expect.objectContaining({ kind: "education", firstIndex: 0, secondIndex: 1 }),
      expect.objectContaining({ kind: "education", firstIndex: 0, secondIndex: 2 }),
    ]);
    expect(findImportDuplicate("education", { institution: "MIT", program: "Bachelor's degree in Computer Science", degree_level: "bachelors", field_of_study: "Computer Science", credential_type: "degree" }, profile.education)?.index).toBe(1);
  });

  it("surfaces conflicting values and retains confirmed information during a reviewed merge", () => {
    const existing = { institution: "Example University", program: "Bachelor of Science in Biology", degree_level: "bachelors", field_of_study: "Biology", credential_type: "degree", graduation_date: "2022", confirmation_status: "confirmed", verified: true };
    const imported = { institution: "Example University", program: "Bachelor of Science in Zoology", degree_level: "bachelors", field_of_study: "Zoology", credential_type: "degree", graduation_date: "2022-05-01", evidence: "Synthetic source evidence", verified: false, confirmation_status: "unconfirmed" };
    const fields = conflictingImportFields("education", existing, importRecordValues("education", imported));
    expect(fields).toContain("field_of_study");
    const merged = mergeImportedRecord(existing, imported, { confirmed: true, choices: { field_of_study: "import", graduation_date: "import" } });
    expect(merged).toMatchObject({ field_of_study: "Biology", graduation_date: "2022", confirmation_status: "confirmed", verified: true });
  });

  it("uses a more precise matching date without changing confirmation state, and lets users resolve unconfirmed conflicts", () => {
    const legacy = { institution: "Example University", program: "B.S. Biology", degree_level: "bachelors", field_of_study: "Biology", credential_type: "degree", end: "2022", verified: false };
    const newer = { institution: "Example University", program: "Bachelor of Science in Biology", degree_level: "bachelors", field_of_study: "Biology", credential_type: "degree", end: "2022-05-01", confirmation_status: "unconfirmed" };
    const notApproved = mergeImportedRecord(legacy, newer, { confirmed: false });
    expect(notApproved.end).toBe("2022");
    const merged = mergeImportedRecord(legacy, newer, { confirmed: false, choices: { end: "import" } });
    expect(merged.end).toBe("2022-05-01");
    expect(merged.confirmation_status).toBe("unconfirmed");
    const conflict = mergeImportedRecord({ ...legacy, field_of_study: "Biology" }, { ...newer, field_of_study: "Zoology" }, { confirmed: false, choices: { field_of_study: "import" } });
    expect(conflict.field_of_study).toBe("Zoology");
    expect(conflict.verified).toBe(false);
    const namedMonth = mergeImportedRecord(legacy, { ...newer, end: "May 2022" }, { confirmed: false, choices: { end: "import" } });
    expect(namedMonth.end).toBe("May 2022");
  });

  it("treats unknown and unspecified values as missing, and requires reviewed choices to fill confirmed records", () => {
    const confirmed = { institution: "Example University", program: "B.S. Biology", degree_level: "bachelors", credential_type: "degree", field_of_study: "unknown", enrollment_status: "unspecified", confirmation_status: "confirmed", verified: true };
    const incoming = { institution: "Univ Example", program: "Bachelor of Science in Biology", degree_level: "bachelors", credential_type: "degree", field_of_study: "Biology", enrollment_status: "not_stated" };
    const fields = reviewImportFields("education", confirmed, incoming);
    expect(fields).toEqual([expect.objectContaining({ key: "field_of_study", kind: "missing", incoming: "Biology" })]);
    expect(conflictingImportFields("education", confirmed, incoming)).toEqual([]);
    expect(mergeImportedRecord(confirmed, incoming, { confirmed: true, choices: { field_of_study: "import" } })).toMatchObject({ field_of_study: "unknown", confirmation_status: "confirmed", verified: true });
    expect(mergeImportedRecord(confirmed, incoming, { confirmed: true, choices: { field_of_study: "import" }, confirmImported: true })).toMatchObject({ field_of_study: "Biology", confirmation_status: "confirmed", verified: true });
    expect(reviewImportFields("education", { credential_type: "unknown" }, { credential_type: "degree" })).toEqual([expect.objectContaining({ key: "credential_type", kind: "missing" })]);
  });

  it("deduplicates employment, certifications, and projects within their own categories", () => {
    expect(findImportDuplicate("employment", { employer: "Example Labs, Inc.", title: "Software Engineer" }, [{ organization: "Example Labs Inc", title: "Software Engineer" }])?.index).toBe(0);
    expect(findImportDuplicate("employment", { employer: "Example Labs, Inc.", title: "Software Engineer", start: "2023", end: "2024" }, [{ organization: "Example Labs Inc", title: "Software Engineer", start: "2018", end: "2020" }])).toBeNull();
    expect(findImportDuplicate("certification", { name: "AWS Certified Cloud Practitioner", issuer: "Amazon Web Services" }, [{ name: "AWS Certified Cloud Practitioner!", issuer: "Amazon Web Services, Inc." }])?.index).toBe(0);
    expect(findImportDuplicate("project", { name: "Vision Assistant", url: "https://example.test/vision" }, [{ name: "Vision Assistant App", url: "https://example.test/vision/" }])?.index).toBe(0);
    expect(findImportDuplicate("project", { name: "Vision Assistant", url: "" }, [{ name: "Vision Assistant App", url: "" }])?.index).toBe(0);
  });
});
