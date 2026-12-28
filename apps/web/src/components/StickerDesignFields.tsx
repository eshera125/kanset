import {
  DEFAULT_STICKER_COLOR,
  STICKER_COLORS,
  STICKER_ICONS,
  stickerChipStyle,
} from "../lib/stickers";

interface StickerDesignFieldsProps {
  name: string;
  icon: string;
  color: string;
  disabled?: boolean;
  showName?: boolean;
  nameLabel?: string;
  namePlaceholder?: string;
  onNameChange?: (value: string) => void;
  onIconChange: (value: string) => void;
  onColorChange: (value: string) => void;
}

export function StickerChipPreview({
  name,
  icon,
  color,
}: {
  readonly name: string;
  readonly icon: string;
  readonly color: string;
}) {
  const label = name.trim() || "Название стикера";
  return (
    <span className="sticker-preview" aria-label={`Предпросмотр: ${label}`}>
      <span className="chip sticker-chip sticker-preview-chip" style={stickerChipStyle(color)}>
        {icon ? (
          <span className="sticker-chip-icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <span className="sticker-chip-text">{label}</span>
      </span>
    </span>
  );
}

export function StickerDesignFields({
  name,
  icon,
  color,
  disabled = false,
  showName = true,
  nameLabel = "Название стикера",
  namePlaceholder = "Например, Срочно",
  onNameChange,
  onIconChange,
  onColorChange,
}: StickerDesignFieldsProps) {
  const activeIcon = icon;
  const activeColor = color;
  return (
    <div className="sticker-design">
      <StickerChipPreview name={name} icon={activeIcon} color={activeColor} />
      {showName ? (
        <label className="field">
          <span>{nameLabel}</span>
          <input
            type="text"
            value={name}
            maxLength={100}
            disabled={disabled}
            placeholder={namePlaceholder}
            onChange={(event) => onNameChange?.(event.target.value)}
          />
        </label>
      ) : null}
      <div className="field">
        <span>Иконка</span>
        <div className="sticker-icon-grid" role="group" aria-label="Выбор иконки стикера">
          {STICKER_ICONS.map((item) => (
            <button
              key={item}
              type="button"
              className={`sticker-icon-button ${activeIcon === item ? "active" : ""}`.trim()}
              disabled={disabled}
              aria-label={`Иконка ${item}`}
              aria-pressed={activeIcon === item}
              onClick={() => onIconChange(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <input
          type="text"
          className="sticker-custom-icon"
          value={icon}
          maxLength={100}
          disabled={disabled}
          placeholder="Своя иконка или эмодзи"
          aria-label="Своя иконка стикера"
          onChange={(event) => onIconChange(event.target.value)}
        />
      </div>
      <div className="field">
        <span>Цвет</span>
        <div className="sticker-color-grid" role="group" aria-label="Выбор цвета стикера">
          {STICKER_COLORS.map((item) => {
            const active = activeColor.toLowerCase() === item;
            return (
              <button
                key={item}
                type="button"
                className={`sticker-color-button${active ? " active" : ""}`}
                style={{ backgroundColor: item }}
                disabled={disabled}
                aria-label={`Цвет ${item}`}
                aria-pressed={active}
                onClick={() => onColorChange(item)}
              />
            );
          })}
        </div>
        <div className="sticker-custom-color">
          <input
            type="color"
            value={/^#[0-9a-f]{6}$/i.test(activeColor) ? activeColor : DEFAULT_STICKER_COLOR}
            disabled={disabled}
            aria-label="Выбрать произвольный цвет стикера"
            onChange={(event) => onColorChange(event.target.value)}
          />
          <input
            type="text"
            value={color}
            maxLength={32}
            disabled={disabled}
            placeholder="#3b82f6"
            aria-label="Цвет стикера в формате HEX"
            onChange={(event) => onColorChange(event.target.value)}
          />
        </div>
      </div>
    </div>
  );
}
