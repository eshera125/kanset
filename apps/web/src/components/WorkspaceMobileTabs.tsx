import type { ProjectDto } from "@kanset/shared";

interface WorkspaceMobileTabsProps {
  readonly projects: readonly ProjectDto[];
  readonly summaryActive: boolean;
  readonly projectActive: boolean;
  readonly selectedProjectId: string | null;
  readonly onSelectSummary: () => void;
  readonly onSelectProject: (projectId: string) => void;
}

export function WorkspaceMobileTabs({
  projects,
  summaryActive,
  projectActive,
  selectedProjectId,
  onSelectSummary,
  onSelectProject,
}: WorkspaceMobileTabsProps) {
  const visibleProjects = projects.filter((project) => project.archivedAt === null);
  return (
    <nav className="mobile-workspace-tabs" aria-label="Вкладки пространства">
      <button
        type="button"
        className={`mobile-workspace-tab ${summaryActive ? "active" : ""}`.trim()}
        aria-current={summaryActive ? "page" : undefined}
        onClick={onSelectSummary}
      >
        Сводная
      </button>
      {visibleProjects.map((project) => {
        const active = projectActive && project.id === selectedProjectId;
        return (
          <button
            key={project.id}
            type="button"
            className={`mobile-workspace-tab ${active ? "active" : ""}`.trim()}
            aria-current={active ? "page" : undefined}
            title={project.name}
            onClick={() => onSelectProject(project.id)}
          >
            <span
              className="project-dot"
              style={{ background: project.color ?? undefined }}
              aria-hidden="true"
            />
            <span className="mobile-workspace-tab-label">{project.name}</span>
          </button>
        );
      })}
    </nav>
  );
}
