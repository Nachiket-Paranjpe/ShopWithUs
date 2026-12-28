import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastTone = 'success' | 'warning' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  showToast: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = nextIdRef.current++;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed inset-x-0 z-50 flex flex-col items-center gap-2 px-4"
        style={{ bottom: 'calc(140px + env(safe-area-inset-bottom, 0px))' }}
      >
        {toasts.map((toast) => {
          const styleMap: Record<ToastTone, { bg: string; icon: ReactNode }> = {
            success: {
              bg: 'bg-[#122618] text-white border-emerald-500/40',
              icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />,
            },
            warning: {
              bg: 'bg-[#291F09] text-amber-50 border-amber-400/40',
              icon: <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />,
            },
            error: {
              bg: 'bg-[#2C1014] text-rose-50 border-rose-400/40',
              icon: <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />,
            },
            info: {
              bg: 'bg-[#18181B] text-white border-white/15',
              icon: <Info className="h-4 w-4 shrink-0 text-sky-300" />,
            },
          };
          const theme = styleMap[toast.tone];

          return (
            <div
              key={toast.id}
              role="status"
              className={`animate-toast-in pointer-events-auto flex w-full max-w-sm items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm font-medium shadow-lg shadow-black/20 ${theme.bg}`}
            >
              {theme.icon}
              <span className="flex-1 leading-snug">{toast.message}</span>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                aria-label="Dismiss notification"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
