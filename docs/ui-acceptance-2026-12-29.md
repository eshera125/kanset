# KanSet UX Sprint 2 — отчёт о приёмке (2026-12-29)

Основание: `docs/ui-sprint-2.md`, `docs/ui-audit-2026-12-28.md`, `docs/ui-guidelines.md`. Ветка `phase-6.4-ui-acceptance`, HEAD `597a836` (поверх `f8c4724`, merge PR #16–#18). Production и production-БД не затрагивались.

## Итог

- **Этапы 6.1–6.3 реализованы и подтверждены отчётами `report-6.1a` … `report-6.3c`** (PR #16 `phase-6.1-ui-shell`, PR #17 `phase-6.2-ui-board`, PR #18 `phase-6.3-ui-team`).
- **Sprint 2.1, 2.2, 2.3 закрыты** по функциональным сценариям и скриншотам этапов 6.1–6.3.
- **Этап 6.4 и Sprint 2.4 не закрыты полностью:** в `outbox/2026-12-28-kanset-ux-sprint-2` отсутствует `report-6.4`; независимый финальный e2e/manual прогон и CI-прогон для HEAD `597a836` в отчётах не зафиксированы. Коммит `597a836` содержит исправления регрессий приёмки (сводная доска/фильтры представлений, обои workspace-wide) и unit-тесты к ним; отдельного прогона этих изменений в outbox пока нет.
- **Документация обновлена:** этот отчёт, статусы в [ui-sprint-2.md](ui-sprint-2.md) и [ui-audit-2026-12-28.md](ui-audit-2026-12-28.md). `ui-guidelines.md` отражает новое поведение Sprint 2 (обновлён в `597a836`).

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
- **6.4 / Sprint 2.4** — в работе: этот отчёт и согласование статусов готовы, `report-6.4` и финальные скриншоты 6.4 отсутствуют.

## Проверки (по отчётам этапов)

Команды `npm run format:check`, `npm run typecheck`, `npm test`, `npm run build` и `git diff --check` во всех отчётах `6.1a` … `6.3c` зафиксированы зелёными на соответствующих ветках этапов:

- `report-6.1a`: `npm test` — **867/867** passed (67 файлов).
- `report-6.1b`: `npm test` — **870/870** passed (68 файлов).
- `report-6.1c`: `npm test` — **874/874** passed (68 файлов).
- `report-6.2a`: `npm test` — **884/884** passed (70 файлов).
- `report-6.2b`: `npm test` — **890/890** passed (71 файл).
- `report-6.2c`: `npm test` — **895/895** passed (71 файл).
- `report-6.3a`: `npm test` — **903/903** passed (73 файла).
- `report-6.3b`: `npm test` — **911/911** passed (74 файла).
- `report-6.3c`: `npm test` — **914/914** passed (74 файла).

Последний зафиксированный полный прогон — `914/914` в `report-6.3c`. Для HEAD `597a836` (с новыми тестами в `apps/server/src/views/views.test.ts`, `apps/web/src/components/WallpaperPanel.test.ts`, `apps/web/src/lib/summary-board.test.ts`, `apps/web/src/lib/wallpapers.test.ts`) результаты `format:check/typecheck/test/build` не зафиксированы в outbox — их нужно получить в рамках `report-6.4`/CI. В этом docs-изменении проверки не запускались.

## Сценарии приёмки Sprint 2 (§7 ТЗ)

1. **Sprint 2.1 (6.1a–6.1c):** закрыты удаление представлений из UI, иконочные вкладки/тулбар, inline-создание задачи в колонке, единое меню фильтров, отсутствие page overflow и лишней полосы на 1440 при 4 колонках, сворачиваемый сайдбар, порядок навигации, `+` 44×44, действия проекта в `…`, удаление «Скрыть обои», иконочная тема, яркие обои и выбор области применения, полноширинная mobile-колонка.
2. **Sprint 2.2 (6.2a–6.2c):** закрыты сводная доска с изоляцией проектов, создание задачи с выбором проекта, перемещение без открытия панели, рычажок на карточке и стикеры с иконкой/цветом, копированием и переиспользованием.
3. **Sprint 2.3 (6.3a–6.3c):** закрыты страница участников/приглашений, матрица доступа и роли, серверная изоляция для 3/5 проектов, приглашения (создание/копирование/отзыв/принятие) и отзыв доступа без перезагрузки.
4. **Sprint 2.4 (6.4):** частично — обновлены docs и статусы; полный финальный e2e/manual прогон, скриншоты 6.4 и `report-6.4` ожидаются.

## Viewports, zoom, темы и overflow

- **Desktop 1440×900:** основной стенд отчётов `6.1a`–`6.3c`; подтверждены сценарии и скриншоты по всем этапам.
- **Desktop 1280×800 и 1024×768:** в `report-6.1a` измерено отсутствие page overflow; `.board-scroll` прокручивается только когда колонки не помещаются (`overflow-x: auto`). Отдельные скриншоты для этих ширины в outbox не приложены.
- **Desktop zoom 67/80/100/125%:** в `report-6.1a` проверены эквивалентные viewport `2149×1342` (≈67%), `1800×1125` (≈80%), `1440×900` (100%), `1152×720` (≈125%) — page overflow отсутствует. На 1440 при 4 колонках `.board-scroll` `scrollWidth = clientWidth = 1120`, полосы нет. Скриншоты есть для 1440, ≈125% (`6.1a-board-zoom125-like-1152.png`) и ≈80% (`6.1a-board-zoom80-like-1800.png`); отдельного скриншота 67% нет.
- **Mobile 390×844:** проверен во всех отчётах `6.1a`–`6.3c`; page overflow `0`, полноширинная колонка 362px со snap, компактная шапка, drawer и меню работают.
- **Mobile 360×800:** в `report-6.3c` подтверждены страницы участников/приглашений и сводная доска участника с 5 проектами без page overflow; скриншоты `6.3c-members-invites-mobile-360.png`, `6.3c-summary-member5-mobile-360.png`. Полный свип остальных экранов на 360 в отчётах 6.1–6.2 не зафиксирован.
- **Светлая/тёмная темы:** в `report-6.1c` проверены переключение и сохранение темы, тёмная и светлая тема с обоями (desktop 1440×900); скриншоты `6.1c-theme-dark-wallpaper-desktop.png`, `6.1c-theme-light-wallpaper-desktop.png`.
- **Page overflow:** отсутствует на 1024×768, 1152×720, 1280×800, 1440×900, 1800×1125, 2149×1342 (`report-6.1a`) и на mobile 390 во всех этапах; на 360 — в проверенных сценариях `report-6.3c`. Внутренние скролл-контейнеры (`.board-scroll`, таблица) скроллятся только при реальном переполнении. Для HEAD `597a836` финальный замер не зафиксирован.

## Отчёты и скриншоты

Папка этапа: [outbox/2026-12-28-kanset-ux-sprint-2](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2) (в git не коммитится). В `screens/` — **48 валидных скриншотов**; 5 файлов `6.2b-failure.png`, `6.2c-failure.png`, `6.3a-failure.png`, `6.3b-failure.png`, `6.3c-failure.png` исключены как артефакты отладки.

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
- `report-6.4.md` / `result-6.4.json` — **отсутствуют**; папка [screens/](../../../assistant/outbox/2026-12-28-kanset-ux-sprint-2/screens).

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

## Остатки и открытые пункты

- `report-6.4` отсутствует: не зафиксированы финальный e2e/manual прогон по всем сценариям Sprint 2 на HEAD `597a836`, скриншоты 6.4 и результаты `format:check`/`typecheck`/`test`/`build` для этого HEAD.
- Нет отдельных скриншотов для 1280×800, 1024×768 и zoom 67% (есть только замеры overflow в `report-6.1a`).
- На 360×800 в отчётах Sprint 2 проверены только страницы 6.3c; полный свип 360 остаётся на этап 6.4.
- Ожидаемый 401 `/api/auth/me` до входа сохранён как документированное исключение; в `report-6.3a`/`6.3b`/`6.3c` есть ожидаемые тестовые `400/404/409` негативных проверок.
- `outbox/` не коммитится; production-деплой и production-БД в рамках приёмки не менялись.
