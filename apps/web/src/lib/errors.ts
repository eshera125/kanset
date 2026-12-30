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
  invalid_current_password: "Неверный текущий пароль.",
  current_password_required: "Укажите текущий пароль.",
  current_password_too_long: "Текущий пароль слишком длинный.",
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
  workspace_color_invalid: "Некорректный цвет пространства.",
  workspace_color_too_long: "Цвет пространства слишком длинный.",
  workspace_icon_invalid: "Некорректная иконка пространства.",
  workspace_icon_too_long: "Значение иконки пространства слишком длинное.",
  workspace_not_found: "Пространство не найдено.",
  workspace_not_team: "Личное пространство не поддерживает это действие.",
  project_not_found: "Проект не найден или недоступен.",
  project_background_invalid: "Некорректные обои проекта.",
  user_background_invalid: "Некорректные обои профиля.",
  user_background_too_long: "Значение обоев профиля слишком длинное.",
  workspace_background_invalid: "Некорректные обои пространства.",
  workspace_background_too_long: "Значение обоев пространства слишком длинное.",
  wallpaper_type_invalid: "Поддерживаются только PNG, JPEG и WebP.",
  wallpaper_too_large: "Файл обоев слишком большой (максимум 5 МБ).",
  wallpaper_empty: "Файл обоев пустой.",
  wallpaper_not_found: "Загруженные обои не найдены.",
  cover_type_invalid: "Для обложки поддерживаются только PNG, JPEG и WebP.",
  cover_too_large: "Файл обложки слишком большой (максимум 5 МБ).",
  cover_not_found: "Обложка задачи не найдена.",
  project_name_required: "Укажите название проекта.",
  project_name_too_long: "Название проекта слишком длинное.",
  project_prefix_required: "Укажите префикс проекта.",
  project_prefix_too_long: "Префикс проекта слишком длинный.",
  project_prefix_invalid: "Префикс должен начинаться с буквы и содержать буквы и цифры.",
  project_color_invalid: "Некорректный цвет проекта.",
  project_color_too_long: "Цвет проекта слишком длинный.",
  project_icon_invalid: "Некорректная иконка проекта.",
  project_icon_too_long: "Значение иконки проекта слишком длинное.",
  project_description_invalid: "Некорректное описание проекта.",
  project_description_too_long: "Описание проекта слишком длинное.",
  prefix_taken: "Такой префикс уже используется в пространстве.",
  role_not_found: "Роль проекта не найдена.",
  role_immutable: "Встроенную роль нельзя изменить или удалить.",
  role_name_taken: "Роль с таким названием уже существует.",
  role_in_use: "Роль назначена участникам и не может быть удалена.",
  project_role_name_required: "Укажите название роли.",
  project_role_name_too_long: "Название роли слишком длинное.",
  project_member_not_found: "Участник проекта не найден.",
  project_member_exists: "Участник уже добавлен в проект.",
  group_not_found: "Группа не найдена.",
  task_not_found: "Задача не найдена или недоступна.",
  note_not_found: "Заметка не найдена или недоступна.",
  view_not_found: "Представление не найдено или недоступно.",
  column_not_found: "Колонка не найдена.",
  column_in_use: "Колонка не пуста.",
  column_name_required: "Укажите название колонки.",
  column_name_too_long: "Название колонки слишком длинное.",
  color_invalid: "Некорректный цвет.",
  color_too_long: "Значение цвета слишком длинное.",
  tag_not_found: "Тег не найден.",
  tag_name_taken: "Тег с таким названием уже существует.",
  user_not_found: "Пользователь не найден.",
  member_not_found: "Участник не найден.",
  member_exists: "Пользователь уже состоит в пространстве.",
  last_owner: "Нельзя удалить последнего владельца или изменить его роль.",
  last_manager: "В проекте должен остаться управляющий.",
  invite_invalid: "Ссылка приглашения недействительна.",
  invite_not_found: "Приглашение не найдено.",
  invite_expired: "Срок действия приглашения истёк.",
  invite_used: "Приглашение уже использовано.",
  invite_revoked: "Приглашение отозвано.",
  forbidden: "Недостаточно прав для этого действия.",
  field_name_required: "Укажите название поля.",
  field_name_too_long: "Название поля слишком длинное.",
  field_name_taken: "Поле с таким названием уже существует.",
  field_type_invalid: "Некорректный тип поля.",
  field_color_invalid: "Некорректный цвет поля.",
  field_icon_invalid: "Некорректная иконка поля.",
  field_options_invalid: "Проверьте варианты поля.",
  field_options_not_allowed: "Варианты доступны только для полей со списком.",
  field_setting_invalid: "Некорректные настройки поля.",
  field_value_invalid: "Некорректное значение поля.",
  field_value_required: "Поле обязательно для заполнения.",
  field_values_invalid: "Некорректные значения полей.",
  field_not_found: "Поле не найдено.",
  self_parent: "Задача не может быть родителем самой себе.",
  parent_cycle: "Нельзя создать цикл родительских задач.",
  self_mirror: "Задача не может быть зеркалом самой себе.",
  mirror_cycle: "Нельзя создать цикл зеркал.",
  mirror_not_root: "Зеркало может ссылаться только на оригинал задачи.",
  mirror_cross_workspace: "Зеркало можно создать только в проекте того же пространства.",
  service_unavailable: "Сервис временно недоступен.",
  network_error: "Сервер недоступен. Проверьте подключение.",
  automation_settings_invalid: "Проверьте настройки автоматизаций.",
  transfer_rule_invalid: "Проверьте параметры правила передачи.",
  on_drop_rule_invalid: "Проверьте параметры правила on-drop.",
  automation_delay_invalid: "Задержка архивации должна быть целым числом от 0 до 3650 дней.",
  automation_assignee_required: "Выберите участника для режима «Конкретный участник».",
  automation_member_unavailable: "Выбранный участник недоступен в этом пространстве.",
  automation_field_unavailable: "Выбранное поле недоступно на доске.",
  automation_source_columns_required: "Выберите хотя бы одну исходную колонку.",
  automation_source_column_unavailable: "Исходная колонка недоступна в этом проекте.",
  automation_target_project_required: "Выберите целевой проект.",
  automation_target_column_required: "Выберите целевую колонку.",
  automation_target_column_unavailable: "Целевая колонка недоступна в выбранном проекте.",
  automation_on_drop_column_required: "Выберите колонку-триггер.",
  automation_on_drop_column_unavailable: "Колонка-триггер недоступна в этом проекте.",
  automation_on_drop_column_duplicate: "Для этой колонки уже существует правило on-drop.",
  automation_set_column_unavailable: "Колонка для переноса недоступна в этом проекте.",
  automation_action_required: "Добавьте хотя бы одно действие правила.",
  assignee_conflict: "Участника нельзя одновременно добавить и убрать.",
  assignee_mode_invalid: "Некорректный режим назначения участника.",
  due_date_required: "Укажите срок, если задано время.",
  due_date_invalid: "Некорректная дата срока.",
  due_time_invalid: "Некорректное время срока.",
  rule_conflict: "Правило для этой колонки уже существует.",
  rule_not_found: "Правило не найдено или недоступно.",
  place_name_required: "Укажите название места.",
  place_name_too_long: "Название места слишком длинное.",
  place_address_invalid: "Некорректный адрес места.",
  place_address_too_long: "Адрес места слишком длинный.",
  place_id_required: "Укажите место.",
  place_id_too_long: "Идентификатор места слишком длинный.",
  place_not_found: "Место не найдено или недоступно.",
  latitude_invalid: "Широта должна быть числом от -90 до 90.",
  longitude_invalid: "Долгота должна быть числом от -180 до 180.",
  coordinates_incomplete: "Укажите и широту, и долготу.",
  maps_disabled: "Карты и геокодер отключены на сервере.",
  geocoder_unavailable: "Геокодер временно недоступен. Попробуйте позже.",
  geocode_query_required: "Укажите адрес или место для поиска.",
  geocode_query_too_long: "Строка поиска слишком длинная.",
  geocode_limit_invalid: "Некорректный лимит результатов поиска.",
  feed_token_not_found: "Токен календаря не найден.",
  feed_token_limit_reached: "Достигнут лимит активных токенов календаря.",
  subscription_not_found: "Подписка на календарь не найдена.",
  subscription_limit_reached: "Достигнут лимит внешних календарей.",
  subscription_url_taken: "Такая ссылка на календарь уже добавлена.",
  calendar_fetch_failed:
    "Не удалось загрузить внешний календарь. Проверьте ссылку и попробуйте позже.",
  calendar_feed_label_invalid: "Некорректная метка токена.",
  calendar_feed_label_too_long: "Метка токена слишком длинная.",
  calendar_subscription_name_required: "Укажите название календаря.",
  calendar_subscription_name_too_long: "Название календаря слишком длинное.",
  calendar_subscription_url_required: "Укажите ссылку на ICS-календарь.",
  calendar_subscription_url_too_long: "Ссылка на календарь слишком длинная.",
  calendar_subscription_url_invalid: "Некорректная ссылка на календарь.",
  calendar_subscription_url_protocol: "Поддерживаются только http(s)-ссылки.",
  calendar_subscription_color_invalid: "Некорректный цвет календаря.",
  calendar_subscription_color_too_long: "Цвет календаря слишком длинный.",
  calendar_subscription_enabled_invalid: "Некорректное значение включения календаря.",
  calendar_from_invalid: "Некорректная начальная дата диапазона.",
  calendar_to_invalid: "Некорректная конечная дата диапазона.",
  calendar_workspace_id_invalid: "Некорректный идентификатор пространства.",
  calendar_workspace_id_too_long: "Идентификатор пространства слишком длинный.",
  calendar_project_ids_invalid: "Некорректный список проектов.",
  calendar_project_ids_too_many: "Слишком много проектов в запросе.",
  notification_not_found: "Уведомление не найдено.",
  notification_kind_invalid: "Некорректный тип уведомления.",
  notification_flag_invalid: "Некорректное значение настройки уведомлений.",
  notification_due_reminder_before_minutes_invalid: "Укажите целое число минут от 0 до 43200.",
  notification_preferences_field_invalid: "Некорректное поле настроек уведомлений.",
  notification_read_invalid: "Некорректный статус прочтения уведомления.",
  notification_unread_only_invalid: "Некорректный фильтр уведомлений.",
  notification_limit_invalid: "Некорректный лимит списка уведомлений.",
  notification_offset_invalid: "Некорректное смещение списка уведомлений.",
  token_not_found: "Токен MCP не найден.",
  token_limit_exceeded: "Достигнут лимит активных токенов MCP.",
  scope_forbidden: "Недостаточно прав для выбранной области токена.",
  write_disabled: "Запись через MCP отключена.",
  rate_limited: "Слишком много запросов. Попробуйте позже.",
  invalid_label: "Некорректное название токена.",
  invalid_scope: "Некорректный режим доступа токена.",
  invalid_expiry: "Некорректный срок действия токена.",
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

export const isAccessError = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.status === 401 || error.status === 403 || error.status === 404);

export const errorMessage = (error: unknown): string => {
  if (error instanceof ApiError) {
    return describeApiError(error.status, error.code);
  }
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return "Неизвестная ошибка.";
};
