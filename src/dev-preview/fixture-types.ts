export type FitRecommendation = "apply" | "maybe" | "skip";

export interface PreviewJob {
  id: string;
  title: string;
  company: string;
  location: string;
  salary: string;
  posted: string;
  score: number;
  recommendation: FitRecommendation;
  reasons: string[];
  gaps: string[];
  unknowns: string[];
  assessment: string;
}

export interface PreviewApplication {
  company: string;
  role: string;
  status: string;
  updated: string;
  tone: "emerald" | "sky" | "amber" | "slate";
}

export interface PreviewFixture {
  candidate: {
    name: string;
    location: string;
    experienceLevel: string;
    workplacePreference: string;
    preferredTitles: string[];
    technicalQualifications: string[];
    educationAndTraining: string[];
    projects: string[];
    previousExperience: string;
  };
  resumes: { id: string; label: string; version: string }[];
  search: { location: string; searchArea: "both" | "remote" | "nearby"; seniority: string; resumeId: string };
  jobs: PreviewJob[];
  applications: PreviewApplication[];
  drafts: { resume: string; coverLetter: string };
}
