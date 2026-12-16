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
    <div className={`card p-4 ${toneChipClass('danger')} text-sm mono flex flex-wrap items-center justify-between gap-3`}>
      <span className="min-w-0 flex-1 break-words">{message}</span>
      <div className="flex items-center gap-2 shrink-0">
        {onRetry && (
          <button className="btn btn-primary text-xs py-1.5 px-3" onClick={onRetry}>
            <RotateCcw size={13} /> Retry
          </button>
        )}
        {onDismiss && (
          <button className="btn btn-ghost text-xs py-1.5 px-3" onClick={onDismiss}>Dismiss</button>
        )}
      </div>
    </div>
  );
}

export function NoticeBanner({ message }: { message: string }) {
  return (
    <div className={`card p-3 ${toneChipClass('accent')} text-xs mono break-words`}>
      {message}
    </div>
  );
}
