import type { UserDto } from "@kanset/shared";

export type UserRequestField = "displayName" | "email" | "background";

export interface UserRequestToken {
  readonly field: UserRequestField;
  readonly sequence: number;
}

export const createUserRequestSequence = () => {
  const latest: Record<UserRequestField, number> = {
    displayName: 0,
    email: 0,
    background: 0,
  };
  return {
    begin: (field: UserRequestField): UserRequestToken => {
      const sequence = latest[field] + 1;
      latest[field] = sequence;
      return { field, sequence };
    },
    isCurrent: (token: UserRequestToken): boolean => token.sequence === latest[token.field],
  };
};

export const mergeUpdatedUserField = (
  current: UserDto,
  updated: UserDto,
  field: UserRequestField,
): UserDto => {
  if (current.id !== updated.id) {
    return current;
  }
  switch (field) {
    case "displayName":
      return { ...current, displayName: updated.displayName };
    case "email":
      return { ...current, email: updated.email };
    case "background":
      return { ...current, background: updated.background };
  }
};
