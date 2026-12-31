import { Link } from "react-router-dom";
import { APPLICANT_NAME_MESSAGE } from "../../shared/applicant-name.ts";

export function ApplicantNamePrompt() {
  return (
    <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950">
      {APPLICANT_NAME_MESSAGE} <Link className="font-semibold underline underline-offset-2" to="/profile">Update your profile</Link>.
    </p>
  );
}
