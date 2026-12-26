import { useState } from "react";
import {
  isCustomFieldGroupField,
  type BoardGroupDto,
  type BoardGroupingField,
  type ColumnDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type TaskDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { buildCardFieldChips } from "../lib/fields";
import { formatDueDate } from "../lib/format";
import {
  buildBoardMoveRequest,
  PRIORITY_LABELS,
  resolveTaskFlagsByProject,
} from "../lib/view-utils";
import { FieldChips } from "./FieldChips";

interface BoardViewProps {
  groups: BoardGroupDto[];
  groupBy: BoardGroupingField;
  members: WorkspaceMemberDto[];
  permissionsByProject: Readonly<Record<string, ProjectPermissionsDto | undefined>>;
  columnsByProject: Readonly<Record<string, readonly Pick<ColumnDto, "id">[] | undefined>>;
  userId: string;
  movingTaskId: string | null;
  fieldSettings?: readonly ProjectFieldSettingDto[];
  fieldValuesByTask?: Readonly<Record<string, Record<string, unknown> | undefined>>;
  onOpenTask: (taskId: string) => void;
  onMove: (task: TaskDto, source: BoardGroupDto, target: BoardGroupDto) => void;
}

interface DragState {
  task: TaskDto;
  sourceKey: string;
}

export function BoardView({
  groups,
  groupBy,
  members,
  permissionsByProject,
  columnsByProject,
  userId,
  movingTaskId,
  fieldSettings = [],
  fieldValuesByTask = {},
  onOpenTask,
  onMove,
}: BoardViewProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const memberNames = new Map(members.map((member) => [member.userId, member.displayName]));
  const nameFor = (id: string): string => memberNames.get(id) ?? id;
  const fieldGrouping = isCustomFieldGroupField(groupBy);
  const canEditTask = (task: TaskDto): boolean =>
    movingTaskId === null &&
    !fieldGrouping &&
    resolveTaskFlagsByProject(permissionsByProject, task, userId).edit_tasks;

  if (groups.length === 0) {
    return (
      <div className="board-empty state-card">
        <p>Нет колонок для отображения. Включите скрытые колонки или смените группировку.</p>
      </div>
    );
  }

  return (
    <div className={`board-scroll ${fieldGrouping ? "field-grouping-board" : ""}`.trim()}>
      <div className="board">
        {groups.map((group) => {
          const canDrop =
            drag && canEditTask(drag.task)
              ? buildBoardMoveRequest(
                  drag.task,
                  groupBy,
                  drag.sourceKey,
                  group,
                  columnsByProject,
                ) !== null
              : false;
          const isDropTarget = dropTargetKey === group.key && canDrop;
          const columnClass = [
            "board-column",
            isDropTarget ? "drop-target" : "",
            group.hidden ? "column-hidden" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <section
              key={group.key}
              className={columnClass}
              onDragOver={(event) => {
                if (canDrop) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setDropTargetKey(group.key);
                }
              }}
              onDragLeave={(event) => {
                if (
                  dropTargetKey === group.key &&
                  !event.currentTarget.contains(event.relatedTarget as Node | null)
                ) {
                  setDropTargetKey(null);
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDropTargetKey(null);
                if (drag) {
                  const source = groups.find((item) => item.key === drag.sourceKey);
                  if (
                    canEditTask(drag.task) &&
                    source &&
                    buildBoardMoveRequest(drag.task, groupBy, source.key, group, columnsByProject)
                  ) {
                    onMove(drag.task, source, group);
                  }
                }
                setDrag(null);
              }}
            >
              <header className="column-header">
                <span
                  className="column-color"
                  style={{ background: group.color ?? undefined }}
                  aria-hidden="true"
                />
                <h3>{group.title}</h3>
                <span className="count">{group.tasks.length}</span>
                {group.isDone ? <span className="chip done">готовая</span> : null}
                {group.hidden ? <span className="chip muted-chip">скрыта</span> : null}
              </header>
              <div className="column-cards">
                {group.tasks.map((task) => {
                  const canEdit = canEditTask(task);
                  const moveOptions = groups.filter(
                    (target) =>
                      target.key !== group.key &&
                      buildBoardMoveRequest(task, groupBy, group.key, target, columnsByProject) !==
                        null,
                  );
                  const fieldChips = buildCardFieldChips(
                    fieldSettings,
                    fieldValuesByTask[task.id],
                    { members },
                  );
                  const cardClass = [
                    "task-card",
                    movingTaskId === task.id ? "moving" : "",
                    fieldGrouping ? "field-grouping" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <article
                      key={task.id}
                      className={cardClass}
                      role="button"
                      tabIndex={0}
                      draggable={canEdit}
                      onDragStart={(event) => {
                        if (!canEdit) {
                          event.preventDefault();
                          return;
                        }
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", task.id);
                        setDrag({ task, sourceKey: group.key });
                      }}
                      onDragEnd={() => {
                        setDrag(null);
                        setDropTargetKey(null);
                      }}
                      onClick={() => onOpenTask(task.id)}
                      onKeyDown={(event) => {
                        if (
                          event.target === event.currentTarget &&
                          (event.key === "Enter" || event.key === " ")
                        ) {
                          event.preventDefault();
                          onOpenTask(task.id);
                        }
                      }}
                    >
                      <div className="card-top">
                        <span className="human-id">{task.humanId}</span>
                        {task.priority !== "none" ? (
                          <span className={`chip priority-${task.priority}`}>
                            {PRIORITY_LABELS[task.priority]}
                          </span>
                        ) : null}
                        {task.completedAt ? <span className="chip done">выполнено</span> : null}
                        {task.archivedAt ? <span className="chip archived">архив</span> : null}
                      </div>
                      <p className="card-title">{task.title}</p>
                      {task.dueDate ||
                      task.assignees.length > 0 ||
                      task.tags.length > 0 ||
                      fieldChips.length > 0 ? (
                        <div className="card-meta">
                          {task.dueDate ? (
                            <span className="chip due">
                              Срок: {formatDueDate(task.dueDate, task.dueTime)}
                            </span>
                          ) : null}
                          {task.assignees.length > 0 ? (
                            <span className="chip assignee">
                              {task.assignees.map(nameFor).join(", ")}
                            </span>
                          ) : null}
                          {task.tags.map((tag) => (
                            <span
                              key={tag.id}
                              className="chip tag"
                              style={{ borderColor: tag.color ?? undefined }}
                            >
                              {tag.name}
                            </span>
                          ))}
                          <FieldChips chips={fieldChips} />
                        </div>
                      ) : null}
                      {canEdit && moveOptions.length > 0 ? (
                        <select
                          className="card-move"
                          value=""
                          aria-label={`Переместить ${task.humanId}`}
                          onClick={(event) => event.stopPropagation()}
                          onMouseDown={(event) => event.stopPropagation()}
                          onChange={(event) => {
                            const target = moveOptions.find(
                              (item) => item.key === event.target.value,
                            );
                            if (target) {
                              onMove(task, group, target);
                            }
                          }}
                        >
                          <option value="">Переместить…</option>
                          {moveOptions.map((target) => (
                            <option key={target.key} value={target.key}>
                              {target.title}
                            </option>
                          ))}
                        </select>
                      ) : null}
                    </article>
                  );
                })}
                {group.tasks.length === 0 ? <p className="column-empty">Нет задач</p> : null}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
