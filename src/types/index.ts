export type TransferRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface TransferRequest {
  id: string;
  staffId: string;
  staffName: string;
  fromBranchId: string;
  fromBranchName?: string;
  toBranchId: string;
  toBranchName?: string;
  reason?: string;
  requestedByUserId: string;
  requestedByUserName: string;
  requestedByUserRole: string;
  status: TransferRequestStatus;
  reviewedByUserId?: string | null;
  reviewedByUserName?: string | null;
  reviewNotes?: string;
  reviewedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AttendanceStatus = 'present' | 'half' | 'absent' | 'leave';

export interface Branch {
  id: string;
  name: string;
  code: string;
  location?: string;
  phone?: string;
  address?: string;
  status?: 'active' | 'inactive';
  isDeleted?: boolean;
  deletedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export type UserRole = 'superadmin' | 'admin';

export interface User {
  id: string;
  username: string;
  name: string;
  role: UserRole;
  branchId?: string | null;
  branchName?: string | null;
  phone?: string;
  status?: 'active' | 'inactive';
  isDeleted?: boolean;
  deletedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export type StaffCategory = 'Hotel' | 'Bakery' | 'Parking';

export interface StaffShiftTiming {
  inTime: string;
  outTime: string;
}

export interface StaffMember {
  id: string; // e.g. "EMP-001" or "ST001"
  name: string;
  branchId?: string; // Associated branch ID
  category?: StaffCategory | ''; // Work category for daily attendance timing rules
  designation: string; // e.g. "Production Supervisor", "Senior Welder", "Machine Operator"
  phone: string;
  wage: number; // Daily Wage in currency
  otRate: number; // Overtime Rate per hour
  bankName: string;
  accountHolder: string;
  accountNumber: string;
  ifsc: string;
  loanStart: number; // Starting loan balance granted
  monthlyLoanDeduction?: number; // Automatic monthly repayment collected from salary
  autoLoanDeduct?: boolean; // Whether repayment is automatically collected from overall monthly salary
  photo?: string; // Base64 data URL
  biometricUserId?: string; // Numeric User ID on eSSL / ZKTeco fingerprint/face machine
  machineFaceEnrolled?: boolean; // Face registered on eSSL / ZKTeco machine
  machineFpEnrolled?: boolean; // Fingerprint registered on eSSL / ZKTeco machine
  aadhaarNumber?: string; // 12-digit Aadhaar Card Number
  aadhaarCard?: string; // Cloudinary URL or fallback image
  notes?: string;
  joiningDate?: string;
  shiftInTime?: string; // Custom shift start time (HH:mm)
  shiftOutTime?: string; // Custom shift end time (HH:mm)
  customTimings?: StaffShiftTiming[]; // Multiple shift in/out timings
  status: 'active' | 'inactive';
}

export interface AttendanceRecord {
  id: string;
  staffId: string;
  branchId?: string;
  date: string; // YYYY-MM-DD
  status: AttendanceStatus;
  inTime?: string; // e.g. "09:00"
  outTime?: string; // e.g. "18:00"
  ot: number; // OT hours (0, 0.5, 1, 1.5, etc.)
  verificationMode?: 'manual' | 'face' | 'biometric'; // How attendance was marked
  biometricVerifyMode?: 'fingerprint' | 'face' | 'card' | 'password' | ''; // Machine verify method
  notes?: string;
}

export interface BiometricDevice {
  deviceSn: string;
  name: string;
  branchId?: string;
  ipAddress?: string;
  port: number;
  status: 'online' | 'offline' | 'unknown';
  lastSyncAt?: string;
  lastSyncCount: number;
  totalPunchesSynced: number;
  lastError?: string;
}

export interface BiometricSyncResult {
  deviceSn: string;
  received: number;
  inserted: number;
  duplicates: number;
  invalid: number;
  updatedAttendance: number;
  unmatchedUsers: string[];
  lastSyncAt?: string;
}

export type PaymentMethod = 'Bank Transfer' | 'Cash' | 'UPI' | 'Cheque' | 'Split';

export interface PaymentRecord {
  id: string;
  date: string; // Processing date YYYY-MM-DD
  month: string; // YYYY-MM
  staffId: string;
  staffName: string;
  branchId?: string;
  dailyWage: number;
  daysPresent: number; // Unit count: full = 1, half = 0.5
  otHours: number;
  otRate: number;
  otEarnings: number;
  gross: number;
  advance: number;
  loanDeduct: number;
  loanAdded?: number;
  net: number;
  status: 'Paid' | 'Pending';
  paymentMethod: PaymentMethod;
  splitCash?: number;
  splitUpi?: number;
  splitBank?: number;
  notes: string;
  timestamp: number;
}

export type LoanAdvanceType = 'advance' | 'advance_repay' | 'loan_issue' | 'loan_repay';

export interface LoanAdvanceEntry {
  id: string;
  staffId: string;
  branchId?: string;
  type: LoanAdvanceType;
  amount: number;
  date: string; // YYYY-MM-DD
  month: string; // YYYY-MM
  notes: string;
  timestamp: number;
}

export interface CompanySettings {
  companyName: string;
  tagline: string;
  address: string;
  phone: string;
  currency: string;
  currencySymbol: string;
}

export interface PayrollCalculation {
  staff: StaffMember;
  month: string;
  daysCount: number;
  halfDaysCount: number;
  effectiveDays: number;
  otHours: number;
  otRate: number;
  otEarnings: number;
  wageEarnings: number;
  lateMinutes?: number;
  lateDeduction?: number;
  gross: number;
  advanceMonth: number;
  outstandingLoan: number;
  currentLoanDeduction: number;
  netPayable: number;
  isPaid?: boolean;
  attendanceRecords: AttendanceRecord[];
}
