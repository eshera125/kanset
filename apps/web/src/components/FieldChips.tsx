import type { FieldChip } from "../lib/fields";

interface FieldChipsProps {
  chips: readonly FieldChip[];
  className?: string;
}

const chipStyle = (chip: FieldChip): { borderColor?: string; color?: string } => {
  const style: { borderColor?: string; color?: string } = {};
  if (chip.color) {
    style.borderColor = chip.color;
    style.color = chip.color;
  }
  return style;
};

export function FieldChips({ chips, className }: FieldChipsProps) {
  if (chips.length === 0) {
    return null;
  }
  const containerClass = className ? `field-chips ${className}` : "field-chips";
  return (
    <span className={containerClass}>
      {chips.map((chip) => {
        const label = `${chip.fieldLabel}: ${chip.text}`;
        const content = (
          <>
            {chip.icon ? (
              <span className="sticker-chip-icon" aria-hidden="true">
                {chip.icon}
              </span>
            ) : null}
            <span className="sticker-chip-label">{chip.fieldLabel}</span>
            <span className="sticker-chip-text">{chip.text}</span>
          </>
        );
        if (chip.href) {
          return (
            <a
              key={chip.key}
              className="chip sticker-chip sticker-link"
              style={chipStyle(chip)}
              href={chip.href}
              target="_blank"
              rel="noreferrer noopener"
              draggable={false}
              title={label}
              aria-label={label}
              onClick={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {content}
            </a>
          );
        }
        return (
          <span
            key={chip.key}
            className="chip sticker-chip"
            style={chipStyle(chip)}
            title={label}
            aria-label={label}
          >
            {content}
          </span>
        );
      })}
    </span>
  );
}
