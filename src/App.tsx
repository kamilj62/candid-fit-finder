import { lazy, Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import AuthGate from "@/features/agent/auth";
import { InvitationAcceptancePage, PasswordRecoveryPage, PasswordResetRequestPage } from "@/features/agent/password-recovery";
import NotFound from "./pages/NotFound";

const Dashboard = lazy(() => import("@/features/agent/workspace-pages").then((module) => ({ default: module.Dashboard })));
const AgentWorkspace = lazy(() => import("@/features/agent/workspace-pages").then((module) => ({ default: module.AgentWorkspace })));
const SavedJobs = lazy(() => import("@/features/agent/workspace-pages").then((module) => ({ default: module.SavedJobs })));
const Settings = lazy(() => import("@/features/agent/workspace-pages").then((module) => ({ default: module.Settings })));
const FindJobs = lazy(() => import("./pages/Index"));
const Profile = lazy(() => import("@/features/agent/profile"));
const Resumes = lazy(() => import("@/features/agent/resumes"));
const ResumeOnboarding = lazy(() => import("@/features/agent/resume-onboarding"));
const Applications = lazy(() => import("@/features/agent/applications"));

const queryClient = new QueryClient();

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <Suspense fallback={<p role="status" className="p-6 text-sm text-muted-foreground">Loading workspace…</p>}>
            <Routes>
              <Route path="/forgot-password" element={<PasswordResetRequestPage />} />
              <Route path="/reset-password" element={<PasswordRecoveryPage />} />
              <Route path="/accept-invitation" element={<InvitationAcceptancePage />} />
              <Route element={<AuthGate />}>
                <Route index element={<Dashboard />} />
                <Route path="agent" element={<AgentWorkspace />} />
                <Route path="find" element={<FindJobs />} />
                <Route path="saved" element={<SavedJobs />} />
                <Route path="applications" element={<Applications />} />
                <Route path="resumes" element={<Resumes />} />
                <Route path="onboarding" element={<ResumeOnboarding />} />
                <Route path="profile" element={<Profile />} />
                <Route path="settings" element={<Settings />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
          </Suspense>
        </BrowserRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
