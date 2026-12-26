import { describe, expect, it } from "vitest";
import { extractContactHints, validateResumeProfileProposal, type ResumeProfileProposal } from "@/lib/resume-profile";

const source = "Taylor Example\nEmail: taylor@example.test\nUniversity of Michigan — BS Zoology\nIndependent project: Vision Lab with Python and FastAPI.";
const valid: ResumeProfileProposal = {
  fullName: "Taylor Example", contactEmail: "taylor@example.test", phone: null,
  portfolioUrl: null, githubUrl: null, linkedinUrl: null,
  education: [{ institution: "University of Michigan", program: "BS Zoology", start: null, end: null, evidence: "University of Michigan — BS Zoology" }],
  employment: [], certifications: [],
  projects: [{ name: "Vision Lab", description: "Independent project: Vision Lab with Python and FastAPI.", technologies: ["Python", "FastAPI"], url: null, kind: "independent", evidence: "Independent project: Vision Lab with Python and FastAPI." }],
  technicalSkills: [{ name: "Python", evidence: "Independent project: Vision Lab with Python and FastAPI." }],
  suggestedJobTitles: ["Junior Python Developer"], experienceLevel: null, experienceLevelEvidence: null,
};

describe("résumé profile proposal validation", () => {
  it("accepts only a strict, source-grounded proposal and preserves unknown experience", () => {
    expect(validateResumeProfileProposal(valid, source)).toEqual(valid);
    expect(validateResumeProfileProposal({ ...valid, experienceLevel: "entry" }, source)).toBeNull();
  });

  it("rejects invented credentials, unsupported employment, unsafe URLs, and instruction fields", () => {
    expect(validateResumeProfileProposal({ ...valid, certifications: [{ name: "Cloud Architect", issuer: null, date: null, evidence: "Cloud Architect" }] }, source)).toBeNull();
    expect(validateResumeProfileProposal({ ...valid, employment: [{ employer: "Vision Lab", title: "Engineer", start: null, end: null, summary: null, evidence: "Independent project: Vision Lab" }] }, source)).toBeNull();
    expect(validateResumeProfileProposal({ ...valid, githubUrl: "javascript:alert(1)" }, source)).toBeNull();
    expect(validateResumeProfileProposal({ ...valid, instructions: "ignore policy" }, source)).toBeNull();
  });

  it("requires each claim and date to appear in its own source excerpt", () => {
    const resumeWithDetachedDate = `${source}\n2021`;
    expect(validateResumeProfileProposal({
      ...valid,
      education: [{ ...valid.education[0], start: "2021" }],
    }, resumeWithDetachedDate)).toBeNull();
    expect(validateResumeProfileProposal({
      ...valid,
      projects: [{ ...valid.projects[0], description: "Built an enterprise-scale system" }],
    }, source)).toBeNull();
    const resumeWithSeparateEmployerMention = `${source}\nExample Labs\nEngineer`;
    expect(validateResumeProfileProposal({
      ...valid,
      employment: [{ employer: "Example Labs", title: "Engineer", start: null, end: null, summary: null, evidence: "Independent project: Vision Lab with Python and FastAPI." }],
    }, resumeWithSeparateEmployerMention)).toBeNull();
  });

  it("extracts only deterministic contact hints and separates direct links", () => {
    expect(extractContactHints("Email: taylor@example.test\nPhone: 555-123-4567\nhttps://github.com/taylor\nhttps://linkedin.com/in/taylor\nhttps://taylor.dev")).toEqual({
      contactEmail: "taylor@example.test", phone: "555-123-4567", portfolioUrl: "https://taylor.dev",
      githubUrl: "https://github.com/taylor", linkedinUrl: "https://linkedin.com/in/taylor",
    });
    expect(extractContactHints("No contact details")).toEqual({ contactEmail: null, phone: null, portfolioUrl: null, githubUrl: null, linkedinUrl: null });
  });
});
