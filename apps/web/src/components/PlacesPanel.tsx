import { useEffect, useRef, useState, type FormEvent } from "react";
import type { MapsConfigDto, PlaceDto, TaskDto, WorkspaceDto } from "@kanset/shared";
import { api } from "../api";
import { ApiError, errorMessage } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import {
  applyPlaceSearchDraft,
  buildPlacesQuery,
  canEditPlace,
  fetchAllPaginatedPlaces,
  findPlacePageOffset,
  formatPlaceCoordinates,
  hasMorePlaces,
  paginateFilteredPlaces,
  placeSummary,
  resolveSelectedPlace,
  shouldLoadPlaceTasks,
} from "../lib/places";
import { PlaceEditorDialog } from "./PlaceEditorDialog";
import { PlacesMap } from "./PlacesMap";

const PLACES_PAGE_SIZE = 20;
const PLACE_TASKS_PAGE_SIZE = 50;

interface PlacesPanelAction {
  readonly nonce: number;
  readonly kind: "create" | "search";
}

interface PlacesPanelProps {
  workspace: WorkspaceDto;
  currentUserId: string;
  refreshToken?: number;
  action?: PlacesPanelAction | null;
  onActionHandled?: () => void;
  onOpenTask: (taskId: string) => void;
}

interface ListErrorState {
  readonly status: number;
  readonly message: string;
}

type EditorState =
  { readonly mode: "create" } | { readonly mode: "edit"; readonly place: PlaceDto } | null;

export function PlacesPanel({
  workspace,
  currentUserId,
  refreshToken = 0,
  action = null,
  onActionHandled,
  onOpenTask,
}: PlacesPanelProps) {
  const [places, setPlaces] = useState<PlaceDto[]>([]);
  const [allPlacesCache, setAllPlacesCache] = useState<{
    readonly key: string;
    readonly places: PlaceDto[];
  } | null>(null);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<ListErrorState | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [selectedPlace, setSelectedPlace] = useState<PlaceDto | null>(null);
  const [editor, setEditor] = useState<EditorState>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [mapsConfig, setMapsConfig] = useState<MapsConfigDto | null>(null);
  const [mapsConfigLoading, setMapsConfigLoading] = useState(true);
  const [mapsConfigError, setMapsConfigError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [tasksTotal, setTasksTotal] = useState(0);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksMoreLoading, setTasksMoreLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const selectedPlaceIdRef = useRef<string | null>(null);
  const lastTasksPlaceIdRef = useRef<string | null>(null);
  const tasksRequestVersionRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const handledActionNonceRef = useRef(0);
  const onActionHandledRef = useRef(onActionHandled);
  onActionHandledRef.current = onActionHandled;

  useEffect(() => {
    if (!action || handledActionNonceRef.current === action.nonce) {
      return;
    }
    if (listError) {
      handledActionNonceRef.current = action.nonce;
      onActionHandledRef.current?.();
      return;
    }
    handledActionNonceRef.current = action.nonce;
    onActionHandledRef.current?.();
    if (action.kind === "create") {
      if (workspace.role !== "guest") {
        setActionError(null);
        setEditor({ mode: "create" });
      }
      return;
    }
    searchInputRef.current?.focus();
  }, [action, listError, workspace.role]);

  const hasSearch = search.trim().length > 0;
  const cacheKey = `${workspace.id}:${reloadVersion}`;
  const searchCache = allPlacesCache && allPlacesCache.key === cacheKey ? allPlacesCache : null;
  const searchReady = searchCache !== null;
  const searchView =
    hasSearch && searchCache
      ? paginateFilteredPlaces(searchCache.places, search, offset, PLACES_PAGE_SIZE)
      : null;
  const filteredPlaces = searchView ? searchView.filtered : hasSearch ? [] : places;
  const displayTotal = hasSearch ? filteredPlaces.length : total;
  const safeOffset = searchView ? searchView.offset : offset;
  const visiblePlaces = searchView ? searchView.visible : hasSearch ? [] : places;
  const activePlace =
    hasSearch && !searchReady ? null : resolveSelectedPlace(selectedPlace, visiblePlaces);
  const activePlaceId = activePlace?.id ?? null;
  const tasksPlaceId = shouldLoadPlaceTasks(activePlaceId) ? activePlaceId : null;
  const canCreatePlace = workspace.role !== "guest";
  const canEditSelected =
    activePlace !== null && canEditPlace(activePlace, currentUserId, workspace.role);
  selectedPlaceIdRef.current = activePlace?.id ?? null;

  useEffect(() => {
    let cancelled = false;
    setMapsConfigLoading(true);
    api
      .getMapsConfig()
      .then((config) => {
        if (!cancelled) {
          setMapsConfig(config);
          setMapsConfigError(null);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setMapsConfig(null);
          setMapsConfigError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setMapsConfigLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (hasSearch) {
      return;
    }
    let cancelled = false;
    setListLoading(true);
    setListError(null);
    api
      .listPlaces(workspace.id, buildPlacesQuery({ limit: PLACES_PAGE_SIZE, offset }))
      .then((response) => {
        if (cancelled) {
          return;
        }
        setPlaces(response.places);
        setTotal(response.total);
        if (response.places.length === 0 && offset > 0) {
          setOffset(response.total > 0 ? Math.max(0, offset - PLACES_PAGE_SIZE) : 0);
          return;
        }
        setSelectedPlace((current) => resolveSelectedPlace(current, response.places));
      })
      .catch((caught) => {
        if (cancelled) {
          return;
        }
        setPlaces([]);
        setTotal(0);
        setSelectedPlace(null);
        setListError({
          status: caught instanceof ApiError ? caught.status : 0,
          message: errorMessage(caught),
        });
      })
      .finally(() => {
        if (!cancelled) {
          setListLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.id, offset, reloadVersion, hasSearch]);

  useEffect(() => {
    if (!hasSearch) {
      return;
    }
    let cancelled = false;
    setListLoading(true);
    setListError(null);
    fetchAllPaginatedPlaces((limit, pageOffset) =>
      api.listPlaces(workspace.id, buildPlacesQuery({ limit, offset: pageOffset })),
    )
      .then((all) => {
        if (cancelled) {
          return;
        }
        setAllPlacesCache({ key: cacheKey, places: all });
        setTotal(all.length);
      })
      .catch((caught) => {
        if (cancelled) {
          return;
        }
        setAllPlacesCache(null);
        setListError({
          status: caught instanceof ApiError ? caught.status : 0,
          message: errorMessage(caught),
        });
      })
      .finally(() => {
        if (!cancelled) {
          setListLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.id, reloadVersion, hasSearch, cacheKey]);

  useEffect(() => {
    if (!hasSearch || !allPlacesCache || allPlacesCache.key !== cacheKey) {
      return;
    }
    const nextView = paginateFilteredPlaces(
      allPlacesCache.places,
      search,
      offset,
      PLACES_PAGE_SIZE,
    );
    setSelectedPlace((current) => resolveSelectedPlace(current, nextView.visible));
  }, [hasSearch, allPlacesCache, cacheKey, search, offset]);

  useEffect(() => {
    const placeId = tasksPlaceId;
    const requestVersion = tasksRequestVersionRef.current + 1;
    tasksRequestVersionRef.current = requestVersion;
    if (!placeId) {
      lastTasksPlaceIdRef.current = null;
      setTasks([]);
      setTasksTotal(0);
      setTasksError(null);
      setTasksLoading(false);
      setTasksMoreLoading(false);
      return;
    }
    const switchedPlace = lastTasksPlaceIdRef.current !== placeId;
    lastTasksPlaceIdRef.current = placeId;
    let cancelled = false;
    if (switchedPlace) {
      setTasksLoading(true);
      setTasks([]);
      setTasksTotal(0);
    }
    setTasksMoreLoading(false);
    setTasksError(null);
    api
      .getPlaceTasks(placeId, buildPlacesQuery({ limit: PLACE_TASKS_PAGE_SIZE, offset: 0 }))
      .then((response) => {
        if (cancelled) {
          return;
        }
        setTasks(response.tasks);
        setTasksTotal(response.total);
      })
      .catch((caught) => {
        if (!cancelled) {
          if (switchedPlace) {
            setTasks([]);
            setTasksTotal(0);
          }
          setTasksError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setTasksLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [tasksPlaceId, refreshToken]);

  const handleOpenCreate = () => {
    if (!canCreatePlace) {
      return;
    }
    setActionError(null);
    setEditor({ mode: "create" });
  };

  const handleOpenEdit = (place: PlaceDto) => {
    setActionError(null);
    setEditor({ mode: "edit", place });
  };

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = applyPlaceSearchDraft(searchDraft);
    setSearch(next.search);
    setOffset(next.offset);
  };

  const openCreatedPlace = async (saved: PlaceDto) => {
    let nextOffset = 0;
    try {
      const allPlaces = await fetchAllPaginatedPlaces((limit, pageOffset) =>
        api.listPlaces(workspace.id, buildPlacesQuery({ limit, offset: pageOffset })),
      );
      nextOffset = findPlacePageOffset(allPlaces, saved.id, PLACES_PAGE_SIZE);
    } catch (caught) {
      setActionError(errorMessage(caught));
    }
    setSearchDraft("");
    setSearch("");
    setOffset(nextOffset);
    setSelectedPlace(saved);
    setAllPlacesCache(null);
    setReloadVersion((value) => value + 1);
  };

  const handleSaved = (saved: PlaceDto) => {
    setActionError(null);
    if (editor?.mode === "create") {
      setSelectedPlace(saved);
      setEditor(null);
      void openCreatedPlace(saved);
      return;
    }
    setPlaces((current) => current.map((place) => (place.id === saved.id ? saved : place)));
    setSelectedPlace((current) => (current?.id === saved.id ? saved : current));
    setReloadVersion((value) => value + 1);
    setEditor(null);
  };

  const handleDelete = async (place: PlaceDto) => {
    if (!canEditPlace(place, currentUserId, workspace.role)) {
      return;
    }
    if (
      !window.confirm(`Удалить место «${place.name}»? Связанные задачи останутся без привязки.`)
    ) {
      return;
    }
    setDeletingId(place.id);
    setActionError(null);
    try {
      await api.deletePlace(place.id);
      setPlaces((current) => current.filter((item) => item.id !== place.id));
      setTotal((current) => Math.max(0, current - 1));
      setSelectedPlace((current) => (current?.id === place.id ? null : current));
      setReloadVersion((value) => value + 1);
    } catch (caught) {
      setActionError(errorMessage(caught));
    } finally {
      setDeletingId(null);
    }
  };

  const handleLoadMoreTasks = async () => {
    const placeId = tasksPlaceId;
    if (!placeId || tasksMoreLoading || tasksLoading) {
      return;
    }
    const requestVersion = tasksRequestVersionRef.current;
    setTasksMoreLoading(true);
    setTasksError(null);
    try {
      const response = await api.getPlaceTasks(
        placeId,
        buildPlacesQuery({ limit: PLACE_TASKS_PAGE_SIZE, offset: tasks.length }),
      );
      if (
        selectedPlaceIdRef.current !== placeId ||
        tasksRequestVersionRef.current !== requestVersion
      ) {
        return;
      }
      setTasks((current) => {
        const seen = new Set(current.map((task) => task.id));
        return [...current, ...response.tasks.filter((task) => !seen.has(task.id))];
      });
      setTasksTotal(response.total);
    } catch (caught) {
      if (
        selectedPlaceIdRef.current === placeId &&
        tasksRequestVersionRef.current === requestVersion
      ) {
        setTasksError(errorMessage(caught));
      }
    } finally {
      if (
        selectedPlaceIdRef.current === placeId &&
        tasksRequestVersionRef.current === requestVersion
      ) {
        setTasksMoreLoading(false);
      }
    }
  };

  if (listError) {
    return (
      <section className="places-panel places-panel-state" aria-label="Места">
        <div className="state-card error" role="alert">
          <h2>
            {listError.status === 403
              ? "Нет доступа к местам"
              : listError.status === 404
                ? "Места не найдены или недоступны"
                : "Места недоступны"}
          </h2>
          <p>{listError.message}</p>
          <button
            type="button"
            className="ghost small"
            onClick={() => setReloadVersion((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      </section>
    );
  }

  const rangeFrom = visiblePlaces.length > 0 ? safeOffset + 1 : 0;
  const rangeTo = safeOffset + visiblePlaces.length;

  return (
    <section className="places-panel" aria-label="Места">
      <header className="places-header">
        <div className="places-header-title">
          <h2>Места</h2>
          <span className="muted small">
            {hasSearch
              ? searchCache
                ? `Мест: ${searchCache.places.length} · найдено: ${filteredPlaces.length}`
                : "Поиск мест…"
              : `Мест: ${total}`}
          </span>
        </div>
        <button
          type="button"
          className="primary small"
          disabled={!canCreatePlace}
          title={!canCreatePlace ? "Гость не может добавлять места." : undefined}
          onClick={handleOpenCreate}
        >
          Новое место
        </button>
      </header>
      {!canCreatePlace ? (
        <p className="banner muted-banner" role="status">
          Только просмотр: гостевой роли недоступно добавление и изменение мест.
        </p>
      ) : null}
      {actionError ? (
        <div className="banner error" role="alert">
          <span>{actionError}</span>
          <button type="button" className="ghost small" onClick={() => setActionError(null)}>
            Закрыть
          </button>
        </div>
      ) : null}
      <div className="places-layout">
        <aside className="places-list" aria-label="Список мест">
          <form className="place-search-form" role="search" onSubmit={handleSearchSubmit}>
            <input
              ref={searchInputRef}
              type="search"
              value={searchDraft}
              placeholder="Поиск по названию или адресу"
              aria-label="Поиск мест"
              onChange={(event) => setSearchDraft(event.target.value)}
            />
            <button type="submit" className="ghost small">
              Найти
            </button>
          </form>
          {listLoading ? (
            <p className="muted small">Загрузка мест…</p>
          ) : visiblePlaces.length === 0 ? (
            <p className="muted small">
              {search.trim().length > 0 ? "Ничего не найдено." : "Мест пока нет. Добавьте первое."}
            </p>
          ) : (
            <ul className="place-cards">
              {visiblePlaces.map((place) => (
                <li key={place.id}>
                  <button
                    type="button"
                    className={`place-card ${activePlace?.id === place.id ? "active" : ""}`}
                    aria-current={activePlace?.id === place.id ? "true" : undefined}
                    onClick={() => {
                      setSelectedPlace(place);
                      setActionError(null);
                    }}
                  >
                    <span className="place-card-title">{place.name}</span>
                    <span className="place-card-summary">{placeSummary(place)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {displayTotal > 0 ? (
            <div className="pagination-controls">
              <button
                type="button"
                className="ghost small"
                disabled={safeOffset === 0 || listLoading}
                onClick={() => setOffset(Math.max(0, safeOffset - PLACES_PAGE_SIZE))}
              >
                Назад
              </button>
              <span className="muted small">
                {displayTotal === 0 ? "0" : `${rangeFrom}–${rangeTo}`} из {displayTotal}
              </span>
              <button
                type="button"
                className="ghost small"
                disabled={
                  !hasMorePlaces(safeOffset + visiblePlaces.length, displayTotal) || listLoading
                }
                onClick={() => setOffset(safeOffset + PLACES_PAGE_SIZE)}
              >
                Вперёд
              </button>
            </div>
          ) : null}
        </aside>
        <section className="place-detail" aria-label="Выбранное место">
          {activePlace ? (
            <>
              <header className="place-detail-head">
                <div>
                  <h3>{activePlace.name}</h3>
                  <p className="muted small">{placeSummary(activePlace)}</p>
                </div>
                {canEditSelected ? (
                  <div className="place-detail-actions">
                    <button
                      type="button"
                      className="ghost small"
                      disabled={deletingId !== null}
                      onClick={() => handleOpenEdit(activePlace)}
                    >
                      Изменить
                    </button>
                    <button
                      type="button"
                      className="danger small"
                      disabled={deletingId !== null}
                      onClick={() => void handleDelete(activePlace)}
                    >
                      {deletingId === activePlace.id ? "Удаление…" : "Удалить"}
                    </button>
                  </div>
                ) : null}
              </header>
              {activePlace.address ? (
                <p className="place-detail-address">{activePlace.address}</p>
              ) : null}
              <div className="place-detail-meta">
                <span className="chip place-coordinate-chip">
                  Координаты: {formatPlaceCoordinates(activePlace)}
                </span>
                <span className="muted small">
                  Обновлено: {formatDateTime(activePlace.updatedAt)}
                </span>
              </div>
              {!canEditSelected ? (
                <p className="banner muted-banner">
                  Только просмотр: изменять место может автор или администратор пространства.
                </p>
              ) : null}
              {mapsConfigError ? (
                <p className="banner warning" role="status">
                  {mapsConfigError}
                </p>
              ) : null}
              {mapsConfigLoading ? (
                <p className="muted small">Загрузка карты…</p>
              ) : (
                <PlacesMap
                  config={mapsConfig}
                  lat={activePlace.lat}
                  lon={activePlace.lon}
                  compact
                />
              )}
              <section className="panel-section place-tasks-section" aria-label="Связанные задачи">
                <h3>Связанные задачи</h3>
                {tasksPlaceId !== null && tasksError ? (
                  <p className="banner warning">{tasksError}</p>
                ) : null}
                {tasksLoading ? (
                  <p className="muted small">Загрузка задач…</p>
                ) : tasks.length === 0 ? (
                  <p className="muted small">Связанных задач нет.</p>
                ) : (
                  <ul className="place-task-list">
                    {tasks.map((task) => (
                      <li key={task.id}>
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => onOpenTask(task.id)}
                        >
                          {task.humanId} — {task.title}
                        </button>
                        {task.address ? <span className="muted small">{task.address}</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
                {tasksPlaceId !== null && tasks.length < tasksTotal ? (
                  <button
                    type="button"
                    className="ghost small"
                    disabled={tasksMoreLoading}
                    onClick={() => void handleLoadMoreTasks()}
                  >
                    {tasksMoreLoading
                      ? "Загрузка…"
                      : `Показать ещё (${tasks.length} из ${tasksTotal})`}
                  </button>
                ) : null}
              </section>
            </>
          ) : (
            <div className="place-detail-empty">
              <p className="muted">
                {listLoading ? "Загрузка мест…" : "Выберите место слева или создайте новое."}
              </p>
            </div>
          )}
        </section>
      </div>
      {editor ? (
        <PlaceEditorDialog
          mode={editor.mode}
          workspaceId={workspace.id}
          place={editor.mode === "edit" ? editor.place : null}
          config={mapsConfig}
          configLoading={mapsConfigLoading}
          configError={mapsConfigError}
          onClose={() => setEditor(null)}
          onSaved={handleSaved}
        />
      ) : null}
    </section>
  );
}
