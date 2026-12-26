import type { Tables } from "@/integrations/supabase/types";

type Status = Tables<"applications">["status"];
export const statusLabel: Record<Status, string> = {
  discovered: "Discovered",
  shortlisted: "Shortlisted",
  preparing: "Preparing",
  ready_for_review: "Ready for review",
  approved: "Approved",
  submitted: "Submitted",
  interview: "Interview",
  rejected: "Rejected",
  offer: "Offer",
  withdrawn: "Withdrawn",
};

export const nextStatuses: Record<Status, Status[]> = {
  discovered: ["shortlisted", "preparing", "withdrawn"],
  shortlisted: ["preparing", "withdrawn"],
  preparing: ["ready_for_review", "withdrawn"],
  ready_for_review: ["approved", "preparing", "withdrawn"],
  approved: ["submitted", "preparing", "withdrawn"],
  submitted: ["interview", "rejected", "offer", "withdrawn"],
  interview: ["rejected", "offer", "withdrawn"],
  rejected: [],
  offer: ["withdrawn"],
  withdrawn: [],
};
