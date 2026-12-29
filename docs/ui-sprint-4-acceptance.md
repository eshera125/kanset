# KanSet UX Sprint 4 — отчёт о реализации и приёмке (этап 8.4 / P2)

29.12.2026 · Ветка `phase-8-ui-sprint-4` · База `2b97cf6` + локальные изменения этапа 8.4

Основание: [ТЗ Sprint 4](ui-sprint-4.md), [гайд интерфейса](ui-guidelines.md). Реализованы этапы P0 (`bac60de`), P1 (`2b97cf6`) и P2 / этап 8.4 (текущая рабочая копия без коммита). Изменения API, sync, E2EE и серверных правил доступа не вносились; графика и бренд YouGile не копировались.

## Что закрыто на этапе 8.4 (P2)

1. **Тёмная тема и контраст (`apps/web/src/styles.css`, `apps/web/src/lib/theme.ts`, `apps/web/index.html`):**
   - Градиент `body` переведён в нейтральный графит под `#232833` / `#353a45`; `THEME_COLORS.dark`, `<meta name="theme-color">` и `manifest.webmanifest` (`theme_color`, `background_color`) обновлены на `#232833`.
   - Повышен контраст текстовых и интерактивных элементов (≥ 4,5:1): `--accent: #7cb9ff`, `--muted: #a9b5c7`, `--danger: #fda4a4`, фон `.primary` и `.brand-mark` `linear-gradient(135deg, #2563eb, #1d4ed8)`, `.notification-badge` `#dc2626`.
   - Для тёмной темы с обоями (`.has-wallpaper`) добавлены подложки на `.board-add-column-trigger` и `.summary-compact-header`, а также двойной фокус-контур (`:focus-visible`).
   - Светлая тема (`:root[data-theme="light"]`, `:root[data-theme="light"] body`) не изменялась.
2. **Типографика mobile 360/390 (`apps/web/src/styles.css`):**
   - Карточка (`.card-title`): `14px / 19px`, обычное начертание (`400`).
   - Строки фильтров (`.filter-row`): `15px / 20px`.
   - Заголовки (`.mobile-topbar strong`, `.project-title`, `.filter-dialog-header`, `.task-panel-header h2`): `16px / 21px`, полужирный (`600`).
   - Вкладки (`.mobile-workspace-tab`, `.task-mobile-tabs button`, `.topbar .tab`): `13px / 18px`.
   - Метки/чипы/счётчики (`.human-id`, `.chip`, `.badge`, `.count`, `.filter-reset-hint`, `.filter-row small`, `.column-empty`): `12px / 16px`.
3. **Единые SVG-иконки и доступность (`apps/web/src/components/NavIcons.tsx` и компоненты):**
   - Все ad-hoc inline `<svg>` и текстовые глифы действий (`×`, `⋯`, `⋮`, `←`, `‹`, `›`, `+`) переведены на единый компонент `NavIcon` (`viewBox="0 0 24 24"`, `stroke="currentColor"`, `strokeWidth: 1.8`, размеры `16–20 px`, `aria-hidden="true"`, `focusable="false"`). Закрывающие кнопки в 18 диалогах/панелях и стрелка строки фильтра также переведены на `NavIcon`; список имён экспортируется как `NAV_ICON_NAMES`.
   - Иконочные кнопки снабжены `aria-label` и `title`.
4. **Движение и жесты (`apps/web/src/styles.css`, `apps/web/src/components/BottomSheet.tsx`):**
   - Отклик кнопок/карточек/поповеров `120–140 мс`, появление шторок, панели задачи, модалок, фильтров и мобильного меню `180–220 мс` через `transform` и `opacity` без изменения ширины доски; повторное открытие мобильного меню плавно разворачивает `transform`.
   - Правило `@media (prefers-reduced-motion: reduce)` отключает анимации, переходы и плавную прокрутку; `scrollIntoView` не использует `behavior: "smooth"`.
   - В `BottomSheet.tsx` добавлен `isSystemEdgeGesture` (поля 24 px у левого и правого краёв экрана не блокируются `preventDefault()` в `touchmove` и не запускают drag ручки); `.board-scroll` сохраняет `overscroll-behavior-x: auto`.
5. **Тесты (`apps/web/src/lib/styles.test.ts`, `apps/web/src/components/NavIcons.test.ts`, `apps/web/src/lib/theme.test.ts`, `apps/web/src/lib/pwa.test.ts`):**
   - Добавлены статические CSS-регрессии тёмной темы, мобильной типографики и анимаций/reduced motion.
   - Добавлены unit-тесты на все 34 иконки `NavIcon` (по экспортируемому `NAV_ICON_NAMES`), отсутствие посторонних `<svg>` и текстовых глифов действий (включая повторяющиеся) в `.tsx`, `aria-label`/`title` и `isSystemEdgeGesture`.
   - `pwa.test.ts` проверяет `theme_color`/`background_color` манифеста и `<meta name="theme-color">` в `index.html`.

## Покрытие сценариев приёмки (код и тесты)

| Сценарий                                                              | Что покрыто в коде и тестах                                                                                           | Статус проверки на хосте                            |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Desktop `1440×900`, `1280×800`, `1024×768` и масштаб `67/80/100/125%` | Фиксированная ширина колонки `--board-column-width: 300px`, `overflow-x: clip`, адаптивные диалоги и `styles.test.ts` | Требуется прогон T3/куратором                       |
| Mobile `390×844` и `360×800`                                          | Полноширинные колонки, `BottomSheet`, `TaskPanel` tabs, типографика `14/19–16/21`, сценарии в `board.browser.tsx`     | Требуется прогон T3/куратором                       |
| Светлая и тёмная темы, яркие обои                                     | `theme.ts`, `theme.test.ts`, `wallpapers.test.ts`, `styles.test.ts`                                                   | Требуется визуальная проверка в браузере            |
| Reduced motion и edge-жесты                                           | `@media (prefers-reduced-motion: reduce)`, `isSystemEdgeGesture`, `NavIcons.test.ts`                                  | Требуется прогон тестов и проверка на устройстве    |
| PWA (установка, обновление, shortcuts, offline)                       | `pwa.ts`, `pwa.test.ts`, `precache.test.ts`, `offline.test.ts`, `index.html` и `manifest.webmanifest` (`#232833`)     | Требуется прогон `vitest` и проверка standalone PWA |
| Архив, восстановление, доступ, deep links                             | `project-archive.test.ts`, `access-matrix.test.ts`, `navigation.test.ts`, `summary-board.test.ts`, `invites.test.ts`  | Требуется прогон `vitest` и e2e на стенде           |

## Фактические проверки и оставшиеся ограничения

- **Ограничение среды:** на данном хосте запрещено запускать код проекта, тесты, сборку и линтеры. Ни одна проверка `typecheck`, `vitest`, `format:check`, `build` или браузерная приёмка фактически не запускалась; все выводы ниже статические.
- **Что проверено статически:** `git status` и `git diff` (частичные изменения сохранены, посторонние правки не затрагивались); отсутствие inline `<svg>` вне `NavIcons.tsx` и глифов действий `× ⋯ ⋮ ← › ‹` (включая `⋮⋮`), а также `title` у кнопки меню; наличие импорта `NavIcon` и использования в каждом изменённом файле; соответствие пропсов и типов (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `isolatedModules`), включая `NAV_ICON_NAMES`/`NavIconName`, `isSystemEdgeGesture` и фикстуры `theme.test.ts`/`styles.test.ts`; длины строк и стиль отступов/кавычек/запятых под Prettier (`printWidth: 100`); согласованность цветов `#232833`/`#353a45`/`#7cb9ff`/`#dc2626` в CSS, `theme.ts`, `index.html` и манифесте; наличие `prefers-reduced-motion`, `overscroll-behavior-x: auto` и защиты 24 px краёв в `BottomSheet.tsx`.
- **Пробелы покрытия:** контраст проверен ручным расчётом, автоматического расчёта контраста в тестах нет; CSS-тесты используют строковые регулярные выражения и чувствительны к переформатированию; `isSystemEdgeGesture` покрыт unit-тестом без реального touch-устройства; reduced motion проверяется по наличию CSS-правила, а не по вычисленным анимациям в браузере; нет e2e-проверки новых кнопок закрытия диалогов, оптического выравнивания иконок и PWA standalone/offline-сценариев.
- **Команды для запуска T3 / куратором после передачи:**
  - `npm run typecheck`
  - `npm test` (включая `apps/web/src/lib/styles.test.ts`, `apps/web/src/components/NavIcons.test.ts`, `apps/web/src/lib/theme.test.ts`, `apps/web/src/components/BoardView.test.ts`, `apps/web/src/components/TaskFilterBar.test.ts`, `apps/web/src/lib/pwa.test.ts`, `apps/web/src/lib/navigation.test.ts`, `apps/web/src/lib/project-archive.test.ts`, `apps/web/src/lib/access-matrix.test.ts`)
  - `npm run format:check`
  - `npm run build`
  - Браузерный прогон `apps/web/board.browser.html` и визуальная приёмка на `1440×900`, `1280×800`, `1024×768`, `390×844`, `360×800` при масштабе `67–125%`, в обеих темах, с `prefers-reduced-motion: reduce`, в PWA и по сценариям архива, ограниченного доступа и deep links.
