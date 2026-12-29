import { describe, expect, it } from "vitest";
import { ApiError, describeApiError, errorMessage, isAccessError } from "./errors";

describe("api error helpers", () => {
  it("maps known server error codes to Russian messages", () => {
    expect(describeApiError(400, "workspace_not_team")).toContain("Личное пространство");
    expect(describeApiError(401, "invalid_credentials")).toBe("Неверный email или пароль.");
    expect(describeApiError(400, "invalid_current_password")).toBe("Неверный текущий пароль.");
    expect(describeApiError(400, "current_password_required")).toBe("Укажите текущий пароль.");
    expect(describeApiError(403, "forbidden")).toBe("Недостаточно прав для этого действия.");
    expect(describeApiError(404, "task_not_found")).toBe("Задача не найдена или недоступна.");
    expect(describeApiError(400, "automation_delay_invalid")).toContain("3650");
    expect(describeApiError(400, "automation_action_required")).toContain("действие");
    expect(describeApiError(409, "rule_conflict")).toContain("колонки");
    expect(describeApiError(409, "feed_token_limit_reached")).toContain("лимит");
    expect(describeApiError(409, "subscription_url_taken")).toContain("уже добавлена");
    expect(describeApiError(502, "calendar_fetch_failed")).toContain("внешний календарь");
    expect(describeApiError(400, "calendar_subscription_url_protocol")).toContain("http(s)");
    expect(describeApiError(400, "wallpaper_type_invalid")).toContain("PNG");
    expect(describeApiError(413, "wallpaper_too_large")).toContain("5 МБ");
    expect(describeApiError(404, "wallpaper_not_found")).toContain("обои");
    expect(describeApiError(400, "user_background_invalid")).toContain("обои");
    expect(describeApiError(403, "role_immutable")).toContain("Встроенную роль");
    expect(describeApiError(409, "role_in_use")).toContain("назначена участникам");
    expect(describeApiError(409, "token_limit_exceeded")).toContain("токенов MCP");
    expect(describeApiError(403, "write_disabled")).toContain("MCP");
    expect(describeApiError(400, "field_color_invalid")).toContain("цвет");
    expect(describeApiError(400, "field_icon_invalid")).toContain("иконка");
    expect(describeApiError(0, "network_error")).toBe("Сервер недоступен. Проверьте подключение.");
  });

  it("falls back by HTTP status for unknown codes", () => {
    expect(describeApiError(401, "unknown_auth")).toBe("Требуется вход в аккаунт.");
    expect(describeApiError(403, "unknown_perm")).toBe("Недостаточно прав для этого действия.");
    expect(describeApiError(404, "missing")).toBe("Объект не найден или нет доступа.");
    expect(describeApiError(502, "bad_gateway")).toBe("Ошибка сервера. Попробуйте ещё раз.");
    expect(describeApiError(418, "teapot")).toBe("Ошибка запроса (teapot).");
  });

  it("formats ApiError, Error and unknown values", () => {
    const apiError = new ApiError(403, "forbidden");
    expect(apiError.status).toBe(403);
    expect(apiError.code).toBe("forbidden");
    expect(errorMessage(apiError)).toBe("Недостаточно прав для этого действия.");
    expect(errorMessage(new Error("Custom error"))).toBe("Custom error");
    expect(errorMessage("raw")).toBe("Неизвестная ошибка.");
  });

  it("classifies 401, 403 and 404 ApiError as access errors", () => {
    expect(isAccessError(new ApiError(401, "unauthorized"))).toBe(true);
    expect(isAccessError(new ApiError(403, "forbidden"))).toBe(true);
    expect(isAccessError(new ApiError(404, "not_found"))).toBe(true);
    expect(isAccessError(new ApiError(503, "service_unavailable"))).toBe(false);
    expect(isAccessError(new ApiError(0, "network_error"))).toBe(false);
    expect(isAccessError(new Error("boom"))).toBe(false);
  });
});
