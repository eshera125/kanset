import type { WorkspaceDto } from "@kanset/shared";

interface PersonalNoticeProps {
  workspace: WorkspaceDto;
  teamWorkspaces: WorkspaceDto[];
  onSelectWorkspace: (workspaceId: string) => void;
  heading: string;
}

export function PersonalNotice({
  workspace,
  teamWorkspaces,
  onSelectWorkspace,
  heading,
}: PersonalNoticeProps) {
  return (
    <section className="state-wrap">
      <div className="state-card">
        <p className="eyebrow">{workspace.name}</p>
        <h1>{heading}</h1>
        <p>
          Личное пространство зарезервировано для приватных данных и в этом этапе не обслуживает
          доски, задачи, заметки, места, календарь и представления. Переключитесь на командное
          пространство.
        </p>
        {teamWorkspaces.length > 0 ? (
          <div className="button-row">
            {teamWorkspaces.map((team) => (
              <button
                key={team.id}
                type="button"
                className="primary"
                onClick={() => onSelectWorkspace(team.id)}
              >
                Перейти в «{team.name}»
              </button>
            ))}
          </div>
        ) : (
          <p className="muted">
            Командных пространств пока нет — создайте пространство в боковой панели.
          </p>
        )}
      </div>
    </section>
  );
}
