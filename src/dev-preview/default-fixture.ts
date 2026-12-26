import type { PreviewFixture } from "./fixture-types";

const fixture: PreviewFixture = {
  candidate: {
    name: "Sample candidate",
    location: "Los Angeles, California",
    experienceLevel: "Early-career",
    workplacePreference: "Remote and nearby opportunities",
    preferredTitles: ["AI/ML Engineer", "Software Engineer", "Python Developer"],
    technicalQualifications: ["Python", "SQL", "React", "Git"],
    educationAndTraining: ["Education details not included in this generic fixture."],
    projects: ["Independent software projects; details not included in this generic fixture."],
    previousExperience: "Prior experience details not included in this generic fixture.",
  },
  resumes: [
    { id: "sample-ai-v1", label: "AI/ML Engineer", version: "v1" },
    { id: "sample-swe-v1", label: "Software Engineer", version: "v1" },
  ],
  search: { location: "Los Angeles, California", searchArea: "both", seniority: "entry", resumeId: "sample-ai-v1" },
  jobs: [
    {
      id: "sample-job-1", title: "Junior Software Engineer", company: "Example Product Studio (sample listing)",
      location: "Los Angeles, CA · Hybrid", salary: "$72k–$92k", posted: "Posted 3 days ago", score: 76,
      recommendation: "apply", reasons: ["Several listed languages and tools overlap with this sample profile.", "The listing accepts project experience for its junior opening."],
      gaps: [], unknowns: ["The team’s mentorship and onboarding support is not specified."],
      assessment: "This junior role has the clearest overlap in this generic sample. Project experience is accepted, though the candidate should confirm onboarding expectations.",
    },
    {
      id: "sample-job-2", title: "Associate Computer Vision Engineer", company: "Example Vision Lab (sample listing)",
      location: "Los Angeles, CA · Remote or nearby", salary: "$80k–$104k", posted: "Posted 6 days ago", score: 57,
      recommendation: "maybe", reasons: ["Python and computer vision overlap with the sample profile."],
      gaps: ["The listing asks for applied computer vision experience not established in this generic fixture."],
      unknowns: ["The hiring team’s flexibility on experience is unclear."],
      assessment: "There is some technical overlap, but an experience gap makes this a role to review carefully rather than a strong recommendation.",
    },
    {
      id: "sample-job-3", title: "Senior ML Platform Engineer", company: "Example Data Infrastructure (sample listing)",
      location: "Los Angeles, CA · On-site", salary: "$165k–$215k", posted: "Posted yesterday", score: 18,
      recommendation: "skip", reasons: ["A few listed tools overlap with the sample profile."],
      gaps: ["Requires several years of professional engineering experience.", "Requires enterprise-scale infrastructure ownership and senior technical leadership."],
      unknowns: ["The listing does not state whether the experience requirements are flexible."],
      assessment: "The seniority and enterprise infrastructure requirements outweigh the limited tool overlap in this sample.",
    },
  ],
  applications: [
    { company: "Example Product Studio (sample)", role: "Junior Software Engineer", status: "Ready for review", updated: "Updated today", tone: "sky" },
    { company: "Example Vision Lab (sample)", role: "Associate Computer Vision Engineer", status: "Shortlisted", updated: "Updated yesterday", tone: "emerald" },
    { company: "Sample employer", role: "Python Developer", status: "Preparing", updated: "Updated 3 days ago", tone: "amber" },
  ],
  drafts: {
    resume: "Sample candidate · AI/ML Engineer\n\nTechnical skills and project details are omitted from this generic fixture.",
    coverLetter: "Hello hiring team,\n\nThis generic sample draft demonstrates the review interface only.\n\nBest,\nSample candidate",
  },
};

export default fixture;
