import { APP_NAME, APP_TAGLINE } from "@kanset/shared";

const highlights = [
  "Local-first: every device keeps its own copy and syncs when online.",
  "Workspaces: private E2EE personal space plus shared team spaces.",
  "Kanban, table, calendar, notes and places — without feature bloat.",
  "Open interfaces: MCP for assistants and ICS feeds for calendars.",
];

export function App() {
  return (
    <main className="shell">
      <section className="panel">
        <p className="eyebrow">pre-alpha</p>
        <h1>{APP_NAME}</h1>
        <p className="tagline">{APP_TAGLINE}</p>
        <ul className="highlights">
          {highlights.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p className="note">
          Repository scaffold. Product docs and the implementation plan live in <code>/docs</code>.
        </p>
      </section>
    </main>
  );
}
