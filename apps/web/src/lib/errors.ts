export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const ERROR_MESSAGES: Record<string, string> = {
  invalid_input: "Проверьте введённые данные.",
  unauthorized: "Требуется вход в аккаунт.",
  invalid_credentials: "Неверный email или пароль.",
  email_taken: "Этот email уже зарегистрирован.",
  account_disabled: "Аккаунт отключён.",
  email_required: "Укажите email.",
  email_invalid: "Некорректный email.",
  email_too_long: "Email слишком длинный.",
  password_required: "Укажите пароль.",
  password_too_short: "Пароль должен быть не короче 8 символов.",
  password_too_long: "Пароль слишком длинный.",
  display_name_required: "Укажите имя.",
  display_name_too_long: "Имя слишком длинное.",
  workspace_name_required: "Укажите название пространства.",
  workspace_name_too_long: "Название пространства слишком длинное.",
  workspace_not_found: "Пространство не найдено.",
  workspace_not_team: "Личное пространство недоступно для задач. Переключитесь на командное.",
  project_not_found: "Проект не найден или недоступен.",
  project_name_required: "Укажите название проекта.",
  project_name_too_long: "Название проекта слишком длинное.",
  project_prefix_required: "Укажите префикс проекта.",
  project_prefix_invalid: "Префикс должен начинаться с буквы и содержать буквы и цифры.",
  prefix_taken: "Такой префикс уже используется в пространстве.",
  task_not_found: "Задача не найдена или недоступна.",
  view_not_found: "Представление не найдено или недоступно.",
  column_not_found: "Колонка не найдена.",
  column_in_use: "Колонка не пуста.",
  tag_not_found: "Тег не найден.",
  tag_name_taken: "Тег с таким названием уже существует.",
  user_not_found: "Пользователь не найден.",
  member_not_found: "Участник не найден.",
  forbidden: "Недостаточно прав для этого действия.",
  field_name_required: "Укажите название поля.",
  field_name_too_long: "Название поля слишком длинное.",
  field_name_taken: "Поле с таким названием уже существует.",
  field_type_invalid: "Некорректный тип поля.",
  field_options_invalid: "Проверьте варианты поля.",
  field_options_not_allowed: "Варианты доступны только для полей со списком.",
  field_setting_invalid: "Некорректные настройки поля.",
  field_value_invalid: "Некорректное значение поля.",
  field_value_required: "Поле обязательно для заполнения.",
  field_values_invalid: "Некорректные значения полей.",
  field_not_found: "Поле не найдено.",
  self_parent: "Задача не может быть родителем самой себе.",
  parent_cycle: "Нельзя создать цикл родительских задач.",
  service_unavailable: "Сервис временно недоступен.",
  network_error: "Сервер недоступен. Проверьте подключение.",
};

export const describeApiError = (status: number, code: string): string => {
  const known = ERROR_MESSAGES[code];
  if (known) {
    return known;
  }
  if (status === 401) {
    return "Требуется вход в аккаунт.";
  }
  if (status === 403) {
    return "Недостаточно прав для этого действия.";
  }
  if (status === 404) {
    return "Объект не найден или нет доступа.";
  }
  if (status >= 500) {
    return "Ошибка сервера. Попробуйте ещё раз.";
  }
  return `Ошибка запроса (${code}).`;
};

export const errorMessage = (error: unknown): string => {
  if (error instanceof ApiError) {
    return describeApiError(error.status, error.code);
  }
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return "Неизвестная ошибка.";
};
