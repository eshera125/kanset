import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  AUTOMATION_RULE_KINDS,
  ON_CREATE_ASSIGNEE_MODES,
  type AutomationRuleKind,
  type AutomationRunListResponse,
  type AutomationRunStatus,
  type BoardAutomationSettingsDto,
  type ColumnDto,
  type FieldType,
  type OnDropRuleDto,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type TransferRuleDto,
  type TransferRuleInput,
  type WorkspaceDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { api } from "../api";
import {
  AUTOMATION_TAB_LABELS,
  automationFieldAction,
  buildAutomationColumnOptions,
  buildAutomationFieldOptions,
  buildAutomationMemberOptions,
  buildAutomationRunsQuery,
  buildBoardSettingsDraft,
  buildBoardSettingsPatch,
  buildOnDropRuleDraft,
  buildTransferRuleDraft,
  canManageAutomations,
  canViewAutomations,
  emptyOnDropRuleDraft,
  emptyTransferRuleDraft,
  enabledAutomationFieldSettings,
  findOnDropRuleForColumn,
  formatAutomationRuleId,
  formatAutomationRuleKind,
  formatAutomationRunResult,
  formatAutomationRunStatus,
  formatOnCreateAssigneeMode,
  isAutomationEditorLocked,
  onDropDueDateInputValue,
  setAutomationFieldAction,
  summarizeOnDropRule,
  summarizeTransferRule,
  validateBoardSettingsDraft,
  validateOnDropRuleDraft,
  validateTransferRuleDraft,
  type AutomationFieldAction,
  type AutomationFieldDraftValue,
  type AutomationTab,
  type BoardSettingsDraft,
  type OnDropRuleDraft,
  type TransferRuleDraft,
} from "../lib/automations";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { fieldEditorValue, resolveFieldLabel, toggleMultiSelectValue } from "../lib/fields";
import { attachFocusTrap } from "../lib/focus-trap";
import { formatDateTime } from "../lib/format";
import { NavIcon } from "./NavIcons";

const AUTOMATION_TABS: readonly AutomationTab[] = ["settings", "transfer", "onDrop", "runs"];
const RUNS_PAGE_SIZE = 25;

interface AutomationDialogProps {
  project: ProjectDto;
  workspace: WorkspaceDto;
  permissions: ProjectPermissionsDto | null;
  columns: ColumnDto[];
  fieldSettings: readonly ProjectFieldSettingDto[];
  members: readonly WorkspaceMemberDto[];
  onClose: () => void;
}

type TransferEditorState =
  { readonly mode: "create" } | { readonly mode: "edit"; readonly rule: TransferRuleDto } | null;

type OnDropEditorState =
  { readonly mode: "create" } | { readonly mode: "edit"; readonly rule: OnDropRuleDto } | null;

interface TransferTargetState {
  readonly projectId: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly columns: ColumnDto[];
  readonly fields: ProjectFieldSettingDto[];
}

const EMPTY_TRANSFER_TARGET: TransferTargetState = {
  projectId: null,
  loading: false,
  error: null,
  columns: [],
  fields: [],
};

interface AutomationFieldEditorsProps {
  settings: readonly ProjectFieldSettingDto[];
  values: Readonly<Record<string, AutomationFieldDraftValue>>;
  members: readonly WorkspaceMemberDto[];
  disabled: boolean;
  emptyLabel: string;
  onChange: (values: Record<string, AutomationFieldDraftValue>) => void;
}

const inputTypeForField = (type: FieldType): string => {
  if (type === "number" || type === "date") {
    return type;
  }
  if (type === "link") {
    return "url";
  }
  return "text";
};

function AutomationFieldEditors({
  settings,
  values,
  members,
  disabled,
  emptyLabel,
  onChange,
}: AutomationFieldEditorsProps) {
  const fields = enabledAutomationFieldSettings(settings);
  if (fields.length === 0) {
    return <p className="muted small">{emptyLabel}</p>;
  }
  const setFieldValue = (fieldId: string, nextValue: AutomationFieldDraftValue) => {
    onChange({ ...values, [fieldId]: nextValue });
  };
  return (
    <fieldset className="automation-fieldset">
      <legend>Значения полей</legend>
      <div className="automation-field-grid">
        {fields.map((setting) => {
          const fieldId = setting.fieldId;
          const baseLabel = resolveFieldLabel(setting);
          const label = setting.visible ? baseLabel : `${baseLabel} (скрыто)`;
          const action = automationFieldAction(values, fieldId);
          const raw = values[fieldId] ?? fieldEditorValue(setting, undefined);
          const stringValue = typeof raw === "string" ? raw : "";
          const multiValue = Array.isArray(raw) ? raw : [];
          const boolValue = raw === true;
          const type = setting.field.type;
          const renderEditor = () => {
            if (action === "clear") {
              return <span className="muted small">Значение поля будет удалено.</span>;
            }
            if (action !== "set") {
              return null;
            }
            if (type === "select") {
              return (
                <select
                  aria-label={`Значение поля «${label}»`}
                  value={stringValue}
                  disabled={disabled}
                  onChange={(event) => setFieldValue(fieldId, event.target.value)}
                >
                  <option value="">Не выбрано</option>
                  {setting.field.options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              );
            }
            if (type === "multi_select") {
              return setting.field.options.length === 0 ? (
                <span className="muted small">Варианты не заданы.</span>
              ) : (
                <div className="field-option-grid">
                  {setting.field.options.map((option) => (
                    <label key={option.id} className="checkbox sticker-option">
                      <input
                        type="checkbox"
                        checked={multiValue.includes(option.id)}
                        disabled={disabled}
                        onChange={() =>
                          setFieldValue(fieldId, toggleMultiSelectValue(multiValue, option.id))
                        }
                      />
                      <span>{option.label}</span>
                    </label>
                  ))}
                </div>
              );
            }
            if (type === "checkbox") {
              return (
                <label className="checkbox task-field-checkbox">
                  <input
                    type="checkbox"
                    checked={boolValue}
                    disabled={disabled}
                    onChange={(event) => setFieldValue(fieldId, event.target.checked)}
                  />
                  <span>{boolValue ? "Да" : "Нет"}</span>
                </label>
              );
            }
            if (type === "person") {
              const memberOptions = buildAutomationMemberOptions(members);
              const known = memberOptions.some((member) => member.userId === stringValue);
              return (
                <select
                  aria-label={`Значение поля «${label}»`}
                  value={stringValue}
                  disabled={disabled}
                  onChange={(event) => setFieldValue(fieldId, event.target.value)}
                >
                  <option value="">Не выбран</option>
                  {stringValue.length > 0 && !known ? (
                    <option value={stringValue}>{stringValue}</option>
                  ) : null}
                  {memberOptions.map((member) => (
                    <option key={member.userId} value={member.userId}>
                      {member.displayName}
                    </option>
                  ))}
                </select>
              );
            }
            return (
              <input
                aria-label={`Значение поля «${label}»`}
                type={inputTypeForField(type)}
                step={type === "number" ? "any" : undefined}
                value={stringValue}
                disabled={disabled}
                placeholder={type === "link" ? "https://" : undefined}
                onChange={(event) => setFieldValue(fieldId, event.target.value)}
              />
            );
          };
          return (
            <div key={fieldId} className="automation-field-editor">
              <label className="field">
                <span>{label}</span>
                <select
                  aria-label={`Действие для поля «${label}»`}
                  value={action}
                  disabled={disabled}
                  onChange={(event) =>
                    onChange(
                      setAutomationFieldAction(
                        values,
                        setting,
                        event.target.value as AutomationFieldAction,
                      ),
                    )
                  }
                >
                  <option value="ignore">Не изменять</option>
                  <option value="set">Установить значение</option>
                  <option value="clear">Очистить поле</option>
                </select>
              </label>
              {renderEditor()}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

export function AutomationDialog({
  project,
  workspace,
  permissions,
  columns,
  fieldSettings,
  members,
  onClose,
}: AutomationDialogProps) {
  const canView = canViewAutomations(permissions);
  const canEdit = canManageAutomations(permissions);
  const [activeTab, setActiveTab] = useState<AutomationTab>("settings");
  const [loading, setLoading] = useState(canView);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [settings, setSettings] = useState<BoardAutomationSettingsDto | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<BoardSettingsDraft>(() =>
    buildBoardSettingsDraft(),
  );
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [transferRules, setTransferRules] = useState<TransferRuleDto[]>([]);
  const [transferListError, setTransferListError] = useState<string | null>(null);
  const [transferEditor, setTransferEditor] = useState<TransferEditorState>(null);
  const [transferDraft, setTransferDraft] = useState<TransferRuleDraft>(() =>
    emptyTransferRuleDraft(),
  );
  const [transferTarget, setTransferTarget] = useState<TransferTargetState>(EMPTY_TRANSFER_TARGET);
  const [transferTargetColumnsByProject, setTransferTargetColumnsByProject] = useState<
    Record<string, ColumnDto[]>
  >({});
  const [transferSaving, setTransferSaving] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [onDropRules, setOnDropRules] = useState<OnDropRuleDto[]>([]);
  const [onDropListError, setOnDropListError] = useState<string | null>(null);
  const [onDropEditor, setOnDropEditor] = useState<OnDropEditorState>(null);
  const [onDropDraft, setOnDropDraft] = useState<OnDropRuleDraft>(() => emptyOnDropRuleDraft());
  const [onDropSaving, setOnDropSaving] = useState(false);
  const [onDropError, setOnDropError] = useState<string | null>(null);
  const [runKind, setRunKind] = useState<AutomationRuleKind | "">("");
  const [runStatus, setRunStatus] = useState<AutomationRunStatus | "">("");
  const [runOffset, setRunOffset] = useState(0);
  const [runsResult, setRunsResult] = useState<AutomationRunListResponse | null>(null);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [runsReload, setRunsReload] = useState(0);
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
      initialFocusSelector: 'button[role="tab"][aria-selected="true"]',
    });
  }, []);

  const reloadAll = useCallback(() => {
    setReloadVersion((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!canView) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    Promise.all([
      api.getAutomationSettings(project.id),
      api.listTransferRules(project.id),
      api.listOnDropRules(project.id),
      api.listProjects(workspace.id),
    ])
      .then(([settingsValue, transferRulesValue, onDropRulesValue, projectsValue]) => {
        if (cancelled) {
          return;
        }
        setSettings(settingsValue);
        setSettingsDraft(buildBoardSettingsDraft(settingsValue));
        setTransferRules(transferRulesValue);
        setOnDropRules(onDropRulesValue);
        setProjects(projectsValue.filter((item) => item.archivedAt === null));
        setLoadError(null);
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
  }, [canView, project.id, workspace.id, reloadVersion]);

  useEffect(() => {
    if (canEdit) {
      return;
    }
    if (transferEditor !== null) {
      setTransferEditor(null);
      setTransferDraft(emptyTransferRuleDraft());
      setTransferTarget(EMPTY_TRANSFER_TARGET);
      setTransferError(null);
    }
    if (onDropEditor !== null) {
      setOnDropEditor(null);
      setOnDropDraft(emptyOnDropRuleDraft());
      setOnDropError(null);
    }
  }, [canEdit, transferEditor, onDropEditor]);

  useEffect(() => {
    if (!canEdit || !transferEditor) {
      return;
    }
    const targetProjectId = transferDraft.targetProjectId.trim();
    if (targetProjectId.length === 0) {
      setTransferTarget(EMPTY_TRANSFER_TARGET);
      return;
    }
    let cancelled = false;
    setTransferTarget({
      projectId: targetProjectId,
      loading: true,
      error: null,
      columns: [],
      fields: [],
    });
    Promise.all([api.listColumns(targetProjectId), api.listProjectFields(targetProjectId)])
      .then(([targetColumns, targetFields]) => {
        if (cancelled) {
          return;
        }
        setTransferTarget({
          projectId: targetProjectId,
          loading: false,
          error: null,
          columns: targetColumns,
          fields: targetFields,
        });
        if (
          transferEditor?.mode === "edit" &&
          transferEditor.rule.targetProjectId === targetProjectId
        ) {
          const normalized = buildTransferRuleDraft(transferEditor.rule, targetFields);
          setTransferDraft((current) => ({
            ...current,
            fieldValues: { ...current.fieldValues, ...normalized.fieldValues },
          }));
        }
        setTransferTargetColumnsByProject((current) => ({
          ...current,
          [targetProjectId]: targetColumns,
        }));
      })
      .catch((caught) => {
        if (!cancelled) {
          setTransferTarget({
            projectId: targetProjectId,
            loading: false,
            error: errorMessage(caught),
            columns: [],
            fields: [],
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [transferEditor, transferDraft.targetProjectId]);

  useEffect(() => {
    if (activeTab !== "runs" || !canView) {
      return;
    }
    let cancelled = false;
    setRunsLoading(true);
    setRunsError(null);
    api
      .listAutomationRuns(
        project.id,
        buildAutomationRunsQuery({
          ruleKind: runKind || undefined,
          status: runStatus || undefined,
          limit: RUNS_PAGE_SIZE,
          offset: runOffset,
        }),
      )
      .then((result) => {
        if (!cancelled) {
          setRunsResult(result);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setRunsResult(null);
          setRunsError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setRunsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canView, project.id, runKind, runStatus, runOffset, runsReload]);

  const memberOptions = buildAutomationMemberOptions(members);
  const memberIds = memberOptions.map((member) => member.userId);
  const editorLocked = isAutomationEditorLocked({ transferSaving, onDropSaving });
  const columnOptions = buildAutomationColumnOptions(columns);
  const fieldOptions = buildAutomationFieldOptions(fieldSettings);
  const enabledFieldIds = fieldOptions.map((option) => option.fieldId);
  const projectOptions = projects.some((item) => item.id === project.id)
    ? projects
    : [project, ...projects];

  const patchSettingsDraft = (patch: Partial<BoardSettingsDraft>) => {
    setSettingsDraft((current) => ({ ...current, ...patch }));
    setSettingsNotice(null);
  };

  const handleSaveSettings = async () => {
    if (!canEdit || settingsSaving) {
      return;
    }
    setSettingsSaving(true);
    setSettingsError(null);
    setSettingsNotice(null);
    try {
      const validated = validateBoardSettingsDraft(settingsDraft, {
        enabledFieldIds,
        memberIds,
      });
      if (!validated.ok) {
        setSettingsError(describeApiError(400, validated.error));
        return;
      }
      const patch = buildBoardSettingsPatch(settings, validated.value);
      if (Object.keys(patch).length === 0) {
        setSettingsNotice("Изменений нет.");
        return;
      }
      const saved = await api.patchAutomationSettings(project.id, patch);
      setSettings(saved);
      setSettingsDraft(buildBoardSettingsDraft(saved));
      setSettingsNotice("Настройки сохранены.");
    } catch (caught) {
      setSettingsError(errorMessage(caught));
    } finally {
      setSettingsSaving(false);
    }
  };

  const openTransferCreate = () => {
    if (!canEdit || editorLocked) {
      return;
    }
    setTransferEditor({ mode: "create" });
    setTransferDraft(emptyTransferRuleDraft());
    setTransferTarget(EMPTY_TRANSFER_TARGET);
    setTransferError(null);
  };

  const openTransferEdit = (rule: TransferRuleDto) => {
    if (!canEdit || editorLocked) {
      return;
    }
    setTransferEditor({ mode: "edit", rule });
    setTransferDraft(buildTransferRuleDraft(rule));
    setTransferError(null);
  };

  const patchTransferDraft = (patch: Partial<TransferRuleDraft>) => {
    setTransferDraft((current) => ({ ...current, ...patch }));
    setTransferError(null);
  };

  const targetLoaded =
    transferTarget.projectId === transferDraft.targetProjectId.trim() &&
    !transferTarget.loading &&
    transferTarget.error === null;

  const handleSaveTransfer = async () => {
    if (!canEdit || !transferEditor || transferSaving) {
      return;
    }
    setTransferSaving(true);
    setTransferError(null);
    try {
      const targetProjectId = transferDraft.targetProjectId.trim();
      const validated = validateTransferRuleDraft(transferDraft, {
        currentColumns: columns,
        targetColumns: targetLoaded ? transferTarget.columns : undefined,
        targetFieldSettings: targetLoaded ? transferTarget.fields : undefined,
        memberIds,
      });
      if (!validated.ok) {
        setTransferError(describeApiError(400, validated.error));
        return;
      }
      if (targetProjectId.length > 0 && !targetLoaded) {
        setTransferError(
          transferTarget.loading
            ? "Дождитесь загрузки целевого проекта."
            : "Не удалось загрузить целевой проект.",
        );
        return;
      }
      const payload: TransferRuleInput = validated.value;
      if (transferEditor.mode === "edit") {
        const updated = await api.updateTransferRule(project.id, transferEditor.rule.id, payload);
        setTransferRules((current) =>
          current.map((rule) => (rule.id === updated.id ? updated : rule)),
        );
      } else {
        const created = await api.createTransferRule(project.id, payload);
        setTransferRules((current) => [...current, created]);
      }
      setTransferEditor(null);
      setTransferDraft(emptyTransferRuleDraft());
    } catch (caught) {
      setTransferError(errorMessage(caught));
    } finally {
      setTransferSaving(false);
    }
  };

  const handleDeleteTransfer = async (rule: TransferRuleDto) => {
    if (!canEdit || editorLocked || !window.confirm(`Удалить правило передачи «${rule.id}»?`)) {
      return;
    }
    setTransferListError(null);
    try {
      await api.deleteTransferRule(project.id, rule.id);
      setTransferRules((current) => current.filter((item) => item.id !== rule.id));
      setTransferEditor((current) =>
        current?.mode === "edit" && current.rule.id === rule.id ? null : current,
      );
    } catch (caught) {
      setTransferListError(errorMessage(caught));
    }
  };

  const openOnDropCreate = () => {
    if (!canEdit || editorLocked) {
      return;
    }
    setOnDropEditor({ mode: "create" });
    setOnDropDraft(emptyOnDropRuleDraft());
    setOnDropError(null);
  };

  const openOnDropEdit = (rule: OnDropRuleDto) => {
    if (!canEdit || editorLocked) {
      return;
    }
    setOnDropEditor({ mode: "edit", rule });
    setOnDropDraft(buildOnDropRuleDraft(rule, fieldSettings));
    setOnDropError(null);
  };

  const patchOnDropDraft = (patch: Partial<OnDropRuleDraft>) => {
    setOnDropDraft((current) => ({ ...current, ...patch }));
    setOnDropError(null);
  };

  const onDropEditingId = onDropEditor?.mode === "edit" ? onDropEditor.rule.id : null;
  const onDropColumnConflict = findOnDropRuleForColumn(
    onDropRules,
    onDropDraft.columnId,
    onDropEditingId,
  );

  const handleSaveOnDrop = async () => {
    if (!canEdit || !onDropEditor || onDropSaving) {
      return;
    }
    setOnDropSaving(true);
    setOnDropError(null);
    try {
      const validated = validateOnDropRuleDraft(onDropDraft, {
        columns,
        rules: onDropRules,
        editingRuleId: onDropEditingId,
        fieldSettings,
        memberIds,
      });
      if (!validated.ok) {
        setOnDropError(describeApiError(400, validated.error));
        return;
      }
      if (onDropEditor.mode === "edit") {
        const updated = await api.updateOnDropRule(
          project.id,
          onDropEditor.rule.id,
          validated.value,
        );
        setOnDropRules((current) =>
          current.map((rule) => (rule.id === updated.id ? updated : rule)),
        );
      } else {
        const created = await api.createOnDropRule(project.id, validated.value);
        setOnDropRules((current) => [...current, created]);
      }
      setOnDropEditor(null);
      setOnDropDraft(emptyOnDropRuleDraft());
    } catch (caught) {
      setOnDropError(errorMessage(caught));
    } finally {
      setOnDropSaving(false);
    }
  };

  const handleDeleteOnDrop = async (rule: OnDropRuleDto) => {
    if (!canEdit || editorLocked || !window.confirm("Удалить правило on-drop?")) {
      return;
    }
    setOnDropListError(null);
    try {
      await api.deleteOnDropRule(project.id, rule.id);
      setOnDropRules((current) => current.filter((item) => item.id !== rule.id));
      setOnDropEditor((current) =>
        current?.mode === "edit" && current.rule.id === rule.id ? null : current,
      );
    } catch (caught) {
      setOnDropListError(errorMessage(caught));
    }
  };

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    currentTab: AutomationTab,
  ) => {
    const currentIndex = AUTOMATION_TABS.indexOf(currentTab);
    let nextIndex = -1;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % AUTOMATION_TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + AUTOMATION_TABS.length) % AUTOMATION_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = AUTOMATION_TABS.length - 1;
    }
    if (nextIndex < 0 || editorLocked) {
      return;
    }
    event.preventDefault();
    const nextTab = AUTOMATION_TABS[nextIndex];
    if (!nextTab) {
      return;
    }
    setActiveTab(nextTab);
    const target = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
      `button[role="tab"][data-tab="${nextTab}"]`,
    );
    target?.focus();
  };

  const renderSettingsTab = () => (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSaveSettings();
      }}
    >
      <label className="checkbox">
        <input
          type="checkbox"
          checked={settingsDraft.autoMoveOnComplete}
          disabled={!canEdit || settingsSaving}
          onChange={(event) => patchSettingsDraft({ autoMoveOnComplete: event.target.checked })}
        />
        <span>Переносить задачу в готовую колонку при завершении</span>
      </label>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={settingsDraft.autoCompleteOnDropToDone}
          disabled={!canEdit || settingsSaving}
          onChange={(event) =>
            patchSettingsDraft({ autoCompleteOnDropToDone: event.target.checked })
          }
        />
        <span>Завершать задачу при перемещении в готовую колонку</span>
      </label>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={settingsDraft.autoArchiveCompleted}
          disabled={!canEdit || settingsSaving}
          onChange={(event) => patchSettingsDraft({ autoArchiveCompleted: event.target.checked })}
        />
        <span>Автоматически архивировать завершённые задачи</span>
      </label>
      <label className="field">
        <span>Задержка архивации, дней (0–3650)</span>
        <input
          type="number"
          min={0}
          max={3650}
          step={1}
          value={settingsDraft.autoArchiveDelayDays}
          disabled={!canEdit || settingsSaving || !settingsDraft.autoArchiveCompleted}
          onChange={(event) => patchSettingsDraft({ autoArchiveDelayDays: event.target.value })}
        />
      </label>
      <div className="field-grid">
        <label className="field">
          <span>Назначать при создании задачи</span>
          <select
            value={settingsDraft.onCreateAssigneeMode}
            disabled={!canEdit || settingsSaving}
            onChange={(event) =>
              patchSettingsDraft({
                onCreateAssigneeMode: event.target
                  .value as BoardSettingsDraft["onCreateAssigneeMode"],
              })
            }
          >
            {ON_CREATE_ASSIGNEE_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {formatOnCreateAssigneeMode(mode)}
              </option>
            ))}
          </select>
        </label>
        {settingsDraft.onCreateAssigneeMode === "specific" ? (
          <label className="field">
            <span>Участник по умолчанию</span>
            <select
              value={settingsDraft.onCreateAssigneeUserId}
              disabled={!canEdit || settingsSaving}
              onChange={(event) =>
                patchSettingsDraft({ onCreateAssigneeUserId: event.target.value })
              }
            >
              <option value="">Выберите участника</option>
              {settingsDraft.onCreateAssigneeUserId.length > 0 &&
              !memberIds.includes(settingsDraft.onCreateAssigneeUserId) ? (
                <option value={settingsDraft.onCreateAssigneeUserId}>
                  {settingsDraft.onCreateAssigneeUserId}
                </option>
              ) : null}
              {memberOptions.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.displayName}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <fieldset className="checkbox-group">
        <legend>Поля по умолчанию при создании</legend>
        {fieldOptions.length === 0 ? (
          <p className="muted small">На доске нет включённых полей.</p>
        ) : (
          <div className="checkbox-grid">
            {fieldOptions.map((option) => (
              <label key={option.fieldId} className="checkbox">
                <input
                  type="checkbox"
                  checked={settingsDraft.onCreateDefaultFieldIds.includes(option.fieldId)}
                  disabled={!canEdit || settingsSaving}
                  onChange={() =>
                    patchSettingsDraft({
                      onCreateDefaultFieldIds: toggleMultiSelectValue(
                        settingsDraft.onCreateDefaultFieldIds,
                        option.fieldId,
                      ),
                    })
                  }
                />
                <span>{option.setting.visible ? option.label : `${option.label} (скрыто)`}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <fieldset className="checkbox-group">
        <legend>Обязательные поля при создании</legend>
        {fieldOptions.length === 0 ? (
          <p className="muted small">На доске нет включённых полей.</p>
        ) : (
          <div className="checkbox-grid">
            {fieldOptions.map((option) => (
              <label key={option.fieldId} className="checkbox">
                <input
                  type="checkbox"
                  checked={settingsDraft.onCreateRequiredFieldIds.includes(option.fieldId)}
                  disabled={!canEdit || settingsSaving}
                  onChange={() =>
                    patchSettingsDraft({
                      onCreateRequiredFieldIds: toggleMultiSelectValue(
                        settingsDraft.onCreateRequiredFieldIds,
                        option.fieldId,
                      ),
                    })
                  }
                />
                <span>{option.setting.visible ? option.label : `${option.label} (скрыто)`}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      {settingsError ? (
        <p className="banner error" role="alert">
          {settingsError}
        </p>
      ) : null}
      {settingsNotice ? (
        <p className="muted small" role="status">
          {settingsNotice}
        </p>
      ) : null}
      <div className="button-row end">
        {canEdit ? (
          <button type="submit" className="primary" disabled={settingsSaving}>
            {settingsSaving ? "Сохранение…" : "Сохранить настройки"}
          </button>
        ) : null}
      </div>
    </form>
  );

  const closeTransfer = () => {
    setTransferEditor(null);
    setTransferDraft(emptyTransferRuleDraft());
    setTransferError(null);
  };

  const renderTransferEditor = () => {
    if (!canEdit || !transferEditor) {
      return null;
    }
    const targetProjectId = transferDraft.targetProjectId.trim();
    return (
      <form
        className="automation-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSaveTransfer();
        }}
      >
        <h3>{transferEditor.mode === "create" ? "Новое правило передачи" : "Изменение правила"}</h3>
        <fieldset className="checkbox-group">
          <legend>Исходные колонки</legend>
          {columnOptions.length === 0 ? (
            <p className="muted small">В проекте нет колонок.</p>
          ) : (
            <div className="checkbox-grid">
              {columnOptions.map((column) => (
                <label key={column.id} className="checkbox">
                  <input
                    type="checkbox"
                    checked={transferDraft.sourceColumnIds.includes(column.id)}
                    disabled={transferSaving}
                    onChange={() =>
                      patchTransferDraft({
                        sourceColumnIds: toggleMultiSelectValue(
                          transferDraft.sourceColumnIds,
                          column.id,
                        ),
                      })
                    }
                  />
                  <span>{column.name}</span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
        <div className="field-grid">
          <label className="field">
            <span>Целевой проект</span>
            <select
              value={transferDraft.targetProjectId}
              disabled={transferSaving}
              onChange={(event) => {
                patchTransferDraft({
                  targetProjectId: event.target.value,
                  targetColumnId: "",
                  fieldValues: {},
                });
              }}
            >
              <option value="">Выберите проект</option>
              {projectOptions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Целевая колонка</span>
            <select
              value={transferDraft.targetColumnId}
              disabled={transferSaving || targetProjectId.length === 0 || transferTarget.loading}
              onChange={(event) => patchTransferDraft({ targetColumnId: event.target.value })}
            >
              <option value="">Выберите колонку</option>
              {buildAutomationColumnOptions(transferTarget.columns).map((column) => (
                <option key={column.id} value={column.id}>
                  {column.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {transferTarget.loading ? <p className="muted small">Загрузка целевого проекта…</p> : null}
        {transferTarget.error ? (
          <p className="banner error" role="alert">
            {transferTarget.error}
          </p>
        ) : null}
        <fieldset className="checkbox-group">
          <legend>Добавить участников</legend>
          {memberOptions.length === 0 ? (
            <p className="muted small">В пространстве нет участников.</p>
          ) : (
            <div className="checkbox-grid">
              {memberOptions.map((member) => (
                <label key={member.userId} className="checkbox">
                  <input
                    type="checkbox"
                    checked={transferDraft.addAssigneeIds.includes(member.userId)}
                    disabled={transferSaving}
                    onChange={() =>
                      patchTransferDraft({
                        addAssigneeIds: toggleMultiSelectValue(
                          transferDraft.addAssigneeIds,
                          member.userId,
                        ),
                      })
                    }
                  />
                  <span>{member.displayName}</span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
        <fieldset className="checkbox-group">
          <legend>Убрать участников</legend>
          {memberOptions.length === 0 ? (
            <p className="muted small">В пространстве нет участников.</p>
          ) : (
            <div className="checkbox-grid">
              {memberOptions.map((member) => (
                <label key={member.userId} className="checkbox">
                  <input
                    type="checkbox"
                    checked={transferDraft.removeAssigneeIds.includes(member.userId)}
                    disabled={transferSaving}
                    onChange={() =>
                      patchTransferDraft({
                        removeAssigneeIds: toggleMultiSelectValue(
                          transferDraft.removeAssigneeIds,
                          member.userId,
                        ),
                      })
                    }
                  />
                  <span>{member.displayName}</span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
        {targetLoaded ? (
          <AutomationFieldEditors
            settings={transferTarget.fields}
            values={transferDraft.fieldValues}
            members={memberOptions}
            disabled={transferSaving}
            emptyLabel="На целевой доске нет включённых полей."
            onChange={(fieldValues) => patchTransferDraft({ fieldValues })}
          />
        ) : null}
        {transferError ? (
          <p className="banner error" role="alert">
            {transferError}
          </p>
        ) : null}
        <div className="button-row end">
          <button type="button" className="ghost" disabled={transferSaving} onClick={closeTransfer}>
            Отмена
          </button>
          <button type="submit" className="primary" disabled={transferSaving}>
            {transferSaving ? "Сохранение…" : "Сохранить правило"}
          </button>
        </div>
      </form>
    );
  };

  const renderTransferTab = () => (
    <div className="automation-section">
      <div className="field-settings-heading">
        <div>
          <h3>Правила передачи</h3>
          <p className="muted small">
            Перенос задачи в другой проект при попадании в выбранные колонки.
          </p>
        </div>
        {canEdit ? (
          <button
            type="button"
            className="primary small"
            disabled={editorLocked}
            onClick={openTransferCreate}
          >
            Создать правило
          </button>
        ) : null}
      </div>
      {transferListError ? (
        <p className="banner error" role="alert">
          {transferListError}
        </p>
      ) : null}
      {transferRules.length === 0 ? (
        <p className="muted small">Правил передачи пока нет.</p>
      ) : (
        <ul className="automation-rule-list">
          {transferRules.map((rule) => {
            const summary = summarizeTransferRule(rule, {
              columns,
              projects: projectOptions,
              targetColumnsByProject: transferTargetColumnsByProject,
              members: memberOptions,
            });
            return (
              <li key={rule.id} className="automation-rule-row">
                <div className="automation-rule-info">
                  <span>{summary}</span>
                </div>
                {canEdit ? (
                  <div className="field-definition-actions">
                    <button
                      type="button"
                      className="ghost small"
                      disabled={editorLocked}
                      onClick={() => openTransferEdit(rule)}
                    >
                      Изменить
                    </button>
                    <button
                      type="button"
                      className="danger small"
                      disabled={editorLocked}
                      onClick={() => void handleDeleteTransfer(rule)}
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
      {canEdit && transferEditor ? renderTransferEditor() : null}
    </div>
  );

  const renderOnDropEditor = () => {
    if (!canEdit || !onDropEditor) {
      return null;
    }
    const conflictSummary = onDropColumnConflict
      ? summarizeOnDropRule(onDropColumnConflict, { columns, members: memberOptions })
      : null;
    return (
      <form
        className="automation-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSaveOnDrop();
        }}
      >
        <h3>{onDropEditor.mode === "create" ? "Новое правило on-drop" : "Изменение правила"}</h3>
        <div className="field-grid">
          <label className="field">
            <span>Колонка-триггер</span>
            <select
              value={onDropDraft.columnId}
              disabled={onDropSaving}
              onChange={(event) => patchOnDropDraft({ columnId: event.target.value })}
            >
              <option value="">Выберите колонку</option>
              {columnOptions.map((column) => (
                <option key={column.id} value={column.id}>
                  {column.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Перенести в колонку</span>
            <select
              value={onDropDraft.setColumnId}
              disabled={onDropSaving}
              onChange={(event) => patchOnDropDraft({ setColumnId: event.target.value })}
            >
              <option value="">Не менять</option>
              {columnOptions.map((column) => (
                <option key={column.id} value={column.id}>
                  {column.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {conflictSummary ? (
          <p className="banner warning" role="alert">
            Для этой колонки уже существует правило («{conflictSummary}»). Выберите другую колонку.
          </p>
        ) : null}
        <div className="field-grid">
          <label className="field">
            <span>Срок</span>
            <input
              type="date"
              value={onDropDueDateInputValue(onDropDraft.dueDate)}
              disabled={onDropSaving}
              onChange={(event) => patchOnDropDraft({ dueDate: event.target.value })}
            />
          </label>
          <label className="field">
            <span>Время</span>
            <input
              type="time"
              step={1}
              value={onDropDraft.dueTime}
              disabled={onDropSaving}
              onChange={(event) => patchOnDropDraft({ dueTime: event.target.value })}
            />
          </label>
          <label className="field">
            <span>Назначить участника</span>
            <select
              value={onDropDraft.assigneeUserId}
              disabled={onDropSaving}
              onChange={(event) => patchOnDropDraft({ assigneeUserId: event.target.value })}
            >
              <option value="">Не назначать</option>
              {onDropDraft.assigneeUserId.length > 0 &&
              !memberIds.includes(onDropDraft.assigneeUserId) ? (
                <option value={onDropDraft.assigneeUserId}>{onDropDraft.assigneeUserId}</option>
              ) : null}
              {memberOptions.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.displayName}
                </option>
              ))}
            </select>
          </label>
        </div>
        {onDropDraft.dueTime && !onDropDraft.dueDate ? (
          <p className="banner warning" role="alert">
            Время задано без даты — укажите срок.
          </p>
        ) : null}
        <AutomationFieldEditors
          settings={fieldSettings}
          values={onDropDraft.fieldValues}
          members={memberOptions}
          disabled={onDropSaving}
          emptyLabel="На доске нет включённых полей."
          onChange={(fieldValues) => patchOnDropDraft({ fieldValues })}
        />
        {onDropError ? (
          <p className="banner error" role="alert">
            {onDropError}
          </p>
        ) : null}
        <div className="button-row end">
          <button
            type="button"
            className="ghost"
            disabled={onDropSaving}
            onClick={() => {
              setOnDropEditor(null);
              setOnDropDraft(emptyOnDropRuleDraft());
              setOnDropError(null);
            }}
          >
            Отмена
          </button>
          <button type="submit" className="primary" disabled={onDropSaving}>
            {onDropSaving ? "Сохранение…" : "Сохранить правило"}
          </button>
        </div>
      </form>
    );
  };

  const renderOnDropTab = () => (
    <div className="automation-section">
      <div className="field-settings-heading">
        <div>
          <h3>Правила on-drop</h3>
          <p className="muted small">
            Действия при перемещении задачи в колонку; на колонку допускается одно правило.
          </p>
        </div>
        {canEdit ? (
          <button
            type="button"
            className="primary small"
            disabled={editorLocked}
            onClick={openOnDropCreate}
          >
            Создать правило
          </button>
        ) : null}
      </div>
      {onDropListError ? (
        <p className="banner error" role="alert">
          {onDropListError}
        </p>
      ) : null}
      {onDropRules.length === 0 ? (
        <p className="muted small">Правил on-drop пока нет.</p>
      ) : (
        <ul className="automation-rule-list">
          {onDropRules.map((rule) => {
            const summary = summarizeOnDropRule(rule, { columns, members: memberOptions });
            return (
              <li key={rule.id} className="automation-rule-row">
                <div className="automation-rule-info">
                  <span>{summary}</span>
                </div>
                {canEdit ? (
                  <div className="field-definition-actions">
                    <button
                      type="button"
                      className="ghost small"
                      disabled={editorLocked}
                      onClick={() => openOnDropEdit(rule)}
                    >
                      Изменить
                    </button>
                    <button
                      type="button"
                      className="danger small"
                      disabled={editorLocked}
                      onClick={() => void handleDeleteOnDrop(rule)}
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
      {canEdit && onDropEditor ? renderOnDropEditor() : null}
    </div>
  );

  const renderRunsTab = () => {
    const result = runsResult;
    const limit = result?.limit ?? RUNS_PAGE_SIZE;
    const from = result && result.runs.length > 0 ? result.offset + 1 : 0;
    const to = result ? result.offset + result.runs.length : 0;
    const hasPrev = runOffset > 0;
    const hasNext = result ? result.offset + result.runs.length < result.total : false;
    return (
      <div className="automation-section">
        <div className="field-settings-heading">
          <div>
            <h3>История запусков</h3>
            <p className="muted small">Только просмотр: автоматические действия и их результат.</p>
          </div>
        </div>
        <div className="field-grid">
          <label className="field">
            <span>Тип правила</span>
            <select
              value={runKind}
              onChange={(event) => {
                setRunKind(event.target.value as AutomationRuleKind | "");
                setRunOffset(0);
              }}
            >
              <option value="">Все типы</option>
              {AUTOMATION_RULE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {formatAutomationRuleKind(kind)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Статус</span>
            <select
              value={runStatus}
              onChange={(event) => {
                setRunStatus(event.target.value as AutomationRunStatus | "");
                setRunOffset(0);
              }}
            >
              <option value="">Все статусы</option>
              <option value="applied">{formatAutomationRunStatus("applied")}</option>
              <option value="skipped">{formatAutomationRunStatus("skipped")}</option>
              <option value="failed">{formatAutomationRunStatus("failed")}</option>
            </select>
          </label>
        </div>
        {runsError ? (
          <div className="banner error" role="alert">
            <span>{runsError}</span>
            <button
              type="button"
              className="ghost small"
              onClick={() => setRunsReload((value) => value + 1)}
            >
              Повторить
            </button>
          </div>
        ) : null}
        {runsLoading && !result ? (
          <p className="muted small">Загрузка запусков…</p>
        ) : result && result.runs.length === 0 ? (
          <p className="muted small">Запусков пока нет.</p>
        ) : result ? (
          <ul className="automation-run-list">
            {result.runs.map((run) => (
              <li key={run.id} className="automation-run-row">
                <div className="automation-run-head">
                  <strong>{formatAutomationRuleKind(run.ruleKind)}</strong>
                  <span className={`chip automation-status-${run.status}`}>
                    {formatAutomationRunStatus(run.status)}
                  </span>
                  <span className="muted small">{formatDateTime(run.createdAt)}</span>
                </div>
                <div className="muted small">
                  Правило: {formatAutomationRuleId(run.ruleId)} ·{" "}
                  {run.taskId ? `Задача: ${run.taskId}` : "Без задачи"}
                </div>
                <div>{formatAutomationRunResult(run)}</div>
              </li>
            ))}
          </ul>
        ) : null}
        {result ? (
          <div className="pagination-controls">
            <button
              type="button"
              className="ghost small"
              disabled={!hasPrev || runsLoading}
              onClick={() => setRunOffset((current) => Math.max(0, current - limit))}
            >
              Назад
            </button>
            <span className="muted small">
              {result.total === 0 ? "0" : `${from}–${to}`} из {result.total}
            </span>
            <button
              type="button"
              className="ghost small"
              disabled={!hasNext || runsLoading}
              onClick={() => setRunOffset((current) => current + limit)}
            >
              Вперёд
            </button>
          </div>
        ) : null}
      </div>
    );
  };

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
        id="project-automations-panel"
        className="modal automation-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Автоматизации проекта"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2>Автоматизации</h2>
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
        {!canView ? (
          <p className="banner error" role="alert">
            Недостаточно прав для просмотра автоматизаций.
          </p>
        ) : (
          <>
            <div className="tabs automation-tabs" role="tablist" aria-label="Разделы автоматизаций">
              {AUTOMATION_TABS.map((item) => {
                const active = activeTab === item;
                return (
                  <button
                    key={item}
                    type="button"
                    role="tab"
                    id={`automation-tab-${item}`}
                    data-tab={item}
                    aria-selected={active}
                    aria-controls="automation-tabpanel"
                    tabIndex={active ? 0 : -1}
                    className={`tab ${active ? "active" : ""}`}
                    disabled={editorLocked}
                    onClick={() => {
                      if (!editorLocked) {
                        setActiveTab(item);
                      }
                    }}
                    onKeyDown={(event) => handleTabKeyDown(event, item)}
                  >
                    {AUTOMATION_TAB_LABELS[item]}
                  </button>
                );
              })}
            </div>
            {!canEdit ? (
              <p className="banner muted-banner">
                Только просмотр: нет права на управление автоматизациями.
              </p>
            ) : null}
            {loading ? (
              <div className="state-card">Загрузка автоматизаций…</div>
            ) : loadError ? (
              <div className="banner error" role="alert">
                <span>{loadError}</span>
                <button type="button" className="ghost small" onClick={reloadAll}>
                  Повторить
                </button>
              </div>
            ) : (
              <div
                role="tabpanel"
                id="automation-tabpanel"
                aria-labelledby={`automation-tab-${activeTab}`}
                className="automation-tab-panel"
              >
                {activeTab === "settings"
                  ? renderSettingsTab()
                  : activeTab === "transfer"
                    ? renderTransferTab()
                    : activeTab === "onDrop"
                      ? renderOnDropTab()
                      : renderRunsTab()}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
