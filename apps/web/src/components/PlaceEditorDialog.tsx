import { useEffect, useRef, useState } from "react";
import {
  PLACE_ADDRESS_MAX_LENGTH,
  PLACE_NAME_MAX_LENGTH,
  type GeocodeResultDto,
  type MapsConfigDto,
  type PlaceDto,
} from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  applyGeocodeResultToDraft,
  applyReverseGeocodeToDraft,
  buildCreatePlacePayload,
  buildUpdatePlacePayload,
  emptyPlaceFormDraft,
  formatCoordinateValue,
  formatCoordinates,
  parseCoordinatesInput,
  placeFormFromPlace,
  validatePlaceFormDraft,
  type PlaceFormDraft,
  type PlaceFormField,
} from "../lib/places";
import { NavIcon } from "./NavIcons";
import { PlaceLocationPicker } from "./PlaceLocationPicker";

interface PlaceEditorDialogProps {
  mode: "create" | "edit";
  workspaceId: string;
  place?: PlaceDto | null;
  config: MapsConfigDto | null;
  configLoading: boolean;
  configError: string | null;
  onClose: () => void;
  onSaved: (place: PlaceDto) => void;
}

interface PlaceFieldError {
  readonly field: PlaceFormField;
  readonly message: string;
}

export function PlaceEditorDialog({
  mode,
  workspaceId,
  place,
  config,
  configLoading,
  configError,
  onClose,
  onSaved,
}: PlaceEditorDialogProps) {
  const [draft, setDraft] = useState<PlaceFormDraft>(() =>
    place ? placeFormFromPlace(place) : emptyPlaceFormDraft(),
  );
  const [saving, setSaving] = useState(false);
  const [fieldError, setFieldError] = useState<PlaceFieldError | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const savingRef = useRef(saving);
  savingRef.current = saving;

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    return registerEscapeLayer(() => {
      if (!savingRef.current) {
        onCloseRef.current();
      }
    }, ESCAPE_LAYER_PRIORITY.modal);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    return attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: "#place-name-input",
    });
  }, []);

  const patchDraft = (patch: Partial<PlaceFormDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setFieldError(null);
    setSaveError(null);
  };

  const parsedCoordinates = parseCoordinatesInput(draft.lat, draft.lon);
  const coordinates = parsedCoordinates.ok ? parsedCoordinates.value : null;
  const fieldErrorText = (field: PlaceFormField): string | null =>
    fieldError?.field === field ? fieldError.message : null;

  const handleGeocodeResult = (result: GeocodeResultDto, kind: "search" | "reverse") => {
    setDraft((current) =>
      kind === "search"
        ? applyGeocodeResultToDraft(current, result)
        : applyReverseGeocodeToDraft(current, result),
    );
    setFieldError(null);
    setSaveError(null);
  };

  const handleSubmit = async () => {
    if (saving) {
      return;
    }
    const validated = validatePlaceFormDraft(draft);
    if (!validated.ok) {
      setFieldError({
        field: validated.field,
        message: describeApiError(400, validated.error),
      });
      return;
    }
    setSaving(true);
    setFieldError(null);
    setSaveError(null);
    let savedPlace: PlaceDto | null = null;
    try {
      if (mode === "edit" && place) {
        const payload = buildUpdatePlacePayload(place, validated.value, draft);
        if (Object.keys(payload).length === 0) {
          savedPlace = place;
        } else {
          savedPlace = await api.updatePlace(place.id, payload);
        }
      } else {
        savedPlace = await api.createPlace(workspaceId, buildCreatePlacePayload(validated.value));
      }
    } catch (caught) {
      setSaveError(errorMessage(caught));
      setSaving(false);
      return;
    }
    setSaving(false);
    if (savedPlace) {
      onSaved(savedPlace);
      onClose();
    }
  };

  const title = mode === "create" ? "Новое место" : "Изменить место";

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        className="modal place-editor-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2>{title}</h2>
            <p className="muted small">
              {mode === "edit" && place ? place.id : "Название, адрес и координаты"}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            disabled={saving}
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <label className="field">
            <span>Название</span>
            <input
              id="place-name-input"
              type="text"
              value={draft.name}
              maxLength={PLACE_NAME_MAX_LENGTH}
              disabled={saving}
              aria-invalid={fieldError?.field === "name"}
              onChange={(event) => patchDraft({ name: event.target.value })}
            />
          </label>
          {fieldErrorText("name") ? (
            <p className="field-error small" role="alert">
              {fieldErrorText("name")}
            </p>
          ) : null}
          <label className="field">
            <span>Адрес</span>
            <input
              type="text"
              value={draft.address}
              maxLength={PLACE_ADDRESS_MAX_LENGTH}
              placeholder="Необязательно"
              disabled={saving}
              aria-invalid={fieldError?.field === "address"}
              onChange={(event) => patchDraft({ address: event.target.value })}
            />
          </label>
          {fieldErrorText("address") ? (
            <p className="field-error small" role="alert">
              {fieldErrorText("address")}
            </p>
          ) : null}
          <div className="field-grid">
            <label className="field">
              <span>Широта</span>
              <input
                type="text"
                inputMode="decimal"
                value={draft.lat}
                placeholder="55.7558"
                disabled={saving}
                aria-invalid={fieldError?.field === "lat"}
                onChange={(event) => patchDraft({ lat: event.target.value })}
              />
            </label>
            <label className="field">
              <span>Долгота</span>
              <input
                type="text"
                inputMode="decimal"
                value={draft.lon}
                placeholder="37.6173"
                disabled={saving}
                aria-invalid={fieldError?.field === "lon"}
                onChange={(event) => patchDraft({ lon: event.target.value })}
              />
            </label>
          </div>
          {fieldErrorText("lat") || fieldErrorText("lon") ? (
            <p className="field-error small" role="alert">
              {fieldErrorText("lat") ?? fieldErrorText("lon")}
            </p>
          ) : null}
          <div className="place-coordinate-row">
            <span className="chip place-coordinate-chip">
              {formatCoordinates(coordinates?.lat ?? null, coordinates?.lon ?? null)}
            </span>
          </div>
          <PlaceLocationPicker
            config={config}
            configLoading={configLoading}
            configError={configError}
            coordinates={coordinates}
            disabled={saving}
            onCoordinatesChange={(next) =>
              patchDraft({
                lat: formatCoordinateValue(next.lat),
                lon: formatCoordinateValue(next.lon),
              })
            }
            onGeocodeResult={handleGeocodeResult}
          />
          {saveError ? (
            <p className="banner error" role="alert">
              {saveError}
            </p>
          ) : null}
          <div className="button-row end">
            <button type="button" className="ghost" disabled={saving} onClick={onClose}>
              Отмена
            </button>
            <button type="submit" className="primary" disabled={saving}>
              {saving ? "Сохранение…" : mode === "create" ? "Создать место" : "Сохранить изменения"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
