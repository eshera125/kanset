import { ApiError, errorMessage } from "./errors";

export interface NavigatorLike {
  readonly onLine?: boolean;
}

export type BootFailureKind = "unauthorized" | "offline" | "error";

export const isBrowserOffline = (
  nav: NavigatorLike | null | undefined = globalThis.navigator,
): boolean => nav?.onLine === false;

export const isNetworkError = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 0;

export const resolveBootFailure = (
  error: unknown,
  nav: NavigatorLike | null | undefined = globalThis.navigator,
): { readonly kind: BootFailureKind; readonly message: string | null } => {
  if (error instanceof ApiError && error.status === 401) {
    return { kind: "unauthorized", message: null };
  }
  if (isNetworkError(error) || isBrowserOffline(nav)) {
    return { kind: "offline", message: null };
  }
  return { kind: "error", message: errorMessage(error) };
};
