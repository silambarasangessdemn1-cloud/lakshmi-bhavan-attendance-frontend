import React, { useState, useEffect, useRef } from 'react';
import { X, Upload, Camera, Trash2, Calculator, Check, AlertCircle, Building2, FileText, Image as ImageIcon, Loader2, Fingerprint, Plus } from 'lucide-react';
import { StaffMember, StaffCategory, StaffShiftTiming } from '../types';
import { useStaff } from '../context/StaffContext';
import { useAuth } from '../context/AuthContext';
import { StaffAvatar } from './StaffAvatar';
import { getTodayDateString, compressImageFile } from '../utils/formatters';
import { api } from '../services/api';

interface StaffFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  staffToEdit?: StaffMember | null;
}

export const StaffFormModal: React.FC<StaffFormModalProps> = ({
  isOpen,
  onClose,
  staffToEdit,
}) => {
  const { addStaff, updateStaff, deleteStaff, staff, showToast } = useStaff();
  const { branches, activeBranchId, isSuperAdmin, isBranchAdmin, user } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const aadhaarFileInputRef = useRef<HTMLInputElement>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState<boolean>(false);
  const [uploadingAadhaar, setUploadingAadhaar] = useState<boolean>(false);

  const defaultBranchId =
    (isBranchAdmin ? user?.branchId : activeBranchId !== 'all' ? activeBranchId : branches[0]?.id) || '';

  const [formData, setFormData] = useState<Partial<StaffMember>>({
    id: '',
    name: '',
    branchId: defaultBranchId,
    category: '',
    designation: '',
    phone: '',
    wage: 800,
    otRate: 100,
    bankName: '',
    accountHolder: '',
    accountNumber: '',
    ifsc: '',
    loanStart: 0,
    aadhaarNumber: '',
    aadhaarCard: '',
    notes: '',
    photo: '',
    biometricUserId: '',
    shiftInTime: '',
    shiftOutTime: '',
    customTimings: [{ inTime: '', outTime: '' }],
    joiningDate: getTodayDateString(),
    status: 'active',
  });

  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (staffToEdit) {
      const existingTimings: StaffShiftTiming[] =
        Array.isArray(staffToEdit.customTimings) && staffToEdit.customTimings.length > 0
          ? staffToEdit.customTimings.map((t) => ({ inTime: t.inTime || '', outTime: t.outTime || '' }))
          : staffToEdit.shiftInTime || staffToEdit.shiftOutTime
          ? [{ inTime: staffToEdit.shiftInTime || '', outTime: staffToEdit.shiftOutTime || '' }]
          : [{ inTime: '', outTime: '' }];

      setFormData({
        ...staffToEdit,
        branchId: staffToEdit.branchId || defaultBranchId,
        category: staffToEdit.category || '',
        biometricUserId: staffToEdit.biometricUserId || '',
        shiftInTime: staffToEdit.shiftInTime || '',
        shiftOutTime: staffToEdit.shiftOutTime || '',
        customTimings: existingTimings,
        monthlyLoanDeduction: staffToEdit.monthlyLoanDeduction || 0,
        autoLoanDeduct: staffToEdit.autoLoanDeduct !== false,
      });
    } else {
      setFormData({
        id: '',
        name: '',
        branchId: defaultBranchId,
        category: '',
        designation: '',
        phone: '',
        wage: 800,
        otRate: 100,
        bankName: '',
        accountHolder: '',
        accountNumber: '',
        ifsc: '',
        loanStart: 0,
        monthlyLoanDeduction: 0,
        autoLoanDeduct: true,
        aadhaarNumber: '',
        aadhaarCard: '',
        notes: '',
        photo: '',
        biometricUserId: '',
        shiftInTime: '',
        shiftOutTime: '',
        customTimings: [{ inTime: '', outTime: '' }],
        joiningDate: getTodayDateString(),
        status: 'active',
      });
    }
    setError(null);
  }, [staffToEdit, isOpen, defaultBranchId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      setError('Please select an image smaller than 10 MB.');
      return;
    }

    try {
      setUploadingPhoto(true);
      setError(null);
      // Upload directly to Cloudinary via backend endpoint
      const uploadRes = await api.uploadImage(file);
      if (uploadRes && uploadRes.url) {
        setFormData((prev) => ({ ...prev, photo: uploadRes.url }));
        showToast('Profile photo uploaded to Cloudinary', 'success');
      } else {
        throw new Error('Upload failed');
      }
    } catch (err) {
      console.warn('Direct upload failed, compressing locally:', err);
      try {
        // Fallback: Compress locally to 160x160 thumbnail
        const compressed = await compressImageFile(file, 160, 0.8);
        setFormData((prev) => ({ ...prev, photo: compressed }));
        showToast('Profile photo attached', 'info');
      } catch {
        setError('Could not process image file.');
      }
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleAadhaarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      setError('Aadhaar document size should be smaller than 10 MB.');
      return;
    }

    try {
      setUploadingAadhaar(true);
      setError(null);
      // Upload to Cloudinary via backend endpoint
      const res = await api.uploadImage(file);
      if (res && res.url) {
        setFormData((prev) => ({ ...prev, aadhaarCard: res.url }));
        showToast('Aadhaar Card uploaded successfully to Cloudinary', 'success');
      } else {
        throw new Error('Upload failed');
      }
    } catch (err: any) {
      console.error('Aadhaar upload error:', err);
      // Fallback: Read as data URL so user work is never lost
      try {
        const reader = new FileReader();
        reader.onload = (uploadEvent) => {
          const result = uploadEvent.target?.result as string;
          setFormData((prev) => ({ ...prev, aadhaarCard: result }));
          showToast('Aadhaar Card attached locally', 'info');
        };
        reader.readAsDataURL(file);
      } catch {
        setError('Failed to upload Aadhaar document. Please try again.');
      }
    } finally {
      setUploadingAadhaar(false);
      // Reset input value so re-selecting same file triggers onChange
      if (aadhaarFileInputRef.current) {
        aadhaarFileInputRef.current.value = '';
      }
    }
  };

  const handleAadhaarNumberChange = (value: string) => {
    // Keep only numbers and max 12 digits
    const clean = value.replace(/\D/g, '').slice(0, 12);
    // Format as 4-4-4 spacing: "1234 5678 9012"
    const formatted = clean.replace(/(\d{4})(?=\d)/g, '$1 ');
    setFormData((prev) => ({ ...prev, aadhaarNumber: formatted }));
  };

  const handleAutoCalcOT = () => {
    const wage = Number(formData.wage) || 0;
    if (wage > 0) {
      // Standard hourly wage = wage / 8
      const calculated = Math.round(wage / 8);
      setFormData((prev) => ({ ...prev, otRate: calculated }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedId = (formData.id || '').trim();
    const trimmedName = (formData.name || '').trim();

    if (!trimmedId) {
      setError('Staff / Emp ID is required. You can enter any custom number or ID.');
      return;
    }
    if (!trimmedName) {
      setError('Staff Name is required.');
      return;
    }
    if (!formData.category) {
      setError('Please select a Category (Hotel, Bakery, or Parking).');
      return;
    }
    if (Number(formData.wage) < 0) {
      setError('Daily wage cannot be negative.');
      return;
    }

    const cleanedTimings = (formData.customTimings || [])
      .map((t) => ({
        inTime: (t.inTime || '').trim(),
        outTime: (t.outTime || '').trim(),
      }))
      .filter((t) => t.inTime || t.outTime);

    const payload: StaffMember = {
      id: trimmedId,
      name: trimmedName,
      branchId: formData.branchId || defaultBranchId,
      category: formData.category as StaffCategory,
      designation: (formData.designation || 'Staff').trim(),
      phone: (formData.phone || '').trim(),
      wage: Number(formData.wage) || 0,
      otRate: Number(formData.otRate) || 0,
      bankName: (formData.bankName || '').trim(),
      accountHolder: (formData.accountHolder || formData.name || '').trim(),
      accountNumber: (formData.accountNumber || '').trim(),
      ifsc: (formData.ifsc || '').trim(),
      loanStart: Math.max(0, Number(formData.loanStart) || 0),
      monthlyLoanDeduction: Math.max(0, Number(formData.monthlyLoanDeduction) || 0),
      autoLoanDeduct: formData.autoLoanDeduct !== false,
      aadhaarNumber: (formData.aadhaarNumber || '').trim(),
      aadhaarCard: formData.aadhaarCard || '',
      photo: formData.photo || '',
      biometricUserId: (formData.biometricUserId || '').trim(),
      notes: (formData.notes || '').trim(),
      joiningDate: formData.joiningDate || getTodayDateString(),
      customTimings: cleanedTimings,
      shiftInTime: cleanedTimings[0]?.inTime || '',
      shiftOutTime: cleanedTimings[0]?.outTime || '',
      status: formData.status || 'active',
    };

    if (staffToEdit) {
      const res = await updateStaff(staffToEdit.id, payload);
      if (!res.success) {
        setError(res.message || `Staff ID "${trimmedId}" already belongs to another staff member.`);
        return;
      }
      showToast(`Staff profile for ${payload.name} (${payload.id}) updated successfully!`, 'success');
      onClose();
    } else {
      const res = await addStaff(payload);
      if (!res.success) {
        setError(res.message || `Staff ID "${trimmedId}" already exists. Please choose a unique custom ID.`);
        return;
      }
      showToast(`New staff member ${payload.name} (${payload.id}) added successfully!`, 'success');
      onClose();
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 md:p-6 bg-slate-900/60 backdrop-blur-xs overflow-y-auto"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto flex flex-col max-h-[92vh] animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Modal Header (Pinned at top) */}
        <div className="shrink-0 flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-100 bg-white/95 backdrop-blur-md z-10">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {staffToEdit ? 'Edit Staff Profile & Loans' : 'Add Staff'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {staffToEdit
                ? 'Update employee details, manage active loan balance, and bank info'
                : 'Enter employee name, custom ID, designation, daily wage rate, and bank info'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            title="Close modal (Esc)"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Form */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
          <div className="overflow-y-auto flex-1 p-5 sm:p-6 space-y-5">
            {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-rose-700 text-xs font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Photo & Identity Section */}
          <div className="flex items-center gap-5 p-4 bg-slate-50 rounded-xl border border-slate-200/60">
            <div className="relative group shrink-0">
              <StaffAvatar
                name={formData.name || 'Staff Member'}
                photo={formData.photo}
                size="lg"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="absolute -bottom-1 -right-1 p-1.5 bg-emerald-600 text-white rounded-full hover:bg-emerald-700 shadow-xs transition-colors"
                title="Change Photo"
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handlePhotoUpload}
                className="hidden"
              />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingPhoto}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {uploadingPhoto ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                      <span>Uploading to Cloudinary...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload Profile Photo</span>
                    </>
                  )}
                </button>
                {formData.photo && !uploadingPhoto && (
                  <button
                    type="button"
                    onClick={() => setFormData((prev) => ({ ...prev, photo: '' }))}
                    className="px-2.5 py-1.5 text-xs text-rose-600 hover:bg-rose-50 rounded-lg transition-colors inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove</span>
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-400 mt-1">
                JPG, PNG or WEBP up to 10MB. Stored directly on Cloudinary.
              </p>

              <div className="mt-2.5 pt-2.5 border-t border-slate-200/80 flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <Fingerprint className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>Biometric Machine ID (FP / Face):</span>
                </div>
                <input
                  type="text"
                  value={formData.biometricUserId || ''}
                  onChange={(e) => setFormData({ ...formData, biometricUserId: e.target.value.trimStart() })}
                  onBlur={(e) => setFormData({ ...formData, biometricUserId: e.target.value.trim() })}
                  placeholder="e.g. 1, 2, 15 (from eSSL Machine)"
                  className="px-2.5 py-1 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:ring-2 focus:ring-emerald-500 outline-none w-52"
                />
                {staffToEdit?.machineFaceEnrolled && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                    Face Registered
                  </span>
                )}
                {staffToEdit?.machineFpEnrolled && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    FP Registered
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Core Info Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Branch Assignment */}
            {branches.length > 0 && (
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Branch Assignment <span className="text-rose-500">*</span>
                </label>
                {isSuperAdmin ? (
                  <select
                    value={formData.branchId || defaultBranchId}
                    onChange={(e) => setFormData({ ...formData, branchId: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="w-full px-3 py-2 text-sm bg-slate-100 border border-slate-200 rounded-lg text-slate-700 flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span className="font-medium">
                      {branches.find((b) => b.id === user?.branchId)?.name || 'Assigned Branch'}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Category <span className="text-rose-500">*</span>
              </label>
              <select
                required
                value={formData.category || ''}
                onChange={(e) => setFormData({ ...formData, category: e.target.value as StaffCategory | '' })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
              >
                <option value="">Select category...</option>
                <option value="Hotel">Hotel</option>
                <option value="Bakery">Bakery</option>
                <option value="Parking">Parking</option>
              </select>
            </div>

            <div className="sm:col-span-2 space-y-2">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-semibold text-slate-700">
                  Custom Shift Timings (In Time & Out Time)
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setFormData((prev) => ({
                      ...prev,
                      customTimings: [...(prev.customTimings || []), { inTime: '', outTime: '' }],
                    }))
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Shift</span>
                </button>
              </div>

              <div className="space-y-2">
                {(formData.customTimings && formData.customTimings.length > 0
                  ? formData.customTimings
                  : [{ inTime: '', outTime: '' }]
                ).map((shift, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 sm:grid-cols-[auto_1fr_1fr_auto] items-center gap-2 p-2.5 bg-slate-50 border border-slate-200/80 rounded-lg"
                  >
                    <span className="text-xs font-semibold text-slate-500 px-1">
                      Shift {idx + 1}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-semibold text-slate-500 uppercase">In:</span>
                      <input
                        type="time"
                        value={shift.inTime || ''}
                        onChange={(e) => {
                          const next = [...(formData.customTimings || [{ inTime: '', outTime: '' }])];
                          next[idx] = { ...next[idx], inTime: e.target.value };
                          setFormData({ ...formData, customTimings: next });
                        }}
                        className="w-full px-2.5 py-1.5 text-sm font-mono border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-semibold text-slate-500 uppercase">Out:</span>
                      <input
                        type="time"
                        value={shift.outTime || ''}
                        onChange={(e) => {
                          const next = [...(formData.customTimings || [{ inTime: '', outTime: '' }])];
                          next[idx] = { ...next[idx], outTime: e.target.value };
                          setFormData({ ...formData, customTimings: next });
                        }}
                        className="w-full px-2.5 py-1.5 text-sm font-mono border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const current = formData.customTimings || [];
                        if (current.length <= 1) {
                          setFormData({ ...formData, customTimings: [{ inTime: '', outTime: '' }] });
                        } else {
                          setFormData({
                            ...formData,
                            customTimings: current.filter((_, i) => i !== idx),
                          });
                        }
                      }}
                      className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors justify-self-end cursor-pointer"
                      title={
                        (formData.customTimings?.length || 0) <= 1 ? 'Clear shift timing' : 'Remove shift'
                      }
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-400">
                For a 24-hour continuous shift, set the same In &amp; Out time (e.g. 09:00 → 09:00). The employee only scans once at start and once at finish.
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold text-slate-700">
                  Staff / Emp ID <span className="text-rose-500">*</span>
                </label>
                {!staffToEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      const existingNums = staff
                        .map((s) => {
                          const m = s.id.match(/\d+/);
                          return m ? parseInt(m[0], 10) : 0;
                        })
                        .filter((n) => !isNaN(n));
                      const next = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 101;
                      setFormData((prev) => ({ ...prev, id: String(next) }));
                    }}
                    className="text-[11px] text-emerald-700 hover:text-emerald-800 font-medium"
                  >
                    Auto-number
                  </button>
                )}
              </div>
              <input
                type="text"
                required
                value={formData.id}
                onChange={(e) => setFormData({ ...formData, id: e.target.value })}
                placeholder="Enter any custom Emp ID (e.g. 101, 1, EMP-01)"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Any custom ID, number, or code is acceptable
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Full Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder="e.g. Rajesh Kumar"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Designation / Role
              </label>
              <input
                type="text"
                value={formData.designation}
                onChange={(e) => setFormData({ ...formData, designation: e.target.value })}
                placeholder="e.g. Machine Operator"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Phone / WhatsApp Number
              </label>
              <input
                type="tel"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                placeholder="+91 98765 43210"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
              />
            </div>
          </div>

          {/* Wage & Financial Parameters (Wage & OT for all) */}
          <div className="p-4 bg-emerald-50/50 rounded-xl border border-emerald-100/80 space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-800">
              Salary & Overtime Configuration
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Daily Wage (₹) <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    ₹
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={formData.wage}
                    onChange={(e) => setFormData({ ...formData, wage: Number(e.target.value) })}
                    className="w-full pl-7 pr-3 py-2 text-sm font-mono font-medium border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    OT Rate / Hour (₹)
                  </label>
                  <button
                    type="button"
                    onClick={handleAutoCalcOT}
                    className="text-[11px] font-medium text-emerald-700 hover:text-emerald-900 flex items-center gap-1"
                    title="Calculate based on standard 8-hour day"
                  >
                    <Calculator className="w-3 h-3" />
                    <span>Auto (Wage÷8)</span>
                  </button>
                </div>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    ₹
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={formData.otRate}
                    onChange={(e) => setFormData({ ...formData, otRate: Number(e.target.value) })}
                    className="w-full pl-7 pr-3 py-2 text-sm font-mono font-medium border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Active Loan Management & Automatic Monthly Repayment */}
          {staffToEdit && (
            <div className="p-4 bg-amber-50/50 rounded-2xl border border-amber-200/80 space-y-3.5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-900">
                    Staff Loan &amp; Automatic Repayment
                  </h3>
                  <p className="text-[11px] text-amber-700 mt-0.5">
                    Issue new loan or configure automatic collection from overall monthly salary
                  </p>
                </div>
                <span className="text-[10px] font-bold uppercase bg-amber-100 text-amber-800 px-2 py-0.5 rounded">
                  Edit Staff Only
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Active Loan Balance (₹)
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                      ₹
                    </span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={formData.loanStart}
                      onChange={(e) => setFormData({ ...formData, loanStart: Number(e.target.value) })}
                      className="w-full pl-7 pr-3 py-2 text-sm font-mono font-bold text-amber-950 border border-amber-300 rounded-lg bg-white focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-600"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Fast Issue Loan Presets:
                  </label>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {[1000, 2000, 5000, 10000].map((delta) => (
                      <button
                        key={delta}
                        type="button"
                        onClick={() =>
                          setFormData((prev) => ({
                            ...prev,
                            loanStart: Math.max(0, (Number(prev.loanStart) || 0) + delta),
                          }))
                        }
                        className="px-2.5 py-1 text-xs font-mono font-bold text-amber-900 bg-white hover:bg-amber-100 border border-amber-300 rounded-md transition-colors shadow-2xs"
                        title={`Add ₹${delta} to loan balance`}
                      >
                        +{delta}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setFormData((prev) => ({ ...prev, loanStart: 0 }))}
                      className="px-2 py-1 text-xs font-medium text-slate-600 hover:text-rose-700 bg-white hover:bg-rose-50 border border-slate-200 rounded-md transition-colors"
                      title="Clear loan balance"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              </div>

              {/* Automatic Repayment Collection from Monthly Salary */}
              <div className="pt-3 border-t border-amber-200/70 space-y-2.5">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={formData.autoLoanDeduct !== false}
                    onChange={(e) =>
                      setFormData({ ...formData, autoLoanDeduct: e.target.checked })
                    }
                    className="mt-0.5 rounded text-amber-600 focus:ring-amber-500 w-4 h-4 cursor-pointer"
                  />
                  <div>
                    <span className="text-xs font-bold text-amber-950 block">
                      Automatically collect repayment from overall monthly salary
                    </span>
                    <span className="text-[11px] text-amber-800/80 block mt-0.5">
                      When monthly salary is processed, this repayment is automatically deducted from overall gross earnings until fully repaid.
                    </span>
                  </div>
                </label>

                {formData.autoLoanDeduct !== false && (
                  <div className="pl-6 space-y-2 pt-1">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-slate-700">
                        Monthly Deduction Amount / Installment (₹):
                      </label>
                      <div className="flex items-center gap-1 flex-wrap">
                        <button
                          type="button"
                          onClick={() =>
                            setFormData((prev) => ({
                              ...prev,
                              monthlyLoanDeduction: Number(prev.loanStart) || 0,
                            }))
                          }
                          className="px-2 py-0.5 text-[10px] font-bold text-amber-900 bg-white hover:bg-amber-100 border border-amber-300 rounded transition-colors"
                        >
                          Full Balance
                        </button>
                        {[1000, 2000, 3000, 5000].map((amt) => (
                          <button
                            key={amt}
                            type="button"
                            onClick={() =>
                              setFormData((prev) => ({ ...prev, monthlyLoanDeduction: amt }))
                            }
                            className="px-2 py-0.5 text-[10px] font-mono font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded transition-colors"
                          >
                            ₹{amt}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="relative max-w-xs">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                        ₹
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="100"
                        value={formData.monthlyLoanDeduction || ''}
                        onChange={(e) =>
                          setFormData({
                            ...formData,
                            monthlyLoanDeduction: Number(e.target.value),
                          })
                        }
                        placeholder={
                          formData.loanStart ? `Full balance (₹${formData.loanStart})` : 'e.g. 2000'
                        }
                        className="w-full pl-7 pr-3 py-1.5 text-xs font-mono font-bold text-slate-900 border border-slate-200 rounded-lg bg-white focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-600"
                      />
                    </div>
                    <p className="text-[10px] text-slate-500">
                      Set custom installment (e.g. ₹2,000/mo), or leave blank to deduct the remaining loan balance.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Banking Credentials */}
          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Bank / Direct Disbursement Details
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Bank Name
                </label>
                <input
                  type="text"
                  value={formData.bankName}
                  onChange={(e) => setFormData({ ...formData, bankName: e.target.value })}
                  placeholder="e.g. State Bank of India"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Account Holder Name
                </label>
                <input
                  type="text"
                  value={formData.accountHolder}
                  onChange={(e) => setFormData({ ...formData, accountHolder: e.target.value })}
                  placeholder="e.g. Rajesh Kumar"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Account Number
                </label>
                <input
                  type="text"
                  value={formData.accountNumber}
                  onChange={(e) => setFormData({ ...formData, accountNumber: e.target.value })}
                  placeholder="e.g. 32098451124"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  IFSC / Branch Code
                </label>
                <input
                  type="text"
                  value={formData.ifsc}
                  onChange={(e) => setFormData({ ...formData, ifsc: e.target.value.toUpperCase() })}
                  placeholder="e.g. SBIN0004211"
                  className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
              </div>
            </div>
          </div>

          {/* Aadhaar Card Verification & Document Upload (Cloudinary) */}
          <div className="p-4 bg-sky-50/50 rounded-xl border border-sky-200/80 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-sky-700" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-sky-900">
                  Aadhaar Card & Identity Verification
                </h3>
              </div>
              <span className="text-[10px] font-semibold text-sky-700 bg-sky-100 px-2 py-0.5 rounded-full">
                Cloudinary Storage
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  12-Digit Aadhaar Number
                </label>
                <input
                  type="text"
                  maxLength={14}
                  value={formData.aadhaarNumber || ''}
                  onChange={(e) => handleAadhaarNumberChange(e.target.value)}
                  placeholder="XXXX XXXX XXXX"
                  className="w-full px-3 py-2 text-sm font-mono font-bold tracking-wider border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600"
                />
                <span className="text-[10px] text-slate-500 mt-1 block">
                  Official Indian Unique Identification (UIDAI)
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Aadhaar Card Document / Photo
                </label>
                <input
                  ref={aadhaarFileInputRef}
                  type="file"
                  accept="image/*,application/pdf"
                  onChange={handleAadhaarUpload}
                  className="hidden"
                />
                
                {formData.aadhaarCard ? (
                  <div className="flex items-center gap-3 p-2.5 bg-white border border-sky-200 rounded-lg shadow-2xs">
                    {formData.aadhaarCard.startsWith('data:application/pdf') || formData.aadhaarCard.endsWith('.pdf') ? (
                      <div className="w-12 h-12 rounded-md bg-rose-50 border border-rose-200 flex items-center justify-center shrink-0">
                        <FileText className="w-6 h-6 text-rose-600" />
                      </div>
                    ) : (
                      <img
                        src={formData.aadhaarCard}
                        alt="Aadhaar Document"
                        className="w-12 h-12 rounded-md object-cover border border-slate-200 shrink-0"
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                        <Check className="w-3.5 h-3.5" />
                        <span>Aadhaar Document Attached</span>
                      </div>
                      <a
                        href={formData.aadhaarCard}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] text-sky-600 hover:text-sky-800 underline truncate block"
                      >
                        View Full Document
                      </a>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => aadhaarFileInputRef.current?.click()}
                        disabled={uploadingAadhaar}
                        className="p-1.5 text-slate-500 hover:text-sky-600 hover:bg-sky-50 rounded transition-colors"
                        title="Replace document"
                      >
                        <Upload className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setFormData((prev) => ({ ...prev, aadhaarCard: '' }))}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-colors"
                        title="Remove document"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => aadhaarFileInputRef.current?.click()}
                    disabled={uploadingAadhaar}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2.5 border-2 border-dashed border-sky-200 hover:border-sky-400 rounded-lg bg-white/70 hover:bg-white text-xs font-semibold text-sky-700 transition-colors cursor-pointer"
                  >
                    {uploadingAadhaar ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
                        <span>Uploading to Cloudinary...</span>
                      </>
                    ) : (
                      <>
                        <Upload className="w-4 h-4 text-sky-600" />
                        <span>Upload Aadhaar Photo / Scan</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Internal Notes / Department Remarks
            </label>
            <textarea
              rows={2}
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              placeholder="e.g. Shift timings, emergency contact, machine assigned..."
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
            />
          </div>

          </div>

          {/* Modal Footer Actions (Pinned at bottom) */}
          <div className="shrink-0 px-5 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/95 backdrop-blur-md flex items-center justify-between z-10">
            {staffToEdit ? (
              <button
                type="button"
                onClick={() => {
                  if (
                    confirm(
                      `Are you sure you want to permanently delete ${staffToEdit.name} (${staffToEdit.id})? All attendance and salary history will be removed.`
                    )
                  ) {
                    deleteStaff(staffToEdit.id);
                    showToast(`Staff member ${staffToEdit.name} (${staffToEdit.id}) was deleted.`, 'info');
                    onClose();
                  }
                }}
                className="px-3.5 py-2 text-xs font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-4 h-4" />
                <span>Delete Staff Member</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 rounded-lg shadow-xs transition-colors flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                <span>{staffToEdit ? 'Save Changes' : 'Add Staff'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
