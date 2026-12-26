# UI Guidelines

KanSet's visual direction is inspired by YouGile's board screens: a dense, calm workspace
with a background wallpaper, translucent panels and compact task cards. Only UX patterns
are borrowed; no logos, artwork or brand text from YouGile are copied.

## Layout

- Left sidebar: workspace switcher at the top, project tree (grouped), personal views
  (`My tasks`, saved views), and a compact footer for settings/help.
- Top bar: breadcrumb/project name, global search, and view tabs.
- Main area: board columns or table/calendar/notes view.
- Project/board toolbar: group-by field, filters, sort, saved views, column visibility.
- Right side panel: task details and comments; on mobile, full-screen sheet.

## Wallpapers and surfaces

- Each project (or board) can have a background wallpaper:
  - built-in gallery plus custom upload;
  - shared for all members who can see the project;
  - personal toggle in user settings to hide wallpapers locally.
- Columns and sidebar use translucent/blurred glass panels over the wallpaper.
- Cards are compact, high-contrast white (or dark surface in dark theme), rounded, with
  title, sticker chips, counts and menu affordances.
- Sticker chips show a small color/icon and label; priority and status colors follow the
  column/field definitions.

## Density and typography

- Compact card density suitable for many tasks per column.
- System/Inter-like sans-serif; readable at 13–14px card text.
- Titles wrap to at most two lines on cards; full text in the task panel.
- Dark and light themes with sufficient contrast.

## Accessibility

- Keyboard navigation for board, cards and dialogs; focus outlines visible.
- Destructive actions have undo or confirmation where appropriate.
- Color is never the only indicator: icons/labels accompany statuses.
- Drag-and-drop actions have keyboard/menu equivalents.

## What not to add in v1

- Chat panes, message feeds or messenger-style UI.
- Analytics dashboards and report builders.
- Heavy onboarding tours, AI chat sidebars or CRM panels.
- External wallpaper services such as Unsplash (privacy and offline-first).
