import { useRef, type ReactNode } from "react";
import { useDialogFocus } from "../../hooks/useDialog";

/* The modal frame: backdrop (click closes), a labelled aria-modal dialog,
   focus moved in on open, Tab kept inside and focus restored on close. */
export function ModalShell({
  className,
  titleId,
  onClose,
  children,
}: {
  className: string;
  titleId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { onKeyDown } = useDialogFocus(ref);
  return (
    <div className="tsm-backdrop" onClick={onClose}>
      <div
        ref={ref}
        className={className}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
