import {
  validateChangePasswordInput,
  validateDisplayName,
  validateEmail,
  type ChangePasswordRequest,
  type UpdateProfileRequest,
  type UserDto,
  type ValidationResult,
} from "@kanset/shared";

export const profileInitials = (displayName: string): string => {
  const parts = displayName
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    return "?";
  }
  const first = Array.from(parts[0] ?? "")[0] ?? "";
  const last = parts.length > 1 ? (Array.from(parts[parts.length - 1] ?? "")[0] ?? "") : "";
  return `${first}${last}`.toLocaleUpperCase("ru-RU") || "?";
};

export const validateProfileNameDraft = (displayName: string): ValidationResult<string> =>
  validateDisplayName(displayName);

export const validateProfileEmailDraft = (email: string): ValidationResult<string> =>
  validateEmail(email);

export const validateProfilePasswordDraft = (
  currentPassword: string,
  newPassword: string,
): ValidationResult<ChangePasswordRequest> =>
  validateChangePasswordInput({ currentPassword, newPassword });

export const buildDisplayNameUpdate = (
  user: Pick<UserDto, "displayName">,
  displayName: string,
): ValidationResult<UpdateProfileRequest | null> => {
  const validated = validateDisplayName(displayName);
  if (!validated.ok) {
    return validated;
  }
  if (validated.value === user.displayName) {
    return { ok: true, value: null };
  }
  return { ok: true, value: { displayName: validated.value } };
};

export const buildEmailUpdate = (
  user: Pick<UserDto, "email">,
  email: string,
): ValidationResult<UpdateProfileRequest | null> => {
  const validated = validateEmail(email);
  if (!validated.ok) {
    return validated;
  }
  if (validated.value === user.email) {
    return { ok: true, value: null };
  }
  return { ok: true, value: { email: validated.value } };
};
