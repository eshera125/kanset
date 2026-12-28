import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { ProjectDto, WorkspaceDto } from "@kanset/shared";
import { api } from "../api";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  defaultGlobalSearchScope,
  EMPTY_GLOBAL_SEARCH_RESPONSE,
  executeGlobalSearch,
  GLOBAL_SEARCH_DEBOUNCE_MS,
  GLOBAL_SEARCH_MAX_QUERY_LENGTH,
  isAbortError,
  normalizeGlobalSearchQuery,
  type GlobalSearchResponse,
  type GlobalSearchResult,
  type GlobalSearchScope,
} from "../lib/global-search";

interface GlobalSearchDialogProps {
  workspaces: readonly WorkspaceDto[];
  selectedWorkspaceId: string | null;
  currentProjects?: readonly ProjectDto[];
  onClose: () => void;
  onSelect: (result: GlobalSearchResult) => void;
}

export function GlobalSearchDialog({
  workspaces,
  selectedWorkspaceId,
  currentProjects,
  onClose,
  onSelect,
}: GlobalSearchDialogProps) {
  const teamWorkspaces = workspaces.filter((workspace) => workspace.kind === "team");
  const selectedWorkspace =
    workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? null;
  const [scope, setScope] = useState<GlobalSearchScope>(() =>
    defaultGlobalSearchScope(selectedWorkspace, teamWorkspaces.length),
  );
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<GlobalSearchResponse>(EMPTY_GLOBAL_SEARCH_RESPONSE);
  const [searchedQuery, setSearchedQuery] = useState("");
  const [retryToken, setRetryToken] = useState(0);

  const dialogRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestSeqRef = useRef(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unregisterEscape = registerEscapeLayer(
      () => onCloseRef.current(),
      ESCAPE_LAYER_PRIORITY.modal,
    );
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: ".global-search-input",
    });
    return () => {
      detachTrap();
      unregisterEscape();
    };
  }, []);

  const normalizedQuery = normalizeGlobalSearchQuery(query);
  const queryTooLong = normalizedQuery.length > GLOBAL_SEARCH_MAX_QUERY_LENGTH;
  const hasTeamWorkspaces = teamWorkspaces.length > 0;
  const personalCurrentScope = scope === "current" && selectedWorkspace?.kind !== "team";

  useEffect(() => {
    requestSeqRef.current += 1;
    const requestSeq = requestSeqRef.current;

    if (normalizedQuery.length === 0 || !hasTeamWorkspaces || personalCurrentScope) {
      setLoading(false);
      setError(null);
      setResponse(EMPTY_GLOBAL_SEARCH_RESPONSE);
      setSearchedQuery("");
      return;
    }
    if (queryTooLong) {
      setLoading(false);
      setError(`Запрос слишком длинный (максимум ${GLOBAL_SEARCH_MAX_QUERY_LENGTH} символов).`);
      setResponse(EMPTY_GLOBAL_SEARCH_RESPONSE);
      setSearchedQuery("");
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const timer = window.setTimeout(() => {
      executeGlobalSearch({
        client: api,
        workspaces,
        selectedWorkspaceId,
        scope,
        query: normalizedQuery,
        signal: controller.signal,
        currentProjects,
      })
        .then((next) => {
          if (requestSeqRef.current !== requestSeq || controller.signal.aborted) {
            return;
          }
          setResponse(next);
          setSearchedQuery(normalizedQuery);
          setError(null);
        })
        .catch((caught) => {
          if (
            requestSeqRef.current !== requestSeq ||
            controller.signal.aborted ||
            isAbortError(caught)
          ) {
            return;
          }
          setResponse(EMPTY_GLOBAL_SEARCH_RESPONSE);
          setSearchedQuery(normalizedQuery);
          setError(errorMessage(caught));
        })
        .finally(() => {
          if (requestSeqRef.current === requestSeq && !controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, GLOBAL_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    normalizedQuery,
    queryTooLong,
    scope,
    retryToken,
    hasTeamWorkspaces,
    personalCurrentScope,
    workspaces,
    selectedWorkspaceId,
    currentProjects,
  ]);

  const totalCount = response.projects.length + response.tasks.length + response.notes.length;

  const getResultButtons = (): HTMLButtonElement[] => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return [];
    }
    return [...dialog.querySelectorAll<HTMLButtonElement>(".global-search-item")];
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    const items = getResultButtons();
    if (items.length === 0) {
      return;
    }
    event.preventDefault();
    const target = event.key === "ArrowDown" ? items[0] : items[items.length - 1];
    target?.focus();
  };

  const handleResultsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    const items = getResultButtons();
    if (items.length === 0) {
      return;
    }
    const active = document.activeElement;
    const index = active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
    if (index === -1) {
      return;
    }
    event.preventDefault();
    if (event.key === "ArrowDown") {
      const next = items[index + 1] ?? items[0];
      next?.focus();
      return;
    }
    if (index === 0) {
      inputRef.current?.focus();
      return;
    }
    items[index - 1]?.focus();
  };

  const statusText = loading
    ? "Поиск…"
    : error
      ? error
      : searchedQuery.length > 0
        ? totalCount > 0
          ? `Найдено результатов: ${totalCount}`
          : "Ничего не найдено."
        : "";

  const content = (
    <div
      className="modal-backdrop global-search-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        id="global-search-dialog"
        className="modal global-search-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="global-search-title"
        tabIndex={-1}
      >
        <header className="modal-header global-search-header">
          <div className="global-search-title-wrap">
            <h2 id="global-search-title">Поиск</h2>
            <p className="muted small">Задачи, заметки и проекты командных пространств</p>
          </div>
          <button
            type="button"
            className="icon-button global-search-close"
            aria-label="Закрыть поиск"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="global-search-controls">
          <div className="global-search-input-row">
            <input
              ref={inputRef}
              type="search"
              className="global-search-input"
              value={query}
              autoComplete="off"
              spellCheck={false}
              placeholder="Название или описание задачи, текст заметки, проект…"
              aria-label="Поиск задач, заметок и проектов"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
            />
            {query.length > 0 ? (
              <button
                type="button"
                className="ghost small global-search-clear"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
              >
                Очистить
              </button>
            ) : null}
          </div>

          {teamWorkspaces.length > 1 ? (
            <div className="global-search-scope" role="group" aria-label="Область поиска">
              <button
                type="button"
                className={`global-search-scope-btn ${scope === "current" ? "active" : ""}`}
                aria-pressed={scope === "current"}
                disabled={selectedWorkspace?.kind !== "team"}
                onClick={() => setScope("current")}
              >
                Текущее пространство
              </button>
              <button
                type="button"
                className={`global-search-scope-btn ${scope === "all" ? "active" : ""}`}
                aria-pressed={scope === "all"}
                onClick={() => setScope("all")}
              >
                Все команды ({teamWorkspaces.length})
              </button>
            </div>
          ) : null}
        </div>

        <span className="sr-only" role="status" aria-live="polite">
          {statusText}
        </span>

        <div className="global-search-results" onKeyDown={handleResultsKeyDown}>
          {!hasTeamWorkspaces ? (
            <div className="global-search-state">
              <p className="muted small">
                Для поиска создайте командное пространство. Личное пространство не содержит задач,
                заметок и проектов.
              </p>
            </div>
          ) : personalCurrentScope ? (
            <div className="global-search-state">
              <p className="muted small">
                В личном пространстве нет задач, заметок и проектов для поиска.
              </p>
              <button type="button" className="primary small" onClick={() => setScope("all")}>
                Искать во всех командных пространствах
              </button>
            </div>
          ) : error ? (
            <div className="banner error global-search-banner" role="alert">
              <span>{error}</span>
              {!queryTooLong ? (
                <button
                  type="button"
                  className="ghost small"
                  onClick={() => setRetryToken((value) => value + 1)}
                >
                  Повторить
                </button>
              ) : null}
            </div>
          ) : loading && totalCount === 0 ? (
            <div className="global-search-state">
              <p className="muted small">Поиск…</p>
            </div>
          ) : normalizedQuery.length === 0 ? (
            <div className="global-search-state">
              <p className="muted small">
                Введите запрос — поиск идёт по заголовкам и описаниям задач, тексту заметок, а также
                названиям и префиксам проектов.
              </p>
            </div>
          ) : (
            <>
              {response.partialError ? (
                <div className="banner warning global-search-banner" role="status">
                  <span>{response.partialError}</span>
                  <button
                    type="button"
                    className="ghost small"
                    onClick={() => setRetryToken((value) => value + 1)}
                  >
                    Повторить
                  </button>
                </div>
              ) : null}
              {loading ? <p className="muted small global-search-updating">Обновление…</p> : null}
              {totalCount === 0 && searchedQuery === normalizedQuery && !loading ? (
                <div className="global-search-state">
                  <p className="muted small">Ничего не найдено по запросу «{searchedQuery}».</p>
                </div>
              ) : null}

              {response.projects.length > 0 ? (
                <section className="global-search-group" aria-label="Проекты">
                  <h3>Проекты ({response.projects.length})</h3>
                  <ul>
                    {response.projects.map((item) => (
                      <li key={`project:${item.workspaceId}:${item.id}`}>
                        <button
                          type="button"
                          className="global-search-item"
                          onClick={() => onSelect(item)}
                        >
                          <span
                            className="project-dot global-search-project-dot"
                            style={{ background: item.color ?? undefined }}
                            aria-hidden="true"
                          />
                          <span className="global-search-item-main">
                            <span className="global-search-item-title">{item.title}</span>
                            <span className="global-search-item-meta">{item.subtitle}</span>
                            {item.snippet ? (
                              <span className="global-search-item-snippet">{item.snippet}</span>
                            ) : null}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {response.tasks.length > 0 ? (
                <section className="global-search-group" aria-label="Задачи">
                  <h3>Задачи ({response.tasks.length})</h3>
                  <ul>
                    {response.tasks.map((item) => (
                      <li key={`task:${item.workspaceId}:${item.id}`}>
                        <button
                          type="button"
                          className="global-search-item"
                          onClick={() => onSelect(item)}
                        >
                          <span className="global-search-item-badge">{item.humanId}</span>
                          <span className="global-search-item-main">
                            <span className="global-search-item-title">{item.title}</span>
                            <span className="global-search-item-meta">{item.subtitle}</span>
                            {item.snippet ? (
                              <span className="global-search-item-snippet">{item.snippet}</span>
                            ) : null}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {response.notes.length > 0 ? (
                <section className="global-search-group" aria-label="Заметки">
                  <h3>Заметки ({response.notes.length})</h3>
                  <ul>
                    {response.notes.map((item) => (
                      <li key={`note:${item.workspaceId}:${item.id}`}>
                        <button
                          type="button"
                          className="global-search-item"
                          onClick={() => onSelect(item)}
                        >
                          <span className="global-search-item-badge">Заметка</span>
                          <span className="global-search-item-main">
                            <span className="global-search-item-title">{item.title}</span>
                            <span className="global-search-item-meta">{item.subtitle}</span>
                            {item.snippet ? (
                              <span className="global-search-item-snippet">{item.snippet}</span>
                            ) : null}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          )}
        </div>
      </section>
    </div>
  );

  if (typeof document === "undefined") {
    return null;
  }
  return createPortal(content, document.body);
}
