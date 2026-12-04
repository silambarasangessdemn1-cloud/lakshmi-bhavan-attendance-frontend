import React from 'react';
import { X, UserCheck, UserX, AlertCircle, Clock } from 'lucide-react';
import { FaceScanPopupState } from '../utils/faceAttendanceFeedback';

interface FaceScanResultPopupProps {
  popup: FaceScanPopupState;
  onClose: () => void;
  footerNote?: string;
}

/**
 * Shared accessible modal popup displaying face scan results (check-in/out success, mismatch, save failure, or duplicate notice).
 */
export const FaceScanResultPopup: React.FC<FaceScanResultPopupProps> = ({
  popup,
  onClose,
  footerNote,
}) => {
  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        className={`w-full max-w-md bg-white rounded-3xl shadow-2xl border-2 overflow-hidden animate-in zoom-in-95 duration-150 ${
          popup.kind === 'match_success'
            ? 'border-emerald-400'
            : popup.kind === 'not_matched' || popup.kind === 'save_failed'
            ? 'border-rose-400'
            : popup.kind === 'duplicate_blocked'
            ? 'border-amber-400'
            : 'border-sky-400'
        }`}
      >
        <div
          className={`px-6 py-5 flex items-center justify-between gap-3 ${
            popup.kind === 'match_success'
              ? 'bg-emerald-600 text-white'
              : popup.kind === 'not_matched' || popup.kind === 'save_failed'
              ? 'bg-rose-600 text-white'
              : popup.kind === 'duplicate_blocked'
              ? 'bg-amber-500 text-white'
              : 'bg-sky-600 text-white'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
              {popup.kind === 'match_success' ? (
                <UserCheck className="w-6 h-6 text-white" />
              ) : popup.kind === 'not_matched' ? (
                <UserX className="w-6 h-6 text-white" />
              ) : popup.kind === 'already_completed' ? (
                <Clock className="w-6 h-6 text-white" />
              ) : (
                <AlertCircle className="w-6 h-6 text-white" />
              )}
            </div>
            <h4 className="text-base font-bold leading-snug">{popup.title}</h4>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-white/10 hover:bg-white/25 text-white transition-colors cursor-pointer"
            title="Close popup"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {(popup.staffName || popup.staffId) && popup.kind !== 'not_matched' && (
            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1 text-xs">
              {popup.staffName && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 font-medium">Employee</span>
                  <span className="font-bold text-slate-900">{popup.staffName}</span>
                </div>
              )}
              {popup.staffId && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 font-medium">Employee ID</span>
                  <span className="font-mono font-semibold text-slate-800">{popup.staffId}</span>
                </div>
              )}
            </div>
          )}

          {popup.greeting && (
            <p className="text-base font-bold text-slate-900 text-center">
              {popup.greeting}
            </p>
          )}

          <div className="space-y-1.5 text-center">
            {popup.messageLines.map((line, i) => (
              <p
                key={i}
                className={
                  popup.kind === 'match_success' && i === 0
                    ? 'text-sm font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2'
                    : 'text-xs text-slate-600 leading-relaxed'
                }
              >
                {line}
              </p>
            ))}
          </div>

          <div className="pt-2 flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className={`w-full py-2.5 px-4 rounded-xl text-xs font-bold text-white shadow-sm transition-colors cursor-pointer ${
                popup.kind === 'match_success'
                  ? 'bg-emerald-600 hover:bg-emerald-500'
                  : popup.kind === 'not_matched' || popup.kind === 'save_failed'
                  ? 'bg-rose-600 hover:bg-rose-500'
                  : popup.kind === 'duplicate_blocked'
                  ? 'bg-amber-600 hover:bg-amber-500'
                  : 'bg-sky-600 hover:bg-sky-500'
              }`}
            >
              Close
            </button>
            {footerNote && (
              <span className="text-[10px] text-slate-400">{footerNote}</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
