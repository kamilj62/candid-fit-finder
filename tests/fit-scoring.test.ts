// @vitest-environment node

import { describe, expect, it } from "vitest";
import { extractQualifications, extractSkills, scoreFit, workplaceFor } from "../supabase/functions/search-jobs/fit";

describe("fit facts", () => {
  it("matches standalone skills without substring false positives", () => {
    expect(extractSkills("JavaScript, PostgreSQL, GitHub, goal-oriented, and strategic planning.")).toEqual(["javascript", "postgres"]);
    expect(extractSkills("React Native and Node.js")).toEqual(["react native", "node.js"]);
    expect(extractSkills("C++; C#; Node.js, REST APIs and LLMs")).toEqual(["c++", "c#", "node.js", "rest api", "llm"]);
  });

  it("keeps requirements separate from preferences and prioritizes a repeated requirement", () => {
    expect(extractQualifications("Requirements:\nPython and SQL\nPreferred:\nDocker and Python\nResponsibilities:\nUse React"))
      .toEqual({ required: ["python", "sql"], preferred: ["docker"] });
  });

  it("does not apply an inline qualification label to the next sentence", () => {
    expect(extractQualifications("Required: Python. We deploy with Kubernetes. Preferred: Docker. Our site uses React."))
      .toEqual({ required: ["python"], preferred: ["docker"] });
  });

  it("avoids high fit scores when a generic listing omits requirements", () => {
    const result = scoreFit({
      title: "Software Engineer", description: "Build tools.", resume: "I am a software engineer.",
      resumeSkills: [], targets: ["Software Engineer"], seniority: null, workplace: "remote", nearby: false,
    });
    expect(result.fitScore).toBeLessThan(60);
    expect(result.reasons).not.toContain("Relevant engineering background");
    expect(result.uncertainties).toContain("Required technical skills could not be identified from the listing");
  });

  it("identifies hybrid roles and explicit onsite restrictions separately from remote roles", () => {
    expect(workplaceFor("Software Engineer", "Austin", "Hybrid schedule with remote flexibility.")).toBe("hybrid");
    expect(workplaceFor("Software Engineer", "Austin", "Remote work is not available.")).toBe("onsite");
    expect(workplaceFor("Software Engineer", "Austin", "This is a remote role.")).toBe("remote");
  });
});
