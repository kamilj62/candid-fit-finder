import { describe, expect, it, vi } from "vitest";
import { detectResumeSections, extractEducationSourceRecords, extractExplicitEducationRecords, extractExplicitProjectRecords, parseResumeProfile, RESUME_PARSER_REVISION, RESUME_PROFILE_CORRECTIVE_PROMPT, RESUME_PROFILE_SYSTEM_PROMPT } from "../supabase/functions/_shared/resume-parser.ts";
import { AIProviderError, type AIProvider } from "../supabase/functions/_shared/ai-provider.ts";
import { validateResumeProfileProposal } from "../shared/resume-profile.ts";

const source = "Synthetic Candidate\nExample University — BS Computer Science\nIndependent project: Demo built with Python.";
const valid = {
  fullName: "Synthetic Candidate", contactEmail: null, phone: null, portfolioUrl: null, githubUrl: null, linkedinUrl: null,
  education: [{ institution: "Example University", program: "BS Computer Science", start: null, end: null, evidence: "Example University — BS Computer Science" }],
  employment: [], certifications: [], projects: [{ name: "Demo", description: "Independent project: Demo built with Python.", technologies: ["Python"], url: null, kind: "independent", evidence: "Independent project: Demo built with Python." }],
  technicalSkills: [{ name: "Python", evidence: "Independent project: Demo built with Python." }], suggestedJobTitles: [], experienceLevel: null, experienceLevelEvidence: null,
};

function provider(outputs: string[]): AIProvider & { generateStructured: ReturnType<typeof vi.fn> } {
  const generateStructured = vi.fn(async () => outputs.shift() ?? "{}");
  return { kind: "ollama", generateStructured };
}

describe("bounded résumé extraction correction", () => {
  it("segments ordinary multi-line education records into exact original-source spans", () => {
    const ordinary = "EDUCATION\nSample University — B.S. Biology, 2020\nSample Extension — Full Stack Certificate, 2024";
    const spans = extractEducationSourceRecords(ordinary);
    expect(spans.map(({ text }) => text)).toEqual([
      "Sample University — B.S. Biology, 2020",
      "Sample Extension — Full Stack Certificate, 2024",
    ]);
    expect(spans.every(({ start, end, text: excerpt }) => ordinary.slice(start, end) === excerpt)).toBe(true);
  });

  it("segments three education and training records from one flattened PDF line without institution-specific rules", () => {
    const flattened = "EDUCATION Sample Training Institute AI/ML Engineering Program | 2025–2026, Completed Sample Extension Full Stack Development Certificate | 2024 Sample University B.S. Biology";
    const spans = extractEducationSourceRecords(flattened);
    expect(spans.map(({ text }) => text)).toEqual([
      "Sample Training Institute AI/ML Engineering Program | 2025–2026, Completed",
      "Sample Extension Full Stack Development Certificate | 2024",
      "Sample University B.S. Biology",
    ]);
    expect(spans.every(({ start, end, text: excerpt }) => flattened.slice(start, end) === excerpt)).toBe(true);
  });

  it("associates explicitly listed technologies only when they occur in each project's own source evidence", () => {
    const source = "TECHNICAL SKILLS: Python, Gemini, Gradio, Docker, AWS EC2, Cloudflare Tunnel\nPROJECTS: Voice Helper — GenAI voice tool Python, Gemini.";
    const records = extractExplicitProjectRecords(source);
    expect(records).toHaveLength(1);
    expect(records[0].technologies).toEqual(["Python", "Gemini"]);
    expect(records[0].evidence).not.toContain("Gradio");
  });

  it("recovers same-line project technologies from validated skill candidates only inside their own source spans", async () => {
    const source = "TECHNICAL SKILLS: Python, Gemini, Gradio, Docker, AWS EC2, Cloudflare Tunnel\nPROJECTS\nVoice Helper — Python, Gemini, Gradio, Docker\nCareer Portal — React, TypeScript, Next.js";
    const skills = ["Docker", "Cloudflare Tunnel"].map((name) => ({ name, evidence: "TECHNICAL SKILLS: Python, Gemini, Gradio, Docker, AWS EC2, Cloudflare Tunnel" }));
    const baseline = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: skills };
    const focused = {
      education: [], certifications: [], projects: [
        { name: "Voice Helper", technologies: [], url: null, sourceLineStart: 1, sourceLineEnd: 1 },
        { name: "Career Portal", technologies: [], url: null, sourceLineStart: 2, sourceLineEnd: 2 },
      ],
    };
    const result = await parseResumeProfile(provider([JSON.stringify(baseline), JSON.stringify(focused)]), source, { strategy: "section-aware" });
    expect(result.proposal.projects.map(({ name, technologies }) => ({ name, technologies }))).toEqual([
      { name: "Voice Helper", technologies: ["Python", "Gemini", "Gradio", "Docker"] },
      { name: "Career Portal", technologies: ["React", "TypeScript", "Next.js"] },
    ]);
  });

  it("rejects completion words as dates and experience categories not supported by evidence", () => {
    const source = "Synthetic Candidate. Example University B.S. Biology, 2020. Lab Assistant at Example Clinic. Python.";
    const base = { ...valid, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const invalidEducation = { ...base, education: [{ institution: "Example University", program: "B.S. Biology", start: null, end: "Completed", evidence: source }] };
    expect(validateResumeProfileProposal(invalidEducation, source)).toBeNull();
    const unsupportedVolunteer = { ...base, employment: [{ employer: "Example Clinic", title: "Lab Assistant", start: null, end: null, summary: null, experienceType: "volunteer", technologies: ["Python"], evidence: source }] };
    expect(validateResumeProfileProposal(unsupportedVolunteer, source)).toBeNull();
    const ambiguousEmployee = { ...base, employment: [{ employer: "Example Clinic", title: "Lab Assistant", start: null, end: null, summary: null, experienceType: "employee", technologies: [], evidence: "Lab Assistant at Example Clinic" }] };
    expect(validateResumeProfileProposal(ambiguousEmployee, source)).toBeNull();
  });

  it("focuses education spans when a flattened source contains more records than the baseline and derives dates/status from exact source", async () => {
    const flattened = "EDUCATION Sample Training Institute AI/ML Engineering Program | 2025–2026, Completed Sample Extension Full Stack Development Certificate | 2024 Sample University B.S. Biology";
    const sampleEducation = extractEducationSourceRecords(flattened);
    const baseline = {
      ...valid, fullName: null, employment: [], projects: [], certifications: [], technicalSkills: [],
      education: [
        { institution: "Sample Extension", program: "Full Stack Development Certificate", start: null, end: null, evidence: sampleEducation[1].text },
        { institution: "Sample University", program: "B.S. Biology", start: null, end: null, evidence: sampleEducation[2].text },
      ],
    };
    const focused = {
      education: sampleEducation.map(({ id }) => ({ sourceRecordId: id,
        institution: id === 1 ? "Sample Training Institute" : id === 2 ? "Sample Extension" : "Sample University",
        program: id === 1 ? "AI/ML Engineering" : id === 2 ? "Full Stack Development" : "B.S. Biology",
      })),
      certifications: [], projects: [],
    };
    let diagnostics: unknown;
    const subject = provider([JSON.stringify(baseline), JSON.stringify(focused)]);
    const result = await parseResumeProfile(subject, flattened, { strategy: "section-aware", onDiagnostics: (value) => { diagnostics = value; } });
    expect(result.proposal.education.map(({ institution, program, start, end, dateText, credentialType, completionStatus, degreeLevel, fieldOfStudy, enrollmentStatus, graduationDate }) => ({ institution, program, start, end, dateText, credentialType, completionStatus, degreeLevel, fieldOfStudy, enrollmentStatus, graduationDate }))).toEqual([
      { institution: "Sample Extension", program: "Full Stack Development Certificate", start: null, end: null, dateText: "2024", credentialType: "certificate", completionStatus: "not_stated", degreeLevel: "unknown", fieldOfStudy: null, enrollmentStatus: "unknown", graduationDate: null },
      { institution: "Sample University", program: "B.S. Biology", start: null, end: null, dateText: null, credentialType: "degree", completionStatus: "not_stated", degreeLevel: "bachelors", fieldOfStudy: "Biology", enrollmentStatus: "unknown", graduationDate: null },
      { institution: "Sample Training Institute", program: "AI/ML Engineering Program", start: "2025", end: "2026", dateText: "2025–2026", credentialType: "professional_training", completionStatus: "completed", degreeLevel: "unknown", fieldOfStudy: null, enrollmentStatus: "completed", graduationDate: null },
    ]);
    expect(result.proposal.certifications).toEqual([]);
    expect(result.proposal.education.every((item) => flattened.includes(item.evidence))).toBe(true);
    expect(result.unresolvedCategories).toEqual([]);
    expect(diagnostics).toMatchObject({ educationCoverage: { expectedRecords: 3, sourceSegments: 3, baselineMatchedRecords: 2, focused: true, finalMatchedRecords: 3, unresolved: false } });
    expect(JSON.stringify(diagnostics)).not.toContain("Sample Training Institute");
  });

  it("extracts degree level, field, and an explicitly stated graduation date without inventing completion dates", async () => {
    const source = "EDUCATION\nExample University — Bachelor of Science in Computer Science, graduated May 2024\nCommunity College — Associate of Arts in History";
    const records = extractEducationSourceRecords(source);
    const baseline = {
      ...valid, fullName: null, employment: [], projects: [], certifications: [], technicalSkills: [],
      education: [
        { institution: "Example University", program: "Bachelor of Science in Computer Science", start: null, end: null, evidence: records[0].text },
        { institution: "Community College", program: "Associate of Arts in History", start: null, end: null, evidence: records[1].text },
      ],
    };
    const result = await parseResumeProfile(provider([JSON.stringify(baseline)]), source, { strategy: "section-aware" });
    expect(result.proposal.education.map(({ degreeLevel, fieldOfStudy, enrollmentStatus, graduationDate }) => ({ degreeLevel, fieldOfStudy, enrollmentStatus, graduationDate }))).toEqual([
      { degreeLevel: "bachelors", fieldOfStudy: "Computer Science", enrollmentStatus: "completed", graduationDate: "May 2024" },
      { degreeLevel: "associate", fieldOfStudy: "History", enrollmentStatus: "unknown", graduationDate: null },
    ]);
  });

  it("states exact evidence, date, project-category, and untrusted-instruction rules", () => {
    expect(RESUME_PROFILE_SYSTEM_PROMPT).toContain("Project technologies must appear in that project's own evidence quote");
    expect(RESUME_PROFILE_SYSTEM_PROMPT).toContain("Dates are null unless that exact date text appears");
    expect(RESUME_PROFILE_SYSTEM_PROMPT).toContain("not an awarded certification or employment");
    expect(RESUME_PROFILE_CORRECTIVE_PROMPT).toContain("Remove unsupported records");
  });

  it("detects and preserves education, professional training, certification, project, employment, and skills section text", () => {
    const source = "EDUCATION\nSample University — BS Biology.\nPROFESSIONAL TRAINING\nExample ML Institute — AI/ML program.\nCERTIFICATIONS\nAwarded certification: Sample AI Credential.\nPROJECTS\nIndependent project: Vision Helper built with Python.\nEMPLOYMENT\nSample Clinic — Lab Assistant.\nTECHNICAL SKILLS\nPython, SQL.";
    expect(detectResumeSections(source).map(({ category }) => category)).toEqual([
      "education", "education", "training", "certifications", "certifications", "projects", "projects", "employment", "technicalSkills",
    ]);
    expect(detectResumeSections(source).some(({ text }) => text.includes("Example ML Institute — AI/ML program."))).toBe(true);
  });

  it("recovers uppercase section headings flattened onto the same PDF text line", () => {
    const flattened = "Sample Candidate EDUCATION Sample University — BS Biology PROFESSIONAL TRAINING Example ML Institute — AI/ML program PROJECTS Independent project: Vision Helper built with Python.";
    expect(detectResumeSections(flattened).map(({ category }) => category)).toEqual(["education", "training", "projects"]);
    expect(detectResumeSections(flattened).map(({ text }) => text)).toContain("PROJECTS Independent project: Vision Helper built with Python.");
  });

  it("detects mixed-case section headings on the same PDF text line", () => {
    const flattened = "Candidate summary EDUCATION — Example University — BS Biology. Projects: Independent project: Sample Vision App — built with Python.";
    expect(detectResumeSections(flattened).map(({ category }) => category)).toEqual(["education", "projects"]);
    expect(detectResumeSections(flattened).map(({ text }) => text).join("\n")).toContain("Independent project: Sample Vision App — built with Python.");
  });

  it("deterministically extracts explicitly labeled training under Education and explicit independent projects", () => {
    const source = "EDUCATION: Example University — BS Biology; Professional training: Sample AI Academy — Applied ML Engineering program. PROJECTS: Independent project: Vision Helper — computer vision tool built with Python.";
    const sections = detectResumeSections(source);
    expect(sections.map(({ category }) => category)).toContain("education");
    expect(sections.map(({ category }) => category)).toContain("projects");
    expect(extractExplicitEducationRecords(source, sections)).toEqual([
      { institution: "Example University", program: "BS Biology", start: null, end: null, dateText: null, completionStatus: "not_stated", credentialType: "degree", degreeLevel: "bachelors", fieldOfStudy: "Biology", enrollmentStatus: "unknown", graduationDate: null, evidence: "Example University — BS Biology" },
      { institution: "Sample AI Academy", program: "Applied ML Engineering program", start: null, end: null, dateText: null, completionStatus: "not_stated", credentialType: "professional_training", degreeLevel: "unknown", fieldOfStudy: null, enrollmentStatus: "unknown", graduationDate: null, evidence: "Sample AI Academy — Applied ML Engineering program." },
    ]);
    expect(extractExplicitProjectRecords(source, sections)).toEqual([{
      name: "Vision Helper", description: "Independent project: Vision Helper — computer vision tool built with Python.", technologies: ["Python"], url: null, kind: "independent", evidence: "Independent project: Vision Helper — computer vision tool built with Python.",
    }]);
  });

  it("keeps explicit training and projects when the baseline and focused model omit them, and emits only count diagnostics", async () => {
    const source = "Candidate overview EDUCATION: Example University — BS Biology; Professional training: Sample ML Academy — Applied AI program. PROJECTS: Independent project: Vision Helper — built with Python; Independent project: Career Planner — developed with TypeScript.";
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const subject = provider([JSON.stringify(emptyCandidate), JSON.stringify({ education: [], certifications: [], projects: [] })]);
    let diagnostics: unknown;
    const result = await parseResumeProfile(subject, source, {
      strategy: "section-aware",
      totalTimeoutMs: 360_000,
      onDiagnostics: (value) => { diagnostics = value; },
    });

    expect(subject.generateStructured).toHaveBeenCalledTimes(2);
    expect(result.proposal.education.map(({ institution, program }) => ({ institution, program }))).toEqual([
      { institution: "Example University", program: "BS Biology" },
      { institution: "Sample ML Academy", program: "Applied AI program" },
    ]);
    expect(result.proposal.projects.map(({ name, kind }) => ({ name, kind }))).toEqual([
      { name: "Vision Helper", kind: "independent" },
      { name: "Career Planner", kind: "independent" },
    ]);
    expect(result.proposal.employment).toEqual([]);
    expect(JSON.stringify(diagnostics)).not.toContain("Sample ML Academy");
    expect(diagnostics).toMatchObject({
      deterministicCandidates: { education: 2, projects: 2 },
      baselineRecords: { education: 0, projects: 0 },
      focusedCategories: 1,
      finalRecords: { education: 2, projects: 2 },
    });
  });

  it("uses relevant sections to supplement baseline extraction, merge duplicate education, and retain AI and software projects", async () => {
    const sectionSource = "EDUCATION\nExample University — BS Computer Science.\nPROFESSIONAL TRAINING\nExample Interview Institute — AI/ML Engineering program completed.\nCERTIFICATIONS\nAwarded certification: Example Deep Learning Credential, Sample Board, 2024.\nPROJECTS\nIndependent project: Vision Helper built with Python and OpenCV.\nIndependent project: Career Portal built with TypeScript and React.";
    const baseline = {
      ...valid,
      fullName: null,
      education: [{ institution: "Example University", program: "BS Computer Science", start: null, end: null, evidence: "Example University — BS Computer Science." }],
      projects: [], certifications: [], technicalSkills: [],
    };
    const focused = {
      education: [
        baseline.education[0],
      { institution: "Example Interview Institute", program: "AI/ML Engineering program", start: null, end: null, evidence: "Example Interview Institute — AI/ML Engineering program completed." },
      ],
      certifications: [{ name: "Example Deep Learning Credential", issuer: "Sample Board", date: "2024", evidence: "Awarded certification: Example Deep Learning Credential, Sample Board, 2024." }],
      projects: [
        { name: "Vision Helper", description: "Independent project: Vision Helper built with Python and OpenCV.", technologies: ["Python", "OpenCV"], url: null, kind: "independent", evidence: "Independent project: Vision Helper built with Python and OpenCV." },
        { name: "Career Portal", description: "Independent project: Career Portal built with TypeScript and React.", technologies: ["TypeScript", "React"], url: null, kind: "independent", evidence: "Independent project: Career Portal built with TypeScript and React." },
      ],
    };
    const subject = provider([JSON.stringify(baseline), JSON.stringify(focused)]);
    const result = await parseResumeProfile(subject, sectionSource, { strategy: "section-aware", totalTimeoutMs: 360_000 });
    expect(result.proposal.education).toHaveLength(2);
    expect(result.proposal.education[1].program).toBe("AI/ML Engineering program");
    expect(result.proposal.certifications).toHaveLength(1);
    expect(result.proposal.projects.map(({ name }) => name)).toEqual(["Vision Helper", "Career Portal"]);
    expect(result.proposal.projects.every(({ kind }) => kind === "independent")).toBe(true);
    expect(result.unresolvedCategories).toEqual([]);
    expect(result.incomplete, JSON.stringify({ fields: result.incompleteFields, unresolved: result.unresolvedCategories, notDetected: result.notDetectedCategories })).toBe(false);
    expect(subject.generateStructured).toHaveBeenCalledTimes(2);
    const focusedPrompt = subject.generateStructured.mock.calls[1][0].userPrompt;
    expect(focusedPrompt).toContain("CERTIFICATIONS");
    expect(focusedPrompt).not.toContain("EMPLOYMENT");
  });

  it("passes the complete synthetic two-page résumé to baseline and page-two sections to focused extraction", async () => {
    const pageOne = "TECHNICAL SKILLS\nPython, Machine Learning, XGBoost, Random Forest, LSTM,";
    const pageTwo = "EDUCATION\nExample University — BS Computer Science.\n\nPROJECTS\nIndependent project: Example Vision App built with Python and OpenCV.";
    const twoPageSource = `${pageOne}\n\n${pageTwo}`;
    const baseline = {
      ...valid,
      fullName: null,
      education: [],
      projects: [],
      certifications: [],
      employment: [],
      technicalSkills: [],
    };
    const subject = provider([JSON.stringify(baseline), JSON.stringify({ education: [], certifications: [], projects: [] })]);

    let diagnostic: unknown;
    const result = await parseResumeProfile(subject, twoPageSource, { strategy: "section-aware", totalTimeoutMs: 360_000, onDiagnostics: (value) => { diagnostic = value; } });

    expect(subject.generateStructured, JSON.stringify(diagnostic)).toHaveBeenCalledTimes(2);
    expect(subject.generateStructured.mock.calls[0][0].userPrompt).toContain("Independent project: Example Vision App");
    expect(result.proposal.education).toHaveLength(1);
    expect(result.proposal.projects.map(({ name }) => name)).toContain("Example Vision App");
  });

  it("deterministically retains explicit independent AI and software projects without assigning them to employment", async () => {
    const sourceWithSectionRecords = "EDUCATION\nSample University — BS Biology.\nPROFESSIONAL TRAINING\nExample ML Institute — AI/ML Engineering program completed.\nPROJECTS\nIndependent project: LiftCheck AI built with Python and FastAPI.\nIndependent project: Candidate Fit Finder built with TypeScript and React.";
    const baseline = {
      ...valid,
      fullName: null,
      education: [{ institution: "Sample University", program: "BS Biology", start: null, end: null, evidence: "Sample University — BS Biology." }],
      employment: [], projects: [], certifications: [], technicalSkills: [],
    };
    const subject = provider([JSON.stringify(baseline), JSON.stringify({ education: [], certifications: [], projects: [] })]);
    const result = await parseResumeProfile(subject, sourceWithSectionRecords, { strategy: "section-aware", totalTimeoutMs: 360_000 });
    expect(result.proposal.education.map(({ institution, program, evidence }) => ({ institution, program, evidence }))).toEqual([
      { institution: "Sample University", program: "BS Biology", evidence: "Sample University — BS Biology." },
      { institution: "Example ML Institute", program: "AI/ML Engineering program", evidence: "Example ML Institute — AI/ML Engineering program completed." },
    ]);
    expect(result.proposal.projects.map(({ name, kind }) => ({ name, kind }))).toEqual([
      { name: "LiftCheck AI", kind: "independent" },
      { name: "Candidate Fit Finder", kind: "independent" },
    ]);
    expect(result.proposal.employment).toEqual([]);
    expect(result.proposal.projects.map(({ technologies }) => technologies)).toEqual([["Python", "FastAPI"], ["TypeScript", "React"]]);
    expect(result.proposal.projects.every((project) => project.evidence === sourceWithSectionRecords.split("\n").find((line) => line.includes(project.name)))).toBe(true);
  });

  it("splits multiple inline PDF project titles around URLs and bullets while keeping technologies with each project", async () => {
    const source = "PROJECTS: Vision Coach — independent computer vision tool built with Python, OpenCV https://example.test/vision • Career Helper — personal job search app developed with TypeScript and React https://example.test/career";
    const sections = detectResumeSections(source);
    const records = extractExplicitProjectRecords(source, sections);
    expect(records.map(({ name, technologies, url, kind }) => ({ name, technologies, url, kind }))).toEqual([
      { name: "Vision Coach", technologies: ["Python", "OpenCV"], url: "https://example.test/vision", kind: "unknown" },
      { name: "Career Helper", technologies: ["TypeScript", "React"], url: "https://example.test/career", kind: "unknown" },
    ]);
    expect(records.every((record) => source.includes(record.evidence))).toBe(true);
  });

  it("counts separately detected inline projects before deciding whether focused extraction is needed", async () => {
    const source = "PROJECTS: Vision Coach — independent computer vision tool built with Python, OpenCV https://example.test/vision Career Helper — personal job search app developed with TypeScript and React https://example.test/career";
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const subject = provider([JSON.stringify(emptyCandidate), JSON.stringify({ education: [], certifications: [], projects: [] })]);
    let diagnostics: unknown;
    const result = await parseResumeProfile(subject, source, { strategy: "section-aware", totalTimeoutMs: 360_000, onDiagnostics: (value) => { diagnostics = value; } });
    expect(result.proposal.projects.map(({ name }) => name)).toEqual(["Vision Coach", "Career Helper"]);
    expect(result.proposal.employment).toEqual([]);
    expect(subject.generateStructured).toHaveBeenCalledTimes(2);
    expect(diagnostics).toMatchObject({ parserRevision: RESUME_PARSER_REVISION, deterministicCandidates: { projects: 2 }, focusedCategories: 1, finalRecords: { projects: 2 }, unresolvedCategories: 0, projectCoverage: { expectedEntries: 2, deterministicCandidates: 2, baselineRecords: 0, focused: true, finalRecords: 2, unresolved: false } });
    expect(JSON.stringify(diagnostics)).not.toContain("Vision Coach");
  });

  it("recovers a second plain-heading project when PDF text has one detectable title and baseline returns none", async () => {
    const source = "PROJECTS\nSample Vision — developed with Python and FastAPI.\n• Evaluated image matching on sample inputs.\nExample Career Workspace.\n• Search interface for candidate opportunities with React and TypeScript.";
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const secondProject = { name: "Example Career Workspace", description: "Example Career Workspace.", technologies: [], url: null, kind: "unknown", evidence: "Example Career Workspace." };
    const subject = provider([JSON.stringify(emptyCandidate), JSON.stringify({ education: [], certifications: [], projects: [secondProject] })]);
    let diagnostics: unknown;
    const result = await parseResumeProfile(subject, source, { strategy: "section-aware", totalTimeoutMs: 360_000, onDiagnostics: (value) => { diagnostics = value; } });
    expect(result.proposal.projects.map(({ name }) => name)).toEqual(["Sample Vision", "Example Career Workspace"]);
    expect(result.unresolvedCategories).toEqual([]);
    expect(diagnostics).toMatchObject({ deterministicCandidates: { projects: 1 }, baselineRecords: { projects: 0 }, focusedCategories: 1, acceptedFocusedRecords: 1, finalRecords: { projects: 2 }, projectCoverage: { expectedEntries: 1, focused: true, unresolved: false } });
  });

  it("marks one deterministic project unresolved when focused extraction also returns no project record", async () => {
    const source = "PROJECTS\nSample Vision — developed with Python and FastAPI.\n• Evaluated image matching on sample inputs.\nExample Career Workspace.\n• Search interface for candidate opportunities with React and TypeScript.";
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const subject = provider([JSON.stringify(emptyCandidate), JSON.stringify({ education: [], certifications: [], projects: [] })]);
    let diagnostics: unknown;
    const result = await parseResumeProfile(subject, source, { strategy: "section-aware", totalTimeoutMs: 360_000, onDiagnostics: (value) => { diagnostics = value; } });
    expect(result.proposal.projects.map(({ name }) => name)).toEqual(["Sample Vision"]);
    expect(result.unresolvedCategories).toContain("projects");
    expect(diagnostics).toMatchObject({ projectCoverage: { expectedEntries: 1, deterministicCandidates: 1, baselineRecords: 0, focused: true, finalRecords: 1, unresolved: true }, unresolvedCategories: 1 });
  });

  it("reconstructs focused project evidence from numbered original source lines and keeps projects out of employment", async () => {
    const first = "Sample Vision Tool | Python and OpenCV.";
    const second = "Sample Career Platform | TypeScript and React.";
    const text = `PROJECTS\n${first}\n${second}`;
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const focused = {
      education: [], certifications: [],
      projects: [
        { name: "Sample Vision Tool", technologies: ["Python", "OpenCV"], url: null, sourceLineStart: 1, sourceLineEnd: 1 },
        { name: "Sample Career Platform", technologies: ["TypeScript", "React"], url: null, sourceLineStart: 2, sourceLineEnd: 2 },
      ],
    };
    let diagnostics: unknown;
    const subject = provider([JSON.stringify(emptyCandidate), JSON.stringify(focused)]);
    const result = await parseResumeProfile(subject, text, { strategy: "section-aware", totalTimeoutMs: 360_000, onDiagnostics: (value) => { diagnostics = value; } });
    expect(result.proposal.projects.map(({ name, technologies, kind, evidence }) => ({ name, technologies, kind, evidence }))).toEqual([
      { name: "Sample Vision Tool", technologies: ["Python", "OpenCV"], kind: "unknown", evidence: first },
      { name: "Sample Career Platform", technologies: ["TypeScript", "React"], kind: "unknown", evidence: second },
    ]);
    expect(result.proposal.employment).toEqual([]);
    expect(result.unresolvedCategories).toEqual([]);
    expect(subject.generateStructured.mock.calls[1][0].userPrompt).toContain('"source_lines"');
    expect(subject.generateStructured.mock.calls[1][0].userPrompt).toContain('"id":1');
    expect(diagnostics).toMatchObject({ focusedCandidateRecords: { projects: 2 }, acceptedFocusedRecords: 2, rejectedFocusedRecords: 0, focusedProjectRejections: [] });
    expect(JSON.stringify(diagnostics)).not.toContain("Sample Vision Tool");
  });

  it("rejects invalid project source spans with sanitized reason codes", async () => {
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const text = "PROJECTS\nIndependent project: Sample Vision Tool built with Python.";
    const subject = provider([JSON.stringify(emptyCandidate), JSON.stringify({ education: [], certifications: [], projects: [
      { name: "Sample Vision Tool", technologies: ["Python"], url: null, sourceLineStart: 10, sourceLineEnd: 12 },
    ] })]);
    let diagnostics: unknown;
    const result = await parseResumeProfile(subject, text, { strategy: "section-aware", onDiagnostics: (value) => { diagnostics = value; } });
    expect(result.proposal.projects).toHaveLength(1); // The separate, exact deterministic candidate is retained.
    expect(result.unresolvedCategories).toContain("projects");
    expect(diagnostics).toMatchObject({ focusedProjectRejections: [{ candidate: 1, reasons: ["invalid_source_span"] }] });
    expect(JSON.stringify(diagnostics)).not.toContain("Sample Vision Tool");
  });

  it("reports legacy evidence rejection reasons without including résumé text", async () => {
    const privateLookingSyntheticText = "PROJECTS\nSample Vision Tool built with Python and OpenCV.";
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const focused = { education: [], certifications: [], projects: [{
      name: "Sample Vision Tool", description: "A visual application", technologies: ["Python", "OpenCV"], url: null,
      kind: "independent", evidence: "Sample Vision Tool built with Python and OpenCV.",
    }] };
    let diagnostics: unknown;
    const subject = provider([JSON.stringify(emptyCandidate), JSON.stringify(focused)]);
    await parseResumeProfile(subject, privateLookingSyntheticText, { strategy: "section-aware", onDiagnostics: (value) => { diagnostics = value; } });
    expect(diagnostics).toMatchObject({ focusedProjectRejections: [{ candidate: 1, reasons: ["paraphrased_description", "unsupported_kind_evidence"] }] });
    expect(JSON.stringify(diagnostics)).not.toContain("Sample Vision Tool");
  });

  it("keeps project coverage unresolved when focused output only repeats one deterministic record", async () => {
    const text = "PROJECTS\nSample Vision Tool — built with Python.";
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const duplicate = { name: "Sample Vision Tool", description: "Sample Vision Tool — built with Python.", technologies: ["Python"], url: null, kind: "unknown", evidence: "Sample Vision Tool — built with Python." };
    let diagnostics: unknown;
    const subject = provider([JSON.stringify(emptyCandidate), JSON.stringify({ education: [], certifications: [], projects: [duplicate] })]);
    const result = await parseResumeProfile(subject, text, { strategy: "section-aware", onDiagnostics: (value) => { diagnostics = value; } });
    expect(result.proposal.projects).toHaveLength(1);
    expect(result.unresolvedCategories).toContain("projects");
    expect(diagnostics).toMatchObject({ duplicateFocusedRecords: 1, projectCoverage: { unresolved: true }, unresolvedCategories: 1 });
  });

  it("reports a detected project section as unresolved when its expected records remain missing", async () => {
    const source = "PROJECTS: Vision Coach — built with Python; Project: Career Helper";
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], certifications: [], projects: [], technicalSkills: [] };
    const subject = provider([JSON.stringify(emptyCandidate), JSON.stringify({ education: [], certifications: [], projects: [] })]);
    const result = await parseResumeProfile(subject, source, { strategy: "section-aware", totalTimeoutMs: 360_000 });
    expect(result.proposal.projects.map(({ name }) => name)).toEqual(["Vision Coach"]);
    expect(result.unresolvedCategories).toContain("projects");
    expect(result.incompleteFields).toContain("projects");
  });

  it("uses exact source evidence for professional training and keeps it out of employment and awarded credentials", async () => {
    const trainingLine = "Example ML Institute — AI/ML Engineering program completed May 2024.";
    const trainingSource = `PROFESSIONAL TRAINING\n${trainingLine}`;
    const emptyCandidate = { ...valid, fullName: null, education: [], employment: [], projects: [], certifications: [], technicalSkills: [] };
    const subject = provider([JSON.stringify(emptyCandidate)]);
    const result = await parseResumeProfile(subject, trainingSource, { strategy: "section-aware", totalTimeoutMs: 360_000 });
    expect(result.proposal.education).toEqual([{ institution: "Example ML Institute", program: "AI/ML Engineering program", start: null, end: null, dateText: "2024", credentialType: "professional_training", completionStatus: "completed", degreeLevel: "unknown", fieldOfStudy: null, enrollmentStatus: "completed", graduationDate: null, evidence: trainingLine }]);
    expect(result.proposal.employment).toEqual([]);
    expect(result.proposal.certifications).toEqual([]);
    expect(subject.generateStructured).toHaveBeenCalledTimes(1);
  });

  it("keeps baseline information when a focused section cannot be validated and distinguishes undetected sections", async () => {
    const sourceWithProject = "EDUCATION\nExample University — BS Computer Science.\nPROFESSIONAL TRAINING\nSample ML Institute — Applied AI program.\nPROJECTS\nReal Helper was developed using Python for the résumé demonstration.";
    const baseline = {
      ...valid,
      fullName: null,
      education: [{ institution: "Example University", program: "BS Computer Science", start: null, end: null, evidence: "Example University — BS Computer Science." }],
      projects: [], certifications: [], technicalSkills: [],
    };
    const focused = {
      education: [{ institution: "Sample ML Institute", program: "Applied AI program", start: null, end: null, evidence: "Sample ML Institute — Applied AI program." }], certifications: [],
      projects: [{ name: "Invented Project", description: "Unsupported detail", technologies: ["Python"], url: null, kind: "independent", evidence: "not in the source" }],
    };
    const subject = provider([JSON.stringify(baseline), JSON.stringify(focused)]);
    const result = await parseResumeProfile(subject, sourceWithProject, { strategy: "section-aware", totalTimeoutMs: 360_000 });
    expect(result.proposal.education.map(({ institution }) => institution)).toEqual(["Example University", "Sample ML Institute"]);
    expect(result.proposal.projects).toEqual([]);
    expect(result.unresolvedCategories).toContain("projects");
    expect(result.notDetectedCategories).toContain("certifications");
    expect(result.incomplete).toBe(true);
  });

  it("retries once after evidence rejection and then accepts only a fully validated proposal", async () => {
    const subject = provider([JSON.stringify({ ...valid, projects: [{ ...valid.projects[0], technologies: ["Python", "SQL"] }] }), JSON.stringify(valid)]);
    const result = await parseResumeProfile(subject, source);
    expect(result.proposal.projects).toEqual(valid.projects);
    expect(result.incomplete).toBe(false);
    expect(subject.generateStructured).toHaveBeenCalledTimes(2);
    expect(subject.generateStructured.mock.calls[1][0].system).toContain("previous structured response did not pass strict source-evidence validation");
  });

  it("omits only unsupported records after one corrective retry and marks the proposal incomplete", async () => {
    const invalid = { ...valid, education: [{ ...valid.education[0], program: "PhD" }] };
    const subject = provider([JSON.stringify(invalid), JSON.stringify(invalid)]);
    const result = await parseResumeProfile(subject, source);
    expect(result).toMatchObject({ incomplete: true, incompleteFields: ["education[0]"], retries: 1, proposal: { education: [] } });
    expect(subject.generateStructured).toHaveBeenCalledTimes(2);
  });

  it("shares the caller and total deadline across the initial and corrective requests", async () => {
    const controller = new AbortController();
    const generateStructured = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ ...valid, projects: [{ ...valid.projects[0], technologies: ["Python", "SQL"] }] }))
      .mockImplementationOnce(async (_request: unknown, signal?: AbortSignal) => {
        expect(signal).toBe(generateStructured.mock.calls[0]?.[1]);
        controller.abort();
        throw new AIProviderError("cancelled", "ollama");
      });
    const subject = { kind: "ollama" as const, generateStructured };
    await expect(parseResumeProfile(subject, source, { signal: controller.signal, totalTimeoutMs: 360_000 }))
      .rejects.toMatchObject({ kind: "provider", providerError: { code: "cancelled" } });
    expect(generateStructured).toHaveBeenCalledTimes(2);
    expect(generateStructured.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
    expect(generateStructured.mock.calls[0]?.[1]).toBe(generateStructured.mock.calls[1]?.[1]);
  });

  it("corrects deterministic contact values and strips punctuation from phone hints", async () => {
    const contactSource = `${source}\nEmail: sample@example.test\nPhone: (555) 010-2222.\nhttps://github.com/synthetic`;
    const subject = provider([JSON.stringify({ ...valid, contactEmail: "other@example.test", phone: "0000000", githubUrl: "https://github.com/wrong" })]);
    const result = await parseResumeProfile(subject, contactSource);
    expect(result.proposal).toMatchObject({ contactEmail: "sample@example.test", phone: "(555) 010-2222", githubUrl: "https://github.com/synthetic" });
    expect(result.incomplete).toBe(false);
  });

  it("rejects only unsupported records and marks the returned proposal incomplete", async () => {
    const invalid = { ...valid, projects: [...valid.projects, { ...valid.projects[0], name: "Invented Project", description: "Invented work", evidence: "not in résumé" }] };
    const subject = provider([JSON.stringify(invalid), JSON.stringify(invalid)]);
    const result = await parseResumeProfile(subject, source);
    expect(result.proposal.projects).toEqual(valid.projects);
    expect(result.incomplete).toBe(true);
    expect(result.incompleteFields).toEqual(["projects[1]"]);
    expect(result.retries).toBe(1);
  });

  it("marks a proposal incomplete when it omits one of multiple explicitly labeled source records", async () => {
    const sourceWithTwoSchools = "Education: Example University — BS Computer Science.\nEducation: Sample College — AA Mathematics.";
    const oneSchool = { ...valid, employment: [], projects: [], technicalSkills: [] };
    const subject = provider([JSON.stringify(oneSchool), JSON.stringify(oneSchool)]);
    const result = await parseResumeProfile(subject, sourceWithTwoSchools);
    expect(result.incomplete).toBe(true);
    expect(result.incompleteFields).toContain("education");
    expect(result.proposal.education).toHaveLength(1);
  });
});
