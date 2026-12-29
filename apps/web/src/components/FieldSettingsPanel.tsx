import { useCallback, useEffect, useRef, useState } from "react";
import type { FieldDefinitionDto, FieldType, ProjectDto, WorkspaceDto } from "@kanset/shared";
import { api } from "../api";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import {
  buildProjectFieldDrafts,
  buildProjectFieldSettingsInput,
  fieldTypeLabel,
  moveProjectFieldDraft,
  type ProjectFieldDraft,
} from "../lib/fields";
import { attachFocusTrap } from "../lib/focus-trap";
import { stickerChipStyle } from "../lib/stickers";
import { FieldEditorModal } from "./FieldEditorModal";
import { NavIcon } from "./NavIcons";

interface FieldSettingsPanelProps {
  project: ProjectDto;
  workspace: WorkspaceDto;
  canManageProjectFields: boolean;
  canManageWorkspaceFields: boolean;
  onClose: () => void;
  onFieldsChanged: () => void;
}

type EditorState =
  | {
      readonly mode: "create";
      readonly initialType?: FieldType;
      readonly attachToProject?: boolean;
    }
  | { readonly mode: "edit"; readonly field: FieldDefinitionDto }
  | null;

export function FieldSettingsPanel({
  project,
  workspace,
  canManageProjectFields,
  canManageWorkspaceFields,
  onClose,
  onFieldsChanged,
}: FieldSettingsPanelProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [workspaceFields, setWorkspaceFields] = useState<FieldDefinitionDto[]>([]);
  const [drafts, setDrafts] = useState<ProjectFieldDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [definitionError, setDefinitionError] = useState<string | null>(null);
  const [busyFieldId, setBusyFieldId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    return registerEscapeLayer(() => onCloseRef.current(), ESCAPE_LAYER_PRIORITY.modal);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    return attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: 'input[type="text"]',
    });
  }, []);

  const reload = useCallback(() => {
    setReloadVersion((value) => value + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    Promise.all([api.listFields(workspace.id, true), api.listProjectFields(project.id)])
      .then(([fields, settings]) => {
        if (cancelled) {
          return;
        }
        setWorkspaceFields(fields);
        setDrafts(buildProjectFieldDrafts(fields, settings));
      })
      .catch((caught) => {
        if (!cancelled) {
          setLoadError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.id, project.id, reloadVersion]);

  const patchDraft = (fieldId: string, patch: Partial<ProjectFieldDraft>) => {
    setDrafts((current) =>
      current.map((draft) => (draft.fieldId === fieldId ? { ...draft, ...patch } : draft)),
    );
  };

  const moveDraft = (fieldId: string, direction: -1 | 1) => {
    setDrafts((current) => moveProjectFieldDraft(current, fieldId, direction));
  };

  const handleSaveProjectFields = async () => {
    if (!canManageProjectFields) {
      return;
    }
    setSaving(true);
    setPanelError(null);
    try {
      const saved = await api.updateProjectFields(project.id, {
        fields: buildProjectFieldSettingsInput(drafts),
      });
      const activeFields = workspaceFields.filter((field) => field.archivedAt === null);
      setDrafts(buildProjectFieldDrafts(activeFields, saved));
      onFieldsChanged();
    } catch (caught) {
      setPanelError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const handleFieldSaved = (saved: FieldDefinitionDto) => {
    setEditor(null);
    setDefinitionError(null);
    setWorkspaceFields((current) =>
      current.some((field) => field.id === saved.id)
        ? current.map((field) => (field.id === saved.id ? saved : field))
        : [...current, saved],
    );
    reload();
    onFieldsChanged();
  };

  const handleToggleArchive = async (field: FieldDefinitionDto) => {
    if (!canManageWorkspaceFields) {
      return;
    }
    setBusyFieldId(field.id);
    setDefinitionError(null);
    try {
      await api.updateField(field.id, { archived: field.archivedAt === null });
      reload();
      onFieldsChanged();
    } catch (caught) {
      setDefinitionError(errorMessage(caught));
    } finally {
      setBusyFieldId(null);
    }
  };

  const handleDuplicateField = async (field: FieldDefinitionDto) => {
    if (!canManageWorkspaceFields) {
      return;
    }
    setBusyFieldId(field.id);
    setDefinitionError(null);
    try {
      await api.duplicateField(field.id, { projectId: project.id });
      reload();
      onFieldsChanged();
    } catch (caught) {
      setDefinitionError(errorMessage(caught));
    } finally {
      setBusyFieldId(null);
    }
  };

  const handleDeleteField = async (field: FieldDefinitionDto) => {
    if (!canManageWorkspaceFields) {
      return;
    }
    const usage = field.usageCount ?? 0;
    const usageNote =
      usage > 0 ? ` Стикер используется в ${usage} задачах, их значения будут удалены.` : "";
    if (!window.confirm(`Удалить поле «${field.name}»?${usageNote}`)) {
      return;
    }
    setBusyFieldId(field.id);
    setDefinitionError(null);
    try {
      await api.deleteField(field.id);
      reload();
      onFieldsChanged();
    } catch (caught) {
      setDefinitionError(errorMessage(caught));
    } finally {
      setBusyFieldId(null);
    }
  };

  const canEditProject = canManageProjectFields && !loading;
  const canEditDefinitions = canManageWorkspaceFields && !loading;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        id="project-fields-panel"
        className="modal field-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Настройка полей"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2>Поля проекта</h2>
            <p className="muted small">
              {workspace.name} · {project.name}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>

        {loading ? (
          <div className="state-card">Загрузка полей…</div>
        ) : loadError ? (
          <div className="banner error" role="alert">
            <span>{loadError}</span>
            <button type="button" className="ghost small" onClick={reload}>
              Повторить
            </button>
          </div>
        ) : (
          <div className="field-settings-sections">
            <section className="field-settings-section">
              <div className="field-settings-heading">
                <div>
                  <h3>Поля на доске</h3>
                  <p className="muted small">
                    Включение, порядок, подписи и отображение стикеров на карточках.
                  </p>
                </div>
                <button
                  type="button"
                  className="primary small"
                  disabled={!canEditProject || saving}
                  onClick={() => void handleSaveProjectFields()}
                >
                  {saving ? "Сохранение…" : "Сохранить настройки"}
                </button>
              </div>
              {!canManageProjectFields ? (
                <p className="banner muted-banner">
                  Только просмотр: нет права на управление полями проекта.
                </p>
              ) : null}
              {panelError ? (
                <p className="banner error" role="alert">
                  {panelError}
                </p>
              ) : null}
              {drafts.length === 0 ? (
                <p className="muted small">В пространстве пока нет доступных полей.</p>
              ) : (
                <div className="field-settings-list">
                  {drafts.map((draft, index) => (
                    <div key={draft.fieldId} className="field-setting-row">
                      <div className="field-setting-head">
                        <div className="field-setting-title">
                          <span className="order-buttons">
                            <button
                              type="button"
                              className="icon-button small"
                              aria-label={`Переместить поле ${draft.field.name} выше`}
                              disabled={!canEditProject || saving || index === 0}
                              onClick={() => moveDraft(draft.fieldId, -1)}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="icon-button small"
                              aria-label={`Переместить поле ${draft.field.name} ниже`}
                              disabled={!canEditProject || saving || index === drafts.length - 1}
                              onClick={() => moveDraft(draft.fieldId, 1)}
                            >
                              ↓
                            </button>
                          </span>
                          <strong>{draft.label.trim() || draft.field.name}</strong>
                          <span className="field-type-badge">
                            {fieldTypeLabel(draft.field.type)}
                          </span>
                        </div>
                      </div>
                      <div className="field-setting-controls">
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={draft.visible}
                            disabled={!canEditProject || saving}
                            onChange={(event) =>
                              patchDraft(draft.fieldId, { visible: event.target.checked })
                            }
                          />
                          <span>На доске</span>
                        </label>
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={draft.required}
                            disabled={!canEditProject || saving}
                            onChange={(event) =>
                              patchDraft(draft.fieldId, { required: event.target.checked })
                            }
                          />
                          <span>Обязательное</span>
                        </label>
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={draft.showOnCard}
                            disabled={!canEditProject || saving}
                            onChange={(event) =>
                              patchDraft(draft.fieldId, { showOnCard: event.target.checked })
                            }
                          />
                          <span>На карточке</span>
                        </label>
                      </div>
                      <div className="field-setting-overrides">
                        <label className="field">
                          <span>Подпись</span>
                          <input
                            type="text"
                            value={draft.label}
                            disabled={!canEditProject || saving}
                            placeholder={draft.field.name}
                            onChange={(event) =>
                              patchDraft(draft.fieldId, { label: event.target.value })
                            }
                          />
                        </label>
                        <label className="field">
                          <span>Цвет</span>
                          <input
                            type="text"
                            value={draft.color}
                            disabled={!canEditProject || saving}
                            placeholder="#60a5fa"
                            onChange={(event) =>
                              patchDraft(draft.fieldId, { color: event.target.value })
                            }
                          />
                        </label>
                        <label className="field">
                          <span>Иконка</span>
                          <input
                            type="text"
                            value={draft.icon}
                            disabled={!canEditProject || saving}
                            placeholder="★"
                            onChange={(event) =>
                              patchDraft(draft.fieldId, { icon: event.target.value })
                            }
                          />
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="field-settings-section">
              <div className="field-settings-heading">
                <div>
                  <h3>Поля пространства</h3>
                  <p className="muted small">
                    Определения полей, доступные всем проектам пространства.
                  </p>
                </div>
                {canManageWorkspaceFields ? (
                  <div className="button-row">
                    <button
                      type="button"
                      className="primary small"
                      disabled={!canEditDefinitions}
                      onClick={() =>
                        setEditor({
                          mode: "create",
                          initialType: "checkbox",
                          attachToProject: true,
                        })
                      }
                    >
                      Создать стикер
                    </button>
                    <button
                      type="button"
                      className="ghost small"
                      disabled={!canEditDefinitions}
                      onClick={() => setEditor({ mode: "create" })}
                    >
                      Создать поле
                    </button>
                  </div>
                ) : null}
              </div>
              {!canManageWorkspaceFields ? (
                <p className="banner muted-banner">
                  Управление определениями доступно владельцу или администратору пространства.
                </p>
              ) : null}
              {definitionError ? (
                <p className="banner error" role="alert">
                  {definitionError}
                </p>
              ) : null}
              {workspaceFields.length === 0 ? (
                <p className="muted small">Полей пока нет.</p>
              ) : (
                <ul className="field-definition-list">
                  {workspaceFields.map((field) => {
                    const archived = field.archivedAt !== null;
                    const busy = busyFieldId === field.id;
                    return (
                      <li
                        key={field.id}
                        className={`field-definition-row ${archived ? "archived" : ""}`}
                      >
                        <div className="field-definition-info">
                          <span
                            className="chip sticker-chip"
                            style={stickerChipStyle(field.color)}
                            title={field.name}
                          >
                            {field.icon ? (
                              <span className="sticker-chip-icon" aria-hidden="true">
                                {field.icon}
                              </span>
                            ) : null}
                            <span className="sticker-chip-text">{field.name}</span>
                          </span>
                          <span className="field-type-badge">{fieldTypeLabel(field.type)}</span>
                          {archived ? <span className="chip muted-chip">Архив</span> : null}
                          {(field.usageCount ?? 0) > 0 ? (
                            <span className="muted small">
                              Используется в задачах: {field.usageCount}
                            </span>
                          ) : null}
                          {field.options.length > 0 ? (
                            <span className="muted small">
                              Варианты: {field.options.map((option) => option.label).join(", ")}
                            </span>
                          ) : null}
                        </div>
                        {canManageWorkspaceFields ? (
                          <div className="field-definition-actions">
                            <button
                              type="button"
                              className="ghost small"
                              disabled={busy}
                              onClick={() => void handleDuplicateField(field)}
                            >
                              Копировать
                            </button>
                            <button
                              type="button"
                              className="ghost small"
                              disabled={busy}
                              onClick={() => setEditor({ mode: "edit", field })}
                            >
                              Изменить
                            </button>
                            <button
                              type="button"
                              className="ghost small"
                              disabled={busy}
                              onClick={() => void handleToggleArchive(field)}
                            >
                              {archived ? "Восстановить" : "Архивировать"}
                            </button>
                            <button
                              type="button"
                              className="danger small"
                              disabled={busy}
                              onClick={() => void handleDeleteField(field)}
                            >
                              Удалить
                            </button>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        )}
      </section>
      {editor ? (
        <FieldEditorModal
          workspaceId={workspace.id}
          projectId={project.id}
          mode={editor.mode}
          initialType={editor.mode === "create" ? editor.initialType : undefined}
          attachToProject={editor.mode === "create" ? editor.attachToProject : false}
          field={editor.mode === "edit" ? editor.field : undefined}
          onSaved={handleFieldSaved}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </div>
  );
}
