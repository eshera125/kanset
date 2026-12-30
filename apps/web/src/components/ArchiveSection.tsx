import { useEffect, useMemo, useRef, useState } from "react";
import {
  groupArchivedTasksByBatch,
  type ArchiveDoneColumnResult,
  type TaskDto,
} from "@kanset/shared";
import { errorMessage } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import {
  ARCHIVE_PAGE_SIZE,
  ARCHIVE_SEARCH_DEBOUNCE_MS,
  describeArchiveBatchResult,
  type ArchiveTaskNotice,
  type ArchiveTaskPage,
  type ArchiveTaskQuery,
} from "../lib/task-archive";
import { NavIcon } from "./NavIcons";

export interface ArchiveSectionProps {
  readonly columnKey: string;
  readonly columnTitle: string;
  readonly activeRootCount: number;
  readonly canHide: boolean;
  readonly loadArchive: (query: ArchiveTaskQuery, signal?: AbortSignal) => Promise<ArchiveTaskPage>;
  readonly onHideCompleted?: (
    query?: ArchiveTaskQuery,
  ) => Promise<ArchiveDoneColumnResult | string | void> | ArchiveDoneColumnResult | string | void;
  readonly onOpenTask: (taskId: string) => void;
  readonly onRestore: (task: TaskDto) => Promise<string | void> | string | void;
  readonly canRestore: (task: TaskDto) => boolean;
  readonly projectForTask?: (
    task: TaskDto,
  ) => { readonly name: string; readonly color?: string | null } | undefined;
  readonly initialCount?: number | null;
  readonly pageSize?: number;
}

const safeDomId = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, "-");

export function ArchiveSection({
  columnKey,
  columnTitle,
  activeRootCount,
  canHide,
  loadArchive,
  onHideCompleted,
  onOpenTask,
  onRestore,
  canRestore,
  projectForTask,
  initialCount = null,
  pageSize = ARCHIVE_PAGE_SIZE,
}: ArchiveSectionProps) {
  const [count, setCount] = useState<number | null>(initialCount);
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [hiding, setHiding] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<ArchiveTaskNotice | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const loadArchiveRef = useRef(loadArchive);
  loadArchiveRef.current = loadArchive;
  const panelId = `column-archive-panel-${safeDomId(columnKey)}`;

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    loadArchiveRef
      .current({ search: "", limit: 1, offset: 0 }, controller.signal)
      .then((page) => {
        if (!cancelled) {
          setCount(page.total);
        }
      })
      .catch(() => {
        // The counter is optional; the column remains usable when it fails.
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [columnKey, activeRootCount, refreshToken]);

  useEffect(() => {
    if (!expanded || search === debouncedSearch) {
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
    }, ARCHIVE_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [expanded, search, debouncedSearch]);

  useEffect(() => {
    if (!expanded) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setListError(null);
    loadArchiveRef
      .current({ search: debouncedSearch, limit: pageSize, offset: 0 }, controller.signal)
      .then((page) => {
        if (cancelled) {
          return;
        }
        setTasks([...page.tasks]);
        setTotal(page.total);
        setHasMore(page.tasks.length > 0 && page.tasks.length < page.total);
      })
      .catch((caught: unknown) => {
        if (cancelled || controller.signal.aborted) {
          return;
        }
        setListError(errorMessage(caught));
        setHasMore(false);
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [expanded, debouncedSearch, pageSize, columnKey, refreshToken]);

  const batches = useMemo(() => groupArchivedTasksByBatch(tasks), [tasks]);

  const loadMore = async () => {
    if (loadingMore || loading || !hasMore) {
      return;
    }
    setLoadingMore(true);
    setListError(null);
    const offset = tasks.length;
    try {
      const page = await loadArchiveRef.current({
        search: debouncedSearch,
        limit: pageSize,
        offset,
      });
      setTasks((current) => {
        const seen = new Set(current.map((item) => item.id));
        const next = [...current];
        for (const task of page.tasks) {
          if (!seen.has(task.id)) {
            seen.add(task.id);
            next.push(task);
          }
        }
        return next;
      });
      setTotal(page.total);
      setHasMore(page.tasks.length > 0 && offset + page.tasks.length < page.total);
    } catch (caught: unknown) {
      setListError(errorMessage(caught));
    } finally {
      setLoadingMore(false);
    }
  };

  const handleHideCompleted = async () => {
    if (!onHideCompleted || hiding) {
      return;
    }
    setHiding(true);
    setActionError(null);
    setNotice(null);
    try {
      const result = await Promise.resolve(onHideCompleted());
      if (typeof result === "string" && result.length > 0) {
        setActionError(result);
        return;
      }
      if (result && typeof result === "object") {
        const nextNotice = describeArchiveBatchResult(result, activeRootCount);
        if (nextNotice) {
          if (nextNotice.kind === "error") {
            setActionError(nextNotice.message);
          } else {
            setNotice(nextNotice);
          }
        }
        if (result.archivedCount > 0) {
          setCount((current) => Math.max(0, (current ?? 0) + result.archivedCount));
          setRefreshToken((value) => value + 1);
        }
      }
    } catch (caught: unknown) {
      setActionError(errorMessage(caught));
    } finally {
      setHiding(false);
    }
  };

  const handleRestore = async (task: TaskDto) => {
    if (restoringId !== null) {
      return;
    }
    setRestoringId(task.id);
    setActionError(null);
    setNotice(null);
    try {
      const error = await Promise.resolve(onRestore(task));
      if (typeof error === "string" && error.length > 0) {
        setActionError(error);
        return;
      }
      setTasks((current) => current.filter((item) => item.id !== task.id));
      setTotal((current) => Math.max(0, current - 1));
      setCount((current) => (current === null ? null : Math.max(0, current - 1)));
      setRefreshToken((value) => value + 1);
      setNotice({ kind: "success", message: `Задача «${task.title}» возвращена из архива.` });
    } catch (caught: unknown) {
      setActionError(errorMessage(caught));
    } finally {
      setRestoringId(null);
    }
  };

  const showHideAction = canHide && onHideCompleted !== undefined && activeRootCount > 0;
  const showArchive = count !== null && count > 0;

  if (!showHideAction && !showArchive && !actionError && !notice) {
    return null;
  }

  return (
    <section className="column-archive" aria-label={`Архив колонки ${columnTitle}`}>
      {showHideAction ? (
        <div className="column-archive-actions">
          <button
            type="button"
            className="ghost small column-archive-hide"
            disabled={hiding}
            onClick={() => void handleHideCompleted()}
          >
            <NavIcon name="archive" size={14} />
            <span>
              {hiding
                ? "Архивация выполненных…"
                : `Скрыть выполненные в архив (${activeRootCount})`}
            </span>
          </button>
        </div>
      ) : null}
      {notice ? (
        <p className={`column-archive-message ${notice.kind}`} role="status" aria-live="polite">
          {notice.message}
        </p>
      ) : null}
      {actionError ? (
        <p className="field-error column-archive-message" role="alert">
          {actionError}
        </p>
      ) : null}
      {showArchive ? (
        <>
          <button
            type="button"
            className="column-archive-toggle"
            aria-expanded={expanded}
            aria-controls={expanded ? panelId : undefined}
            onClick={() => setExpanded((current) => !current)}
          >
            <NavIcon
              name="chevron-right"
              size={14}
              className={`column-archive-chevron ${expanded ? "is-expanded" : ""}`.trim()}
            />
            <NavIcon name="archive" size={14} />
            <span>Архив ({count})</span>
          </button>
          {expanded ? (
            <div id={panelId} className="column-archive-panel">
              <label className="column-archive-search">
                <NavIcon name="search" size={14} />
                <input
                  type="search"
                  value={search}
                  aria-label="Поиск по архиву"
                  placeholder="Поиск по архиву"
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              {listError ? (
                <div className="column-archive-error" role="alert">
                  <span>{listError}</span>
                  <button
                    type="button"
                    className="ghost small"
                    onClick={() => setRefreshToken((value) => value + 1)}
                  >
                    Повторить
                  </button>
                </div>
              ) : null}
              {loading ? <p className="muted small">Загрузка архива…</p> : null}
              {!loading && !listError && tasks.length === 0 ? (
                <p className="muted small">
                  {debouncedSearch.trim().length > 0
                    ? "В архиве ничего не найдено."
                    : "Архив пуст."}
                </p>
              ) : null}
              {!loading && tasks.length > 0 ? (
                <div className="column-archive-batches">
                  {batches.map((batch) => (
                    <section className="column-archive-batch" key={batch.key}>
                      <h4 className="column-archive-batch-title">
                        <span>
                          {batch.archivedAt
                            ? `Пачка от ${formatDateTime(batch.archivedAt)}`
                            : "Без даты архивации"}
                        </span>
                        <span className="column-archive-batch-count">{batch.tasks.length}</span>
                      </h4>
                      <ul className="column-archive-list">
                        {batch.tasks.map((task) => {
                          const project = projectForTask?.(task);
                          const restoring = restoringId === task.id;
                          const archiveable = canRestore(task);
                          return (
                            <li
                              key={task.id}
                              className={`column-archive-row ${task.parentId ? "is-subtask" : ""}`.trim()}
                            >
                              <div className="column-archive-row-main">
                                <button
                                  type="button"
                                  className="column-archive-open"
                                  aria-label={`Открыть задачу ${task.humanId}: ${task.title}`}
                                  onClick={() => onOpenTask(task.id)}
                                >
                                  {task.title}
                                </button>
                                <div className="column-archive-meta">
                                  {project ? (
                                    <span
                                      className="chip project-chip column-archive-project"
                                      title={`Проект: ${project.name}`}
                                    >
                                      <span
                                        className="project-dot"
                                        style={{ background: project.color ?? undefined }}
                                        aria-hidden="true"
                                      />
                                      <span>{project.name}</span>
                                    </span>
                                  ) : null}
                                  {task.parentId ? (
                                    <span className="chip muted-chip">Подзадача</span>
                                  ) : null}
                                  {task.completedAt ? (
                                    <span className="column-archive-date">
                                      Выполнена: {formatDateTime(task.completedAt)}
                                    </span>
                                  ) : null}
                                  {task.archivedAt ? (
                                    <span className="column-archive-date">
                                      В архиве: {formatDateTime(task.archivedAt)}
                                    </span>
                                  ) : null}
                                </div>
                              </div>
                              {archiveable ? (
                                <button
                                  type="button"
                                  className="ghost small column-archive-restore"
                                  disabled={restoringId !== null}
                                  aria-label={`Вернуть из архива задачу ${task.humanId}`}
                                  onClick={() => void handleRestore(task)}
                                >
                                  {restoring ? "Возврат…" : "Вернуть из архива"}
                                </button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ))}
                </div>
              ) : null}
              {hasMore && !loading ? (
                <button
                  type="button"
                  className="ghost small column-archive-more"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? "Загрузка…" : "Показать ещё"}
                </button>
              ) : null}
              {total > 0 && tasks.length < total && !hasMore && !loading ? (
                <p className="muted small">
                  Показано {tasks.length} из {total}.
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
