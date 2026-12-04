import {
  StaffMember,
  AttendanceRecord,
  PaymentRecord,
  LoanAdvanceEntry,
  CompanySettings,
  Branch,
  User,
  TransferRequest,
  FaceChallenge,
  FaceMarkResult,
} from '../types';

// Centralized API base URL pointing to local Express backend on port 5050
const DEFAULT_API_BASE = 'https://lakshmi-bhavan-attendance-backend.onrender.com/api';
// const DEFAULT_API_BASE = 'http://localhost:5050/api';
const RAW_API_BASE = (import.meta.env.VITE_API_URL as string) || DEFAULT_API_BASE;

export const API_BASE = RAW_API_BASE.replace(/\/+$/, '');

export const TOKEN_KEY = 'staffpay_pro_jwt_token';

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch (err) {
    console.warn('Failed to save auth token to localStorage', err);
  }
}

export function clearAuthToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch (err) {
    console.warn('Failed to clear auth token from localStorage', err);
  }
}

interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  count?: number;
  message?: string;
  stats?: any;
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const url = `${API_BASE}${endpoint}`;
  const token = getAuthToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {}),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let errorMsg = `HTTP Error ${response.status}`;
    try {
      const errJson = await response.json();
      if (errJson && errJson.message) errorMsg = errJson.message;
    } catch {
      // ignore
    }
    throw new Error(errorMsg);
  }

  return response.json();
}

export const api = {
  // Health
  checkHealth: async () => {
    return request<{ status: string; database: { type: string; connected: boolean; fallbackActive: boolean } }>(
      '/admin/health'
    );
  },

  // Authentication
  login: async (username: string, password: string): Promise<{ token: string; user: User; branch?: Branch | null }> => {
    const res = await request<ApiResponse<{ token: string; user: User; branch?: Branch | null }>>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    if (res.data?.token) {
      setAuthToken(res.data.token);
    }
    return res.data!;
  },

  getMe: async (): Promise<{ user: User; branch?: Branch | null }> => {
    const res = await request<ApiResponse<{ user: User; branch?: Branch | null }>>('/auth/me');
    return res.data!;
  },

  // Branches
  getBranches: async (params?: { includeDeleted?: boolean; deletedOnly?: boolean; forTransfer?: boolean }): Promise<Branch[]> => {
    const query = new URLSearchParams();
    if (params?.includeDeleted) query.set('includeDeleted', 'true');
    if (params?.deletedOnly) query.set('deletedOnly', 'true');
    if (params?.forTransfer) query.set('forTransfer', 'true');
    const qs = query.toString() ? `?${query.toString()}` : '';
    const res = await request<ApiResponse<Branch[]>>(`/branches${qs}`);
    return res.data || [];
  },

  createBranch: async (branch: Partial<Branch> & {
    username?: string;
    password?: string;
    pin?: string;
    managerName?: string;
  }): Promise<Branch> => {
    const res = await request<ApiResponse<Branch>>('/branches', {
      method: 'POST',
      body: JSON.stringify(branch),
    });
    return res.data!;
  },

  updateBranch: async (id: string, branch: Partial<Branch> & {
    username?: string;
    password?: string;
    pin?: string;
    managerName?: string;
  }): Promise<Branch> => {
    const res = await request<ApiResponse<Branch>>(`/branches/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(branch),
    });
    return res.data!;
  },

  deleteBranch: async (id: string, options?: { permanent?: boolean }): Promise<void> => {
    const qs = options?.permanent ? '?permanent=true' : '';
    await request<ApiResponse>(`/branches/${encodeURIComponent(id)}${qs}`, {
      method: 'DELETE',
    });
  },

  restoreBranch: async (id: string): Promise<Branch> => {
    const res = await request<ApiResponse<Branch>>(`/branches/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
    });
    return res.data!;
  },

  // Users (Branch Admins / Super Admins)
  getUsers: async (params?: { includeDeleted?: boolean; deletedOnly?: boolean; branchId?: string }): Promise<User[]> => {
    const query = new URLSearchParams();
    if (params?.includeDeleted) query.set('includeDeleted', 'true');
    if (params?.deletedOnly) query.set('deletedOnly', 'true');
    if (params?.branchId && params.branchId !== 'all') query.set('branchId', params.branchId);
    const qs = query.toString() ? `?${query.toString()}` : '';
    const res = await request<ApiResponse<User[]>>(`/users${qs}`);
    return res.data || [];
  },

  createUser: async (userData: {
    username: string;
    password: string;
    name: string;
    role?: 'superadmin' | 'admin';
    branchId?: string | null;
    phone?: string;
  }): Promise<User> => {
    const res = await request<ApiResponse<User>>('/users', {
      method: 'POST',
      body: JSON.stringify(userData),
    });
    return res.data!;
  },

  updateUser: async (id: string, userData: Partial<User> & { password?: string }): Promise<User> => {
    const res = await request<ApiResponse<User>>(`/users/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(userData),
    });
    return res.data!;
  },

  deleteUser: async (id: string, options?: { permanent?: boolean }): Promise<void> => {
    const qs = options?.permanent ? '?permanent=true' : '';
    await request<ApiResponse>(`/users/${encodeURIComponent(id)}${qs}`, {
      method: 'DELETE',
    });
  },

  restoreUser: async (id: string): Promise<User> => {
    const res = await request<ApiResponse<User>>(`/users/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
    });
    return res.data!;
  },

  // Staff
  getStaff: async (params?: { branchId?: string }): Promise<StaffMember[]> => {
    const query = new URLSearchParams();
    if (params?.branchId && params.branchId !== 'all') {
      query.set('branchId', params.branchId);
    }
    const queryString = query.toString() ? `?${query.toString()}` : '';
    const res = await request<ApiResponse<StaffMember[]>>(`/staff${queryString}`);
    return res.data || [];
  },

  createStaff: async (staff: StaffMember): Promise<StaffMember> => {
    const res = await request<ApiResponse<StaffMember>>('/staff', {
      method: 'POST',
      body: JSON.stringify(staff),
    });
    return res.data!;
  },

  updateStaff: async (id: string, staff: Partial<StaffMember>): Promise<StaffMember> => {
    const res = await request<ApiResponse<StaffMember>>(`/staff/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(staff),
    });
    return res.data!;
  },

  deleteStaff: async (id: string): Promise<void> => {
    await request<ApiResponse>(`/staff/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getFaceChallenge: async (branchId?: string): Promise<FaceChallenge> => {
    const query = new URLSearchParams();
    if (branchId && branchId !== 'all') query.set('branchId', branchId);
    const qs = query.toString() ? `?${query.toString()}` : '';
    const res = await request<ApiResponse<FaceChallenge>>(`/staff/face-challenge${qs}`);
    return res.data!;
  },

  enrollStaffFace: async (
    id: string,
    images: string[]
  ): Promise<{
    id: string;
    name?: string;
    branchId?: string;
    faceEnrolled: boolean;
    faceEnrollmentStatus?: 'enrolled';
    faceModelName?: string;
    faceModelVersion?: string;
    templateCount?: number;
  }> => {
    const res = await request<
      ApiResponse<{
        id: string;
        name?: string;
        branchId?: string;
        faceEnrolled: boolean;
        faceEnrollmentStatus?: 'enrolled';
        faceModelName?: string;
        faceModelVersion?: string;
        templateCount?: number;
      }>
    >(`/staff/${encodeURIComponent(id)}/enroll-face`, {
      method: 'POST',
      body: JSON.stringify({ images }),
    });
    return res.data!;
  },

  deleteStaffFace: async (id: string): Promise<{ id: string; faceEnrolled: boolean }> => {
    const res = await request<ApiResponse<{ id: string; faceEnrolled: boolean }>>(
      `/staff/${encodeURIComponent(id)}/enroll-face`,
      {
        method: 'DELETE',
      }
    );
    return res.data!;
  },

  // Branch Transfer Requests
  getTransferRequests: async (params?: { status?: string; branchId?: string }): Promise<TransferRequest[]> => {
    try {
      const query = new URLSearchParams();
      if (params?.status) query.set('status', params.status);
      if (params?.branchId) query.set('branchId', params.branchId);
      const qs = query.toString() ? `?${query.toString()}` : '';
      const res = await request<ApiResponse<TransferRequest[]>>(`/transfers${qs}`);
      return res.data || [];
    } catch (err: any) {
      console.warn('api.getTransferRequests unavailable or not supported:', err?.message || err);
      return [];
    }
  },

  createTransferRequest: async (data: {
    staffId: string;
    toBranchId: string;
    reason?: string;
    autoApprove?: boolean;
  }): Promise<{ message: string; data: TransferRequest }> => {
    return request<ApiResponse<TransferRequest>>('/transfers', {
      method: 'POST',
      body: JSON.stringify(data),
    }) as any;
  },

  respondToTransferRequest: async (
    id: string,
    action: 'approve' | 'reject' | 'cancel',
    reviewNotes?: string
  ): Promise<{ message: string; data: TransferRequest }> => {
    return request<ApiResponse<TransferRequest>>(`/transfers/${encodeURIComponent(id)}/respond`, {
      method: 'PUT',
      body: JSON.stringify({ action, reviewNotes }),
    }) as any;
  },

  // Attendance
  getAttendance: async (params?: { date?: string; month?: string; staffId?: string }): Promise<AttendanceRecord[]> => {
    const query = new URLSearchParams();
    if (params?.date) query.set('date', params.date);
    if (params?.month) query.set('month', params.month);
    if (params?.staffId) query.set('staffId', params.staffId);

    const queryString = query.toString() ? `?${query.toString()}` : '';
    const res = await request<ApiResponse<AttendanceRecord[]>>(`/attendance${queryString}`);
    return res.data || [];
  },

  saveAttendanceRecord: async (record: Omit<AttendanceRecord, 'id'> & { id?: string }): Promise<AttendanceRecord> => {
    const res = await request<ApiResponse<AttendanceRecord>>('/attendance/record', {
      method: 'POST',
      body: JSON.stringify(record),
    });
    return res.data!;
  },

  saveBulkAttendance: async (records: Omit<AttendanceRecord, 'id'>[]): Promise<AttendanceRecord[]> => {
    const res = await request<ApiResponse<AttendanceRecord[]>>('/attendance/bulk', {
      method: 'POST',
      body: JSON.stringify({ records }),
    });
    return res.data || [];
  },

  replaceDateAttendance: async (date: string, records: AttendanceRecord[]): Promise<AttendanceRecord[]> => {
    const res = await request<ApiResponse<AttendanceRecord[]>>('/attendance/replace-date', {
      method: 'POST',
      body: JSON.stringify({ date, records }),
    });
    return res.data || [];
  },

  markAllPresent: async (date: string, staffList: StaffMember[]): Promise<AttendanceRecord[]> => {
    const res = await request<ApiResponse<AttendanceRecord[]>>('/attendance/mark-all-present', {
      method: 'POST',
      body: JSON.stringify({ date, staffList }),
    });
    return res.data || [];
  },

  deleteAttendance: async (staffId: string, date: string): Promise<void> => {
    const query = new URLSearchParams({ staffId, date });
    await request<ApiResponse>(`/attendance?${query.toString()}`, {
      method: 'DELETE',
    });
  },

  verifyFaceAttendance: async (params: {
    imageBase64: string;
    branchId?: string;
    action?: 'auto' | 'check-in' | 'check-out';
    overrideStatus?: boolean;
    challengeNonce: string;
    challengeVerified: boolean;
  }): Promise<FaceMarkResult> => {
    const token = getAuthToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await fetch(`${API_BASE}/attendance/face-verify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        imageBase64: params.imageBase64,
        branchId: params.branchId || 'all',
        action: params.action || 'auto',
        overrideStatus: Boolean(params.overrideStatus),
        challengeNonce: params.challengeNonce,
        challengeVerified: Boolean(params.challengeVerified),
      }),
    });

    const data: FaceMarkResult = await response.json().catch(() => ({
      success: false,
      matched: false,
      message: `HTTP Error ${response.status}`,
    }));

    // Preserve structured conflict (409), duplicate debounce (400), and unmatched notices
    if (response.status === 409 || response.status === 400) {
      return data;
    }

    if (!response.ok) {
      throw new Error(data.message || `HTTP Error ${response.status}`);
    }

    return data;
  },

  // Loans & Advances
  getLoanAdvances: async (params?: { staffId?: string; month?: string; type?: string }): Promise<LoanAdvanceEntry[]> => {
    const query = new URLSearchParams();
    if (params?.staffId) query.set('staffId', params.staffId);
    if (params?.month) query.set('month', params.month);
    if (params?.type) query.set('type', params.type);

    const queryString = query.toString() ? `?${query.toString()}` : '';
    const res = await request<ApiResponse<LoanAdvanceEntry[]>>(`/loans-advances${queryString}`);
    return res.data || [];
  },

  createLoanAdvance: async (entry: Omit<LoanAdvanceEntry, 'id' | 'timestamp'> & { id?: string; timestamp?: number }): Promise<LoanAdvanceEntry> => {
    const res = await request<ApiResponse<LoanAdvanceEntry>>('/loans-advances', {
      method: 'POST',
      body: JSON.stringify(entry),
    });
    return res.data!;
  },

  deleteLoanAdvance: async (id: string): Promise<void> => {
    await request<ApiResponse>(`/loans-advances/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Payments / Salary Slips
  getPayments: async (params?: { staffId?: string; month?: string }): Promise<PaymentRecord[]> => {
    const query = new URLSearchParams();
    if (params?.staffId) query.set('staffId', params.staffId);
    if (params?.month) query.set('month', params.month);

    const queryString = query.toString() ? `?${query.toString()}` : '';
    const res = await request<ApiResponse<PaymentRecord[]>>(`/payments${queryString}`);
    return res.data || [];
  },

  recordPayment: async (payment: Omit<PaymentRecord, 'id' | 'timestamp'> & { id?: string; timestamp?: number }): Promise<PaymentRecord> => {
    const res = await request<ApiResponse<PaymentRecord>>('/payments', {
      method: 'POST',
      body: JSON.stringify(payment),
    });
    return res.data!;
  },

  deletePayment: async (id: string): Promise<void> => {
    await request<ApiResponse>(`/payments/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Settings
  getSettings: async (): Promise<CompanySettings> => {
    const res = await request<ApiResponse<CompanySettings>>('/settings');
    return res.data!;
  },

  updateSettings: async (settings: Partial<CompanySettings>): Promise<CompanySettings> => {
    const res = await request<ApiResponse<CompanySettings>>('/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
    return res.data!;
  },

  // Backup & Restore
  exportBackup: async () => {
    return request<ApiResponse>('/admin/export');
  },
  exportDatabase: async () => {
    return request<ApiResponse>('/admin/export');
  },

  importBackup: async (data: any) => {
    return request<ApiResponse>('/admin/import', {
      method: 'POST',
      body: JSON.stringify({ data }),
    });
  },
  importDatabase: async (data: any) => {
    return request<ApiResponse>('/admin/import', {
      method: 'POST',
      body: JSON.stringify({ data }),
    });
  },

  resetAllData: async () => {
    return request<ApiResponse>('/admin/reset', {
      method: 'POST',
    });
  },

  // Upload to Cloudinary (or fallback)
  uploadImage: async (file: File | Blob | string): Promise<{ url: string; success: boolean }> => {
    const token = getAuthToken();
    const headers: Record<string, string> = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    if (typeof file === 'string') {
      // Base64 or Data URI
      const res = await fetch(`${API_BASE}/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify({ image: file }),
      });
      if (!res.ok) {
        throw new Error(`Upload failed with status ${res.status}`);
      }
      return res.json();
    } else {
      // Multipart FormData
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(`${API_BASE}/upload`, {
        method: 'POST',
        headers, // fetch will automatically set multipart/form-data boundary
        body: formData,
      });
      if (!res.ok) {
        throw new Error(`Upload failed with status ${res.status}`);
      }
      return res.json();
    }
  },
};
