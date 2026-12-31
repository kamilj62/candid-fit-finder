export const APPLICANT_NAME_REQUIRED = "applicant_name_required";
export const APPLICANT_NAME_MESSAGE = "Add a valid full name to your candidate profile before generating cover letters.";

export function confirmedApplicantName(value: unknown): string | null {
  if (typeof value !== "string" || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return null;
  const name = value.trim().replace(/\p{Zs}+/gu, " ");
  if (name.length > 120 || !/\p{L}/u.test(name) ||
    !/^[\p{L}\p{M}\p{Pd} .,'’·・\u200c\u200d]+$/u.test(name) ||
    /^(?:your name|full name|unknown)$/iu.test(name)) return null;
  return name;
}
