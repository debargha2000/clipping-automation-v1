import { RotateCcw } from 'lucide-react';
import { toneChipClass } from '../../lib/format';

export function ErrorBanner({
  message,
  onDismiss,
  onRetry,
}: {
  message: string;
  onDismiss?: () => void;
  onRetry?: () => void;
}) {
  return (
    <div className={`card p-4 ${toneChipClass('danger')} text-sm mono flex items-center justify-between gap-4`}>
      <span>{message}</span>
      {onRetry && (
        <button className="btn btn-primary text-xs" onClick={onRetry}>
          <RotateCcw size={13} /> Retry
        </button>
      )}
      {onDismiss && (
        <button className="btn btn-ghost text-xs" onClick={onDismiss}>Dismiss</button>
      )}
    </div>
  );
}

export function NoticeBanner({ message }: { message: string }) {
  return (
    <div className={`card p-3 ${toneChipClass('accent')} text-xs mono`}>
      {message}
    </div>
  );
}
