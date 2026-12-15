import React, { useEffect, useState, useRef } from 'react';
import { X, Fingerprint, Upload, RefreshCw, CheckCircle2, AlertCircle, Cpu } from 'lucide-react';
import { api } from '../services/api';
import { useStaff } from '../context/StaffContext';
import { useAuth } from '../context/AuthContext';
import { BiometricDevice, BiometricSyncResult } from '../types';

interface BiometricSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const BiometricSyncModal: React.FC<BiometricSyncModalProps> = ({ isOpen, onClose }) => {
  const { importBiometricUsbLog, showToast } = useStaff();
  const { activeBranchId } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [devices, setDevices] = useState<BiometricDevice[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deviceSn, setDeviceSn] = useState('EUF7250100904');
  const [lastImportResult, setLastImportResult] = useState<BiometricSyncResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadDevices = async () => {
    setLoadingDevices(true);
    try {
      const list = await api.getBiometricDevices();
      setDevices(list);
      if (list.length > 0 && list[0].deviceSn) {
        setDeviceSn(list[0].deviceSn);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load biometric devices');
    } finally {
      setLoadingDevices(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setError(null);
      setLastImportResult(null);
      loadDevices();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleUsbFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    if (file.size > 5 * 1024 * 1024) {
      const msg = 'File exceeds 5MB limit.';
      setError(msg);
      showToast(msg, 'error', 'Fingerprint Import');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setImporting(true);
    try {
      const rawText = await file.text();
      if (!rawText.trim()) {
        throw new Error('Uploaded attendance file is empty.');
      }
      const result = await importBiometricUsbLog({
        deviceSn: deviceSn.trim() || 'EUF7250100904',
        branchId: activeBranchId !== 'all' ? activeBranchId : undefined,
        rawText,
      });
      setLastImportResult(result);
      await loadDevices();
    } catch (err: any) {
      const msg = err?.message || 'Failed to import biometric log file';
      setError(msg);
      showToast(msg, 'error', 'Fingerprint Import');
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 bg-slate-900 text-white">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-emerald-500/20 border border-emerald-400/30">
              <Fingerprint className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-sm font-bold">Fingerprint Machine Sync</h3>
              <p className="text-[11px] text-slate-400">eSSL X2008 / ZKTeco Biometric Attendance</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Device Status List */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" />
                <span>Connected Devices</span>
              </h4>
              <button
                type="button"
                onClick={loadDevices}
                disabled={loadingDevices}
                className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${loadingDevices ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {devices.length === 0 ? (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                No live sync received yet. Run <code className="font-mono bg-white px-1 py-0.5 rounded border border-slate-200">biometric-bridge</code> on your shop PC or import a USB log file below.
              </div>
            ) : (
              <div className="space-y-2">
                {devices.map((dev) => (
                  <div
                    key={dev.deviceSn}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-900">{dev.name || 'eSSL X2008'}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-700">
                          {dev.deviceSn}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {dev.lastSyncAt
                          ? `Last synced: ${new Date(dev.lastSyncAt).toLocaleString()}`
                          : 'Waiting for first sync'}
                        {' · '}
                        {dev.totalPunchesSynced || 0} punches total
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        dev.status === 'online'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {dev.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* USB Export Fallback */}
          <div className="pt-4 border-t border-slate-200 space-y-3">
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                USB Log Import (Fallback)
              </h4>
              <p className="text-xs text-slate-500 mt-0.5">
                Export attendance from the eSSL X2008 onto a USB drive (<code className="font-mono">attlog.dat</code> / <code className="font-mono">.txt</code>) and upload it here.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={deviceSn}
                onChange={(e) => setDeviceSn(e.target.value.toUpperCase())}
                placeholder="Device Serial (e.g. EUF7250100904)"
                className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none"
              />
              <input
                ref={fileInputRef}
                type="file"
                accept=".dat,.txt,.log,.csv"
                onChange={handleUsbFileSelect}
                className="hidden"
              />
              <button
                type="button"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{importing ? 'Importing...' : 'Upload USB Log'}</span>
              </button>
            </div>

            {lastImportResult && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>Import Complete ({lastImportResult.deviceSn})</span>
                </div>
                <p>
                  New punches: <strong>{lastImportResult.inserted}</strong> · Duplicates skipped:{' '}
                  <strong>{lastImportResult.duplicates}</strong> · Attendance rows updated:{' '}
                  <strong>{lastImportResult.updatedAttendance}</strong>
                </p>
                {lastImportResult.unmatchedUsers.length > 0 && (
                  <p className="text-amber-800">
                    Unmapped machine IDs (set Biometric Machine ID on Staff):{' '}
                    <span className="font-mono font-bold">
                      {lastImportResult.unmatchedUsers.join(', ')}
                    </span>
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
