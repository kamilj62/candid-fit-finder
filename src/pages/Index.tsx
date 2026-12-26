import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import ResumeInput from "@/components/ResumeInput";
import JobResultsList from "@/components/JobResultsList";
import { type Job } from "@/components/JobCard";
import { useToast } from "@/hooks/use-toast";
import { isJobSearchResponse, isRecord } from "@/lib/function-responses";

const Index = () => {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [resume, setResume] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const { toast } = useToast();

  const handleSearch = async (
    resumeText: string,
    preferredLocation: string,
    searchMode: "both" | "remote" | "nearby"
  ) => {
    setIsLoading(true);
    setJobs([]);
    setResume(resumeText);

    try {
      const remoteOnly = searchMode === "remote";
      const location =
        searchMode === "remote"
          ? "Remote"
          : preferredLocation?.trim() || "United States";

      const { data, error } = await supabase.functions.invoke<unknown>("search-jobs", {
        body: {
          resumeText,
          location,
          remoteOnly,
        },
      });

      if (error) throw error;

      if (isJobSearchResponse(data)) {
        setJobs(data.jobs);
      } else {
        throw new Error("Invalid response format");
      }
    } catch (err: unknown) {
      let description = (err instanceof Error && err.message) || "Something went wrong. Please try again.";

      if (isRecord(err) && err.context instanceof Response) {
        try {
          const payload: unknown = await err.context.json();
          if (isRecord(payload) && typeof payload.error === "string" && payload.error.trim()) {
            description = payload.error;
          }
        } catch {
          // keep fallback message
        }
      }

      toast({
        variant: "destructive",
        title: "Search failed",
        description,
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-2xl px-4 py-12 sm:py-20">
        <header className="mb-10">
          <h1 className="font-mono text-2xl sm:text-3xl font-bold text-foreground tracking-tight">
            Job Fit Finder
          </h1>
          <p className="mt-2 font-body text-sm text-muted-foreground leading-relaxed max-w-lg">
            Paste your resume and find real jobs ranked by fit, with clear strengths and potential gaps.
          </p>
        </header>

        <ResumeInput onSubmit={handleSearch} isLoading={isLoading} />

        {jobs.length > 0 && <JobResultsList jobs={jobs} resume={resume} />}
      </div>
    </div>
  );
};

export default Index;
