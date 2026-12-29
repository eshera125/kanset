# UI Guidelines

KanSet's visual direction is inspired by YouGile's board screens: a dense, calm workspace
with a background wallpaper, translucent panels and compact task cards. Only UX patterns
are borrowed; no logos, artwork or brand text from YouGile are copied.

## Layout

- Left sidebar: workspace switcher at the top, followed by top-level navigation with icons
  (`Мои задачи`, `Заметки`, `Места`, `Календарь`, `Участники и приглашения`), then the
  `Проекты` section with the workspace summary board pinned first, and spaces below.
  Saved views are not exposed in the sidebar or project UI.
- Sidebar collapse (desktop): collapses to a narrow icon rail (~56–64 px) with tooltips;
  the state is persisted in `localStorage`. On narrow screens (≤900 px) the sidebar is a
  drawer.
- Create actions use a compact `+` icon button (44×44 hit area, `aria-label`, tooltip).
- Project menu actions (`Настройки проекта`, `Поля`, `Автоматизации`, `Обои`) live in the
  project row `…` menu, not in the project header.
- Top bar: compact icon tabs for board/table/calendar/notes and a compact mobile header;
  there is no permanent `Новая задача` button in the header.
- Board toolbar: one compact filter menu (with active filter chips/badge) that contains
  filters, sort and grouping on desktop popover and mobile sheet; extra actions live in
  `…`. Project settings buttons are not on the board surface.
- Board columns: every column has an inline `+ Добавить задачу` composer (Enter creates,
  Esc cancels). The summary board adds a project selector to the composer and shows
  project badges on cards; columns merge project columns by normalized name.
- Summary board: workspace-wide board over accessible projects only; cards expose a
  compact icon quick-move menu (columns/projects where allowed), tags and sticker chips.
- Mobile: board columns take the full viewport width with horizontal snap scrolling; no
  page-level horizontal overflow.

## Wallpapers and surfaces

- A wallpaper can be set **for one project** or **workspace-wide** (`Применить ко всем
проектам`, admin/owner only). A project with no own background inherits the shared
  workspace wallpaper; an explicit `Без обоев` opts that project out.
- The workspace-wide wallpaper is shown on the summary board and other workspace views;
  the wallpaper picker highlights the inherited selection rather than `Без обоев`.
- There is no `Скрыть обои` toggle in the UI or settings.
- Wallpapers are available from the project sidebar `…` menu (`WallpaperPanel`).
  Built-in gradient presets and custom PNG/JPEG/WebP uploads (up to 5 MB) are supported.
- Wallpapers render at full vibrancy; translucent panels do not wash out the image.
- Columns and sidebar use translucent/blurred glass panels over the wallpaper.
- Cards are compact, high-contrast white (or dark surface in dark theme), rounded, with
  title, sticker chips, counts and menu affordances.
- Sticker chips show a small color/icon and label; priority and status colors follow the
  column/field definitions. Stickers are reusable workspace fields with icon, color,
  duplicate/edit/archive support and are shown on cards and in filters.

## Density and typography

- Compact card density suitable for many tasks per column.
- System/Inter-like sans-serif; readable at 13–14px card text.
- Titles wrap to at most two lines on cards; full text in the task panel.
- Dark and light themes with sufficient contrast; theme switches use compact icon buttons
  (`Светлая / Тёмная / Системная`) in the sidebar footer/account settings.

## Accessibility

- Keyboard navigation for board, cards and dialogs; focus outlines visible.
- Icon-only controls always have `aria-label`/`title` and a visible tooltip on desktop.
- Destructive actions have undo or confirmation where appropriate.
- Color is never the only indicator: icons/labels accompany statuses.
- Drag-and-drop actions have keyboard/menu equivalents, including the card quick-move
  menu.

## What not to add in v1

- Chat panes, message feeds or messenger-style UI.
- Analytics dashboards and report builders.
- Heavy onboarding tours, AI chat sidebars or CRM panels.
- External wallpaper services such as Unsplash (privacy and offline-first).
- Saved views UI in project/sidebar surfaces (server APIs remain for compatibility).
