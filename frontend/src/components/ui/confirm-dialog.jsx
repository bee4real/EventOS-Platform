// Confirmation dialog: a Dialog with a cancel and a confirm action.
import { Button } from './button.jsx';
import { Dialog } from './dialog.jsx';

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Keep it as is',
  confirmVariant = 'primary',
  loading = false,
  onConfirm,
  onClose,
  children, // optional extra content shown above the buttons
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description} busy={loading}>
      {children && <div className="mb-5">{children}</div>}
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={onClose} disabled={loading} autoFocus>
          {cancelLabel}
        </Button>
        <Button variant={confirmVariant} onClick={onConfirm} loading={loading}>
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
