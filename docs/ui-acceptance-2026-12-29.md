# KanSet UX Sprint 2 — отчёт о приёмке (2026-12-29)

Основание: `docs/ui-sprint-2.md`, `docs/ui-audit-2026-12-28.md`, `docs/ui-guidelines.md`. Приёмка выполнена на ветке `phase-6.4-ui-acceptance` (код `597a836`, docs `defd673`, поверх `f8c4724` — merge PR #16–#18) с локальными БД; production-БД не использовалась.

## Итог

- **UX Sprint 2 завершён: Sprint 2.1–2.4 и этапы 6.1–6.4 закрыты.**
- **Этапы 6.1–6.3** реализованы в PR #16 (`phase-6.1-ui-shell`), PR #17 (`phase-6.2-ui-board`), PR #18 (`phase-6.3-ui-team`) и подтверждены отчётами `report-6.1a` … `report-6.3c`.
- **Этап 6.4 (Sprint 2.4)** завершён на ветке `phase-6.4-ui-acceptance`: исправлены регрессии приёмки в `597a836` (сводная доска: поля/теги/права создания; обои на не-проектных экранах), обновлён `docs/ui-guidelines.md`, обновлена документация приёмки, выполнен финальный e2e/manual прогон — `report-6.4.md` / `result-6.4.json` (25/25), повторный регрессионный прогон этапов 6.1–6.3, скриншоты 6.4.
- **Документация обновлена:** этот отчёт, статусы в [ui-sprint-2.md](ui-sprint-2.md) и [ui-audit-2026-12-28.md](ui-audit-2026-12-28.md).

## Статус этапов и пунктов

- **6.1a (п. 1, 1.1–1.5)** — закрыт: saved views UI удалены, вкладки/тулбар — иконки, единое меню фильтров/сортировки/группировки, inline «+ Добавить задачу» в колонках, «Новая задача» убрана из шапки, устранён page overflow и лишняя полоса на 1440/4 колонки (`19/19`).
- **6.1b (п. 2.1–2.2)** — закрыт: порядок верхней навигации, `+` 44×44 с `aria-label`/`title`, icon-rail 64px с сохранением в `localStorage`, меню проекта `…` в сайдбаре, mobile-колонка 362px со snap (`15/15`).
- **6.1c (п. 2.3)** — закрыт: иконочные переключатели темы, удалён «Скрыть обои», яркие обои без бледного оверлея, выбор «Только этот проект» / «Применить ко всем проектам», миграция v27 (`14/14`).
- **6.2a (п. 3)** — закрыт: сводная доска в сайдбаре, объединение колонок по названию, бейджи проектов, фильтр по проекту, создание задачи в выбранный проект, перемещение, изоляция доступа через API `/summary-board` (`14/14`).
- **6.2b (п. 3.1)** — закрыт: иконочный рычажок быстрого перемещения на карточке, меню колонок без открытия панели, клавиатурная навигация, drag&drop и сводная доска, mobile-меню (`12/12`).
- **6.2c (п. 5)** — закрыт: стикеры с иконкой/цветом, создание из «Поля» и формы задачи, копирование/редактирование/архив/удаление, переиспользование в проектах, фильтр по стикеру, чипы на карточках (`17/17`).
- **6.3a (п. 4, участники и доступ)** — закрыт: страница «Участники и приглашения», матрица «участник × проект», выдача/смена/отзыв доступа, защита последнего владельца (`409`), режим «Только просмотр» (`18/18`).
- **6.3b (п. 4, приглашения)** — закрыт: создание/копирование/отзыв приглашений, фильтры статусов, принятие новым и существующим пользователем, серверная изоляция проектов, невалидная ссылка (`25/25`).
- **6.3c (п. 4/§7 п. 3, изоляция)** — закрыт: владелец видит все 6 проектов; участник с 3/5 проектами видит только их в сайдбаре, сводной и поиске; `404` на чужой проект; отзыв доступа без перезагрузки; терминальная ошибка отозванного приглашения; mobile 390/360 без overflow (`24/24`).
- **6.4 (Sprint 2.4)** — закрыт: финальный e2e/manual `25/25`, регрессионный прогон 6.1–6.3 на финальной ветке, скриншоты 6.4, документация приёмки; `report-6.4.md` / `result-6.4.json`.

## Проверки

- `npm test` — **922/922** passed (75 файлов)
- `npm run typecheck` — OK
- `npm run build` — OK (Vite предупреждает о чанке >500 КБ — вне рамок спринта)
- `npm run format:check` — OK
- `git diff --check` — чистый
- **Финальный браузерный прогон 6.4 (`verify-6.4.mjs`): 25/25 PASS** на `597a836` + docs.
- **Повторный регрессионный прогон на финальной ветке:** 6.1a 19/19, 6.1b 15/15, 6.1c 14/14; 6.2b 12/12, 6.2c 17/17; 6.3a 18/18, 6.3b 25/25, 6.3c 24/24. Исторический скрипт 6.2a (6/7) остановился на селекторе удалённого в 6.2b меню `⋯`; актуальные создание и quick-move на сводной проверены в 6.4.
- Неожиданных ошибок консоли/сети нет (401 `/api/auth/me` до входа и ожидаемые негативные `400/404/409/410` в тестовых сценариях задокументированы/отфильтрованы).

## Сценарии приёмки Sprint 2 (§7 ТЗ)

1. **Sprint 2.1 (6.1a–6.1c):** удалены представления из UI, иконочные вкладки/тулбар, inline-создание задачи в колонке, единое меню фильтров, нет page overflow и лишней полосы на 1440 при 4 колонках, сворачиваемый сайдбар, порядок навигации, `+` 44×44, действия проекта в `…`, «Скрыть обои» удалено, иконочная тема, яркие обои и выбор области применения, полноширинная mobile-колонка.
2. **Sprint 2.2 (6.2a–6.2c):** сводная доска с изоляцией проектов, создание задачи с выбором проекта, перемещение без открытия панели, рычажок на карточке, стикеры с иконкой/цветом, копированием и переиспользованием.
3. **Sprint 2.3 (6.3a–6.3c):** страница участников/приглашений, матрица доступа и роли, серверная изоляция для 3/5 проектов, приглашения (создание/копирование/отзыв/принятие), отзыв доступа без перезагрузки.
4. **Sprint 2.4 (6.4):** финальный прогон по всем сценариям и регрессиям, viewports/zoom/темы/overflow, скриншоты 6.4, обновлённые docs и статусы.

## Viewports, zoom, темы и overflow

- **Desktop 1440×900:** доска с 4 колонками — `.board-scroll` без горизонтальной полосы (`boardOverflow=0`), page overflow 0; сводная, участники, поиск — без overflow.
- **Desktop 1280×800 и 1024×768:** page overflow 0 (внутренний скролл доски допустим), скриншоты `6.4-board-1280x800.png`, `6.4-board-1024x768.png`.
- **Desktop zoom 67/80/100/125%:** эквивалентные viewport `2149×1342` (≈67%), `1800×1125` (≈80%), `1440×900` (100%), `1152×720` (≈125%) — page overflow 0; скриншот `6.4-board-2149x1342-(67%).png`.
- **Mobile 390×844 и 360×800:** доска, сводная, участники/приглашения и глобальный поиск — page overflow 0; колонка 362px (390) / 332px (360); диалог поиска вписывается. Скриншоты `6.4-*-mobile-390.png`, `6.4-*-mobile-360.png`.
- **Светлая/тёмная темы:** переключение и сохранение работают; page overflow 0 на доске в обеих темах и на сводной в тёмной; скриншоты `6.4-theme-light-desktop.png`, `6.4-theme-dark-desktop.png`, `6.4-summary-dark-desktop.png`.

## Отчёты и скриншоты

Папка этапа: [outbox/2026-12-28-kanset-ux-sprint-2](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2) (в git не коммитится). В `screens/` — **63 валидных скриншота** (отладочные `*-failure.png` удалены).

Отчёты и машинные результаты:

- [report-6.1a.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.1a.md), [result-6.1a.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.1a.json)
- [report-6.1b.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.1b.md), [result-6.1b.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.1b.json)
- [report-6.1c.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.1c.md), [result-6.1c.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.1c.json)
- [report-6.2a.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.2a.md), [result-6.2a.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.2a.json)
- [report-6.2b.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.2b.md), [result-6.2b.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.2b.json)
- [report-6.2c.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.2c.md), [result-6.2c.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.2c.json)
- [report-6.3a.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.3a.md), [result-6.3a.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.3a.json)
- [report-6.3b.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.3b.md), [result-6.3b.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.3b.json)
- [report-6.3c.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.3c.md), [result-6.3c.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.3c.json)
- [report-6.4.md](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/report-6.4.md), [result-6.4.json](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/result-6.4.json)

Ключевые скриншоты по этапам (полный список — в папке `screens/`):

- **6.1a:** `6.1a-board-4cols-desktop-1440.png`, `6.1a-unified-filters-desktop.png`, `6.1a-board-zoom125-like-1152.png`, `6.1a-board-zoom80-like-1800.png`, `6.1a-board-mobile-390.png`.
- **6.1b:** `6.1b-sidebar-desktop.png`, `6.1b-project-menu-sidebar.png`, `6.1b-sidebar-rail-desktop.png`, `6.1b-board-mobile-390.png`, `6.1b-drawer-mobile-390.png`.
- **6.1c:** `6.1c-wallpaper-workspace-desktop.png`, `6.1c-theme-dark-wallpaper-desktop.png`, `6.1c-theme-light-wallpaper-desktop.png`.
- **6.2a:** `6.2a-summary-board-desktop.png`, `6.2a-summary-filter-project.png`, `6.2a-summary-add-task.png`, `6.2a-summary-member-limited.png`, `6.2a-summary-mobile-390.png`.
- **6.2b:** `6.2b-quick-move-menu-desktop.png`, `6.2b-quick-move-menu-mobile-390.png`.
- **6.2c:** `6.2c-fields-panel-stickers-desktop.png`, `6.2c-new-task-sticker-picker-desktop.png`, `6.2c-new-sticker-quick-modal-desktop.png`, `6.2c-task-panel-stickers-desktop.png`, `6.2c-project-b-reused-sticker-desktop.png`, `6.2c-stickers-mobile-390.png`, `6.2c-task-panel-stickers-mobile-390.png`.
- **6.3a:** `6.3a-members-matrix-desktop.png`, `6.3a-granted-project-access-desktop.png`, `6.3a-members-limited-view-desktop.png`, `6.3a-members-empty-state-desktop.png`, `6.3a-members-mobile-390.png`.
- **6.3b:** `6.3b-invites-created-desktop.png`, `6.3b-invite-preview-auth-desktop.png`, `6.3b-new-user-accepted-desktop.png`, `6.3b-existing-user-accept-screen-desktop.png`, `6.3b-invites-used-members-desktop.png`, `6.3b-invalid-invite-desktop.png`, `6.3b-invites-mobile-390.png`.
- **6.3c:** `6.3c-owner-summary-6-projects-desktop.png`, `6.3c-invite-form-desktop.png`, `6.3c-member3-summary-desktop.png`, `6.3c-member3-search-desktop.png`, `6.3c-member5-summary-desktop.png`, `6.3c-invite-revoked-accept-desktop.png`, `6.3c-members-invites-mobile-390.png`, `6.3c-members-invites-mobile-360.png`, `6.3c-summary-member5-mobile-360.png`.
- **6.4:** `6.4-summary-desktop-1440.png`, `6.4-board-1280x800.png`, `6.4-board-1024x768.png`, `6.4-board-2149x1342-(67%).png`, `6.4-theme-light-desktop.png`, `6.4-theme-dark-desktop.png`, `6.4-summary-dark-desktop.png`, `6.4-board-mobile-390.png`, `6.4-summary-mobile-390.png`, `6.4-members-mobile-390.png`, `6.4-search-mobile-390.png`, `6.4-board-mobile-360.png`, `6.4-summary-mobile-360.png`, `6.4-members-mobile-360.png`, `6.4-search-mobile-360.png`.

## Остатки / вне рамок спринта

- Vite предупреждает о размере основного чанка (~838 КБ, 231 КБ gzip); code-splitting не входил в спринт.
- Ожидаемый 401 `/api/auth/me` до входа — документированное поведение; негативные тестовые `400/404/409/410` в отчётах этапов являются частью проверок.
- Production-деплой и production-БД в рамках приёмки не изменялись; обновление production идёт автоматически из `main` после merge PR #19.
- Ветки этапов сохранены для отката: `phase-6.1-ui-shell`, `phase-6.2-ui-board`, `phase-6.3-ui-team`, `phase-6.4-ui-acceptance`.
