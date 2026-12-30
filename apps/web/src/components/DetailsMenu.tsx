import { useEffect, useRef, useState, type ReactNode } from "react";
import { registerEscapeLayer } from "../lib/escape-stack";

interface DetailsMenuProps {
  className: string;
  children: ReactNode;
  escapePriority?: number;
}

export function DetailsMenu({ className, children, escapePriority = 20 }: DetailsMenuProps) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      if (ref.current) ref.current.open = false;
      setOpen(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    const unregister = registerEscapeLayer(() => {
      close();
      ref.current?.querySelector("summary")?.focus();
    }, escapePriority);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      unregister();
    };
  }, [open, escapePriority]);

  return (
    <details
      ref={ref}
      className={className}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button")) {
          event.currentTarget.open = false;
        }
      }}
    >
      {children}
    </details>
  );
}
