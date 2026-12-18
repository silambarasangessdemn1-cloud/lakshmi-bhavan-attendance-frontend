import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Calendar,
  Clock,
  Wallet,
  TrendingUp,
  Receipt,
  User,
  Building2,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Printer,
  Sparkles,
  ArrowDownRight,
  ShieldCheck,
  Check,
  Pencil,
  Trash2,
  Undo2,
  Split,
  QrCode,
  Banknote,
  Landmark,
} from 'lucide-react';
import { StaffMember, AttendanceRecord, PaymentMethod } from '../types';
import { useStaff } from '../context/StaffContext';
import { StaffAvatar } from './StaffAvatar';
import logoImg from '../assets/logo.jpg';
import {
  formatCurrency,
  formatMonthName,
  formatDatePretty,
  getTodayDateString,
} from '../utils/formatters';
import {
  computeDayTimingAndDeduction,
  formatDurationShort,
  getStaffShifts,
} from '../utils/attendanceTiming';

interface StaffLedgerSheetProps {
  staff: StaffMember;
  month: string; // YYYY-MM
  loanAdvanceCard?: React.ReactNode;
}

interface PendingMonthSummary {
  month: string;
  daysPresent: number;
  halfDays: number;
  effectiveDays: number;
  otHours: number;
  otEarnings: number;
  gross: number;
  advance: number;
  loanDeduct: number;
  net: number;
}

export const StaffLedgerSheet: React.FC<StaffLedgerSheetProps> = ({
  staff,
  month,
  loanAdvanceCard,
}) => {
  const {
    attendance,
    getAttendanceForStaffAndMonth,
    getStaffLoanAdvanceEntries,
    getStaffLoanBalance,
    calculateStaffPayroll,
    payments,
    recordPayment,
    deletePayment,
    showToast,
    settings,
  } = useStaff();

  const [yearStr, monthStr] = month.split('-');
  const year = Number(yearStr);
  const monthNum = Number(monthStr);
  const daysInMonth = new Date(year, monthNum, 0).getDate();
  const daysArray = Array.from({ length: daysInMonth }, (_, i) => i + 1);

  const monthAttendance = getAttendanceForStaffAndMonth(staff.id, month);
  const staffShifts = useMemo(() => getStaffShifts(staff), [staff]);
  const arrivalTotals = useMemo(() => {
    let earlyDays = 0;
    let totalEarlyMinutes = 0;
    let lateDays = 0;
    let totalLateMinutes = 0;
    let totalLateDeduction = 0;

    for (const att of monthAttendance) {
      const timing = computeDayTimingAndDeduction(att, staff, staffShifts);
      if (!timing.variance) continue;
      if (timing.variance.type === 'early') {
        earlyDays++;
        totalEarlyMinutes += timing.variance.minutes;
      } else if (timing.variance.type === 'late') {
        lateDays++;
        totalLateMinutes += timing.variance.minutes;
        totalLateDeduction += timing.lateDeduction;
      }
    }
    return { earlyDays, totalEarlyMinutes, lateDays, totalLateMinutes, totalLateDeduction };
  }, [monthAttendance, staff, staffShifts]);
  const loanAdvanceEntries = getStaffLoanAdvanceEntries(staff.id).filter(
    (e) => e.month === month
  );

  const advanceEntries = loanAdvanceEntries.filter((e) => e.type === 'advance');
  const advanceRepayEntries = loanAdvanceEntries.filter((e) => e.type === 'advance_repay');
  const totalAdvances = Math.max(
    0,
    advanceEntries.reduce((sum, e) => sum + (e.amount || 0), 0) -
    advanceRepayEntries.reduce((sum, e) => sum + (e.amount || 0), 0)
  );

  const loanRepayEntries = loanAdvanceEntries.filter((e) => e.type === 'loan_repay');
  const directLoanRepayMonth = loanRepayEntries.reduce((sum, e) => sum + (e.amount || 0), 0);

  const activeLoanBal = getStaffLoanBalance(staff.id);

  // Settlement Form State
  const existingPayment = payments.find(
    (p) => p.staffId === staff.id && p.month === month && p.status !== 'Pending'
  );

  const payroll = calculateStaffPayroll(staff.id, month);
  const grossSalary = payroll ? payroll.gross : 0;
  const currentLoanDeduction = payroll ? payroll.currentLoanDeduction : 0;
  // If already paid for this month, pending net payable is 0; otherwise gross - advances - loan deductions
  const netPayablePending = existingPayment
    ? 0
    : payroll
    ? payroll.netPayable
    : Math.max(0, grossSalary - totalAdvances - currentLoanDeduction);
  const settlementNetAmount = existingPayment
    ? existingPayment.net
    : Math.max(0, grossSalary - totalAdvances - currentLoanDeduction);

  const priorLoanBal = existingPayment ? activeLoanBal : activeLoanBal + directLoanRepayMonth;
  const remainingLoanAfterDeduct = Math.max(0, priorLoanBal - currentLoanDeduction);

  // Detect all past unpaid months (< currently viewed month) for this staff member
  const allStaffLoanEntries = getStaffLoanAdvanceEntries(staff.id);
  const pendingPastMonths: PendingMonthSummary[] = useMemo(() => {
    const candidateMonths = new Set<string>();
    attendance.forEach((a) => {
      if (a.staffId === staff.id && a.date && a.date.length >= 7) {
        const m = a.date.slice(0, 7);
        if (m < month) candidateMonths.add(m);
      }
    });
    allStaffLoanEntries.forEach((e) => {
      const m = e.month || (e.date ? e.date.slice(0, 7) : '');
      if (m && m < month) candidateMonths.add(m);
    });
    payments.forEach((p) => {
      if (p.staffId === staff.id && p.status === 'Pending' && p.month < month) {
        candidateMonths.add(p.month);
      }
    });

    const unpaidSorted = Array.from(candidateMonths)
      .filter((m) => /^\d{4}-\d{2}$/.test(m))
      .filter((m) => !payments.some((p) => p.staffId === staff.id && p.month === m && p.status !== 'Pending'))
      .sort((a, b) => a.localeCompare(b));

    if (unpaidSorted.length === 0) return [];

    const directRepayInUnpaidPast = unpaidSorted.reduce((acc, m) => {
      const mRepay = allStaffLoanEntries
        .filter((l) => l.type === 'loan_repay' && (l.month === m || l.date?.startsWith(m)))
        .reduce((s, l) => s + (Number(l.amount) || 0), 0);
      return acc + mRepay;
    }, 0);

    let remainingLoanPool = activeLoanBal + directRepayInUnpaidPast;
    const otRate = Number(staff.otRate) || 0;
    const dailyWage = Number(staff.wage) || 0;
    const results: PendingMonthSummary[] = [];

    for (const m of unpaidSorted) {
      const recs = attendance.filter((a) => a.staffId === staff.id && a.date.startsWith(m));
      let dPresent = 0;
      let dHalf = 0;
      let mOtHours = 0;
      let mLateDeduct = 0;
      recs.forEach((r) => {
        if (r.status === 'present') dPresent += 1;
        else if (r.status === 'half') dHalf += 1;
        mOtHours += Number(r.ot) || 0;
        mLateDeduct += computeDayTimingAndDeduction(r, staff, staffShifts).lateDeduction;
      });

      const effectiveDays = dPresent + dHalf * 0.5;
      const wageEarnings = effectiveDays * dailyWage;
      const otEarnings = mOtHours * otRate;
      const gross = Math.max(0, wageEarnings + otEarnings - mLateDeduct);

      if (gross <= 0) continue;

      const advIssued = allStaffLoanEntries
        .filter((l) => l.type === 'advance' && l.month === m)
        .reduce((s, l) => s + (Number(l.amount) || 0), 0);
      const advRepaid = allStaffLoanEntries
        .filter((l) => l.type === 'advance_repay' && l.month === m)
        .reduce((s, l) => s + (Number(l.amount) || 0), 0);
      const advance = Math.max(0, advIssued - advRepaid);

      const directLoanRepay = allStaffLoanEntries
        .filter((l) => l.type === 'loan_repay' && (l.month === m || l.date?.startsWith(m)))
        .reduce((s, l) => s + (Number(l.amount) || 0), 0);

      const availableEarnings = Math.max(0, gross - advance);
      let loanDeduct = 0;

      if (remainingLoanPool > 0) {
        let targetDeduct = directLoanRepay;
        if (staff.autoLoanDeduct !== false) {
          const targetEmi =
            staff.monthlyLoanDeduction && staff.monthlyLoanDeduction > 0
              ? staff.monthlyLoanDeduction
              : remainingLoanPool;
          targetDeduct = Math.max(directLoanRepay, Math.min(targetEmi, remainingLoanPool));
        }
        loanDeduct = Math.min(targetDeduct, remainingLoanPool, availableEarnings);
      }

      const net = Math.max(0, gross - advance - loanDeduct);
      if (net > 0) {
        remainingLoanPool = Math.max(0, remainingLoanPool - loanDeduct);
        results.push({
          month: m,
          daysPresent: dPresent,
          halfDays: dHalf,
          effectiveDays,
          otHours: mOtHours,
          otEarnings,
          gross,
          advance,
          loanDeduct,
          net,
        });
      }
    }

    return results;
  }, [
    attendance,
    allStaffLoanEntries,
    payments,
    staff.id,
    staff.wage,
    staff.otRate,
    staff.autoLoanDeduct,
    staff.monthlyLoanDeduction,
    activeLoanBal,
    month,
  ]);

  const totalPastPendingAmount = pendingPastMonths.reduce((sum, item) => sum + item.net, 0);

  // Compute attendance summary counts for the viewed month
  let presentDays = 0;
  let halfDays = 0;
  let absentDays = 0;
  let leaveDays = 0;
  let totalOtHours = 0;

  monthAttendance.forEach((att) => {
    if (att.status === 'present') presentDays += 1;
    else if (att.status === 'half') halfDays += 1;
    else if (att.status === 'absent') absentDays += 1;
    else if (att.status === 'leave') leaveDays += 1;
    totalOtHours += Number(att.ot) || 0;
  });

  const effectiveWorkDays = presentDays + halfDays * 0.5;

  const [isEditing, setIsEditing] = useState(false);
  const [settlementTarget, setSettlementTarget] = useState<string>(month);
  const settlementFormRef = useRef<HTMLDivElement | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>(
    existingPayment?.paymentMethod || 'Cash'
  );
  const [splitCash, setSplitCash] = useState<number>(existingPayment?.splitCash || 0);
  const [splitUpi, setSplitUpi] = useState<number>(existingPayment?.splitUpi || 0);
  const [paymentDate, setPaymentDate] = useState<string>(
    existingPayment?.date || getTodayDateString()
  );
  const [paymentNotes, setPaymentNotes] = useState<string>(
    existingPayment?.notes || ''
  );
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Resolve the active settlement target safely across month changes or cleared pending months
  const resolvedTarget = useMemo(() => {
    if (isEditing && existingPayment) return month;
    if (settlementTarget === 'all_past' && pendingPastMonths.length > 0) return 'all_past';
    if (
      settlementTarget === 'all_pending' &&
      pendingPastMonths.length > 0 &&
      !existingPayment &&
      netPayablePending > 0
    ) {
      return 'all_pending';
    }
    if (pendingPastMonths.some((p) => p.month === settlementTarget)) {
      return settlementTarget;
    }
    if (!existingPayment && (netPayablePending > 0 || pendingPastMonths.length === 0)) {
      return month;
    }
    if (pendingPastMonths.length > 0) {
      return pendingPastMonths[0].month;
    }
    return month;
  }, [
    isEditing,
    existingPayment,
    settlementTarget,
    pendingPastMonths,
    netPayablePending,
    month,
  ]);

  const currentMonthSummary: PendingMonthSummary = {
    month,
    daysPresent: presentDays,
    halfDays,
    effectiveDays: payroll ? payroll.effectiveDays : effectiveWorkDays,
    otHours: payroll ? payroll.otHours : totalOtHours,
    otEarnings: payroll ? payroll.otEarnings : totalOtHours * (Number(staff.otRate) || 0),
    gross: grossSalary,
    advance: totalAdvances,
    loanDeduct: currentLoanDeduction,
    net: settlementNetAmount,
  };

  // Build list of monthly settlements that will be submitted for the active target
  const targetItemsToPay: PendingMonthSummary[] = useMemo(() => {
    if (resolvedTarget === 'all_past') {
      return pendingPastMonths;
    }
    if (resolvedTarget === 'all_pending') {
      // Prevent combined loan deduction across past + current months from exceeding remaining loan pool
      const totalPastLoan = pendingPastMonths.reduce((s, p) => s + p.loanDeduct, 0);
      const directRepayPast = pendingPastMonths.reduce((acc, p) => {
        const r = allStaffLoanEntries
          .filter((l) => l.type === 'loan_repay' && (l.month === p.month || l.date?.startsWith(p.month)))
          .reduce((s, l) => s + (Number(l.amount) || 0), 0);
        return acc + r;
      }, 0);
      const netExtraLoanFromPast = Math.max(0, totalPastLoan - directRepayPast);
      const remainingLoanForCurrent = Math.max(0, priorLoanBal - netExtraLoanFromPast);
      const cappedCurrentLoan = Math.min(currentMonthSummary.loanDeduct, remainingLoanForCurrent);
      const adjustedCurrentNet = Math.max(
        0,
        currentMonthSummary.gross - currentMonthSummary.advance - cappedCurrentLoan
      );
      return [
        ...pendingPastMonths,
        {
          ...currentMonthSummary,
          loanDeduct: cappedCurrentLoan,
          net: adjustedCurrentNet,
        },
      ];
    }
    const pastMatch = pendingPastMonths.find((p) => p.month === resolvedTarget);
    if (pastMatch) return [pastMatch];
    return [currentMonthSummary];
  }, [
    resolvedTarget,
    pendingPastMonths,
    allStaffLoanEntries,
    priorLoanBal,
    currentMonthSummary.month,
    currentMonthSummary.daysPresent,
    currentMonthSummary.halfDays,
    currentMonthSummary.effectiveDays,
    currentMonthSummary.otHours,
    currentMonthSummary.otEarnings,
    currentMonthSummary.gross,
    currentMonthSummary.advance,
    currentMonthSummary.loanDeduct,
    currentMonthSummary.net,
  ]);

  const activeSettlementNet = targetItemsToPay.reduce((sum, item) => sum + item.net, 0);
  const showSettlementForm =
    !existingPayment || isEditing || pendingPastMonths.length > 0;

  useEffect(() => {
    setSettlementTarget(month);
    setIsEditing(false);
  }, [staff.id, month]);

  useEffect(() => {
    if (isEditing && existingPayment) {
      setSelectedMethod(existingPayment.paymentMethod || 'Cash');
      setSplitCash(existingPayment.splitCash || 0);
      setSplitUpi(existingPayment.splitUpi || 0);
      setPaymentDate(existingPayment.date || getTodayDateString());
      setPaymentNotes(existingPayment.notes || '');
    } else if (!existingPayment && resolvedTarget === month) {
      setSelectedMethod('Cash');
      setSplitCash(0);
      setSplitUpi(0);
      setPaymentDate(getTodayDateString());
      setPaymentNotes('');
    }
  }, [existingPayment?.id, existingPayment?.date, existingPayment?.paymentMethod, isEditing, month]);

  // Keep split breakdown aligned whenever the active settlement target or amount changes
  useEffect(() => {
    if (isEditing && existingPayment) return;
    setPaymentNotes('');
    if (selectedMethod === 'Split') {
      const halfCash = Math.round(activeSettlementNet / 2);
      setSplitCash(halfCash);
      setSplitUpi(Math.max(0, activeSettlementNet - halfCash));
    } else {
      setSplitCash(0);
      setSplitUpi(0);
    }
  }, [resolvedTarget, activeSettlementNet, isEditing, existingPayment?.id]);

  return (
    <div className="bg-white text-slate-800 rounded-2xl border border-slate-200/80 shadow-xs p-5 sm:p-7 space-y-6 w-full mx-auto font-sans">
      {/* ─────────────────────────────────────────────────────────────
          1. EXECUTIVE DOCUMENT HEADER
      ───────────────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-5 border-b border-slate-200 gap-4">
        <div className="flex items-center gap-3.5">
          <img
            src={logoImg}
            alt="MSS Shree Lakshmi Bhavan Logo"
            className="w-12 h-12 rounded-full object-cover ring-2 ring-emerald-600/30 shadow-xs shrink-0"
          />
          <div>
            <h2 className="text-lg font-black tracking-tight text-slate-900">
              {settings.companyName
                ? settings.companyName.includes('MSS')
                  ? settings.companyName
                  : `MSS ${settings.companyName}`
                : 'MSS Shree Lakshmi Bhavan'}
            </h2>
            <p className="text-xs text-slate-500 font-medium">
              Monthly Staff Attendance &amp; Salary Ledger · <span className="font-semibold text-emerald-700">{formatMonthName(month)}</span>
            </p>
          </div>
        </div>
        <div className="text-left sm:text-right shrink-0">
          <span className="inline-block bg-slate-900 text-white font-mono text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-md">
            OFFICIAL STATEMENT
          </span>
          <p className="text-[11px] text-slate-400 mt-1">Generated: {formatDatePretty(getTodayDateString())}</p>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          2. STAFF IDENTITY STRIP (EXECUTIVE PASSPORT BADGE)
      ───────────────────────────────────────────────────────────── */}
      <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-slate-950 via-slate-900 to-indigo-950 text-white border border-slate-800 shadow-md flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <StaffAvatar name={staff.name} photo={staff.photo} size="lg" className="border-2 border-emerald-400/30 shadow-md" />
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-extrabold text-base text-white tracking-tight">{staff.name}</span>
              <span className="text-xs font-mono font-bold bg-white/10 text-emerald-300 px-2.5 py-0.5 rounded-md border border-emerald-500/20 shadow-2xs">
                {staff.id}
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 px-2.5 py-0.5 rounded-full border border-emerald-400/30 inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>{staff.status === 'inactive' ? 'Inactive' : 'Active Staff'}</span>
              </span>
            </div>
            <div className="text-xs text-slate-300 flex items-center gap-2 mt-1">
              <span className="font-medium">{staff.designation || 'Staff Member'}</span>
              {staff.phone && (
                <>
                  <span className="text-slate-500">·</span>
                  <span className="font-mono text-slate-400">{staff.phone}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Wage Structure Badges */}
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <div className="px-3.5 py-1.5 rounded-xl bg-white/10 backdrop-blur-xs border border-white/10 shadow-2xs">
            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
              Daily Wage
            </span>
            <span className="font-mono font-bold text-white text-xs">
              {formatCurrency(staff.wage)} <span className="text-slate-400 font-normal text-[10px]">/ day</span>
            </span>
          </div>

          <div className="px-3.5 py-1.5 rounded-xl bg-white/10 backdrop-blur-xs border border-white/10 shadow-2xs">
            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
              Overtime Rate
            </span>
            <span className="font-mono font-bold text-violet-300 text-xs">
              {formatCurrency(staff.otRate || 0)} <span className="text-slate-400 font-normal text-[10px]">/ hr</span>
            </span>
          </div>

          {activeLoanBal > 0 && (
            <div className="px-3.5 py-1.5 rounded-xl bg-amber-500/20 backdrop-blur-xs border border-amber-500/30 shadow-2xs">
              <span className="text-[10px] text-amber-300 font-bold uppercase tracking-wider block">
                Outstanding Loan
              </span>
              <span className="font-mono font-bold text-amber-200 text-xs">
                {formatCurrency(activeLoanBal)}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          3. EXECUTIVE FINANCIAL & ATTENDANCE SUMMARY CARDS
      ───────────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* Card 1: Gross Salary Earned */}
        <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-emerald-50/90 via-teal-50/30 to-white border border-emerald-200/80 shadow-2xs flex flex-col justify-between hover:shadow-xs transition-shadow">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
              Gross Wages Earned
            </span>
            <div className="p-1.5 rounded-lg bg-emerald-100/80 text-emerald-700">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3">
            <span className="text-2xl font-black font-mono text-emerald-950 tracking-tight">
              {formatCurrency(grossSalary)}
            </span>
            <p className="text-[11px] text-emerald-700 font-medium mt-1">
              {effectiveWorkDays} days worked + {totalOtHours}h OT
              {arrivalTotals.totalLateDeduction > 0 && (
                <span className="text-rose-600 font-semibold">
                  {' '}
                  − {formatCurrency(arrivalTotals.totalLateDeduction)} late
                </span>
              )}
            </p>
          </div>
        </div>

        {/* Card 2: Mid-Month Advances (Debit) */}
        <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-rose-50/90 via-red-50/30 to-white border border-rose-200/80 shadow-2xs flex flex-col justify-between hover:shadow-xs transition-shadow">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-rose-800 flex items-center gap-1.5">
              <span>Salary Advances</span>
              <span className="text-[9px] px-1.5 py-0.2 rounded bg-rose-100 text-rose-700 font-extrabold uppercase">Debit</span>
            </span>
            <div className="p-1.5 rounded-lg bg-rose-100/80 text-rose-700">
              <Wallet className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3">
            <span className="text-2xl font-black font-mono text-rose-950 tracking-tight">
              -{formatCurrency(totalAdvances)}
            </span>
            <p className="text-[11px] text-rose-700 font-medium mt-1">
              {advanceEntries.length} cash debits deducted
            </p>
          </div>
        </div>

        {/* Card 3: Days Breakdown */}
        <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-slate-50/90 via-sky-50/20 to-white border border-slate-200/80 shadow-2xs flex flex-col justify-between hover:shadow-xs transition-shadow">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Attendance Breakdown
            </span>
            <div className="p-1.5 rounded-lg bg-slate-100 text-slate-600">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs font-semibold">
            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px]">
              {presentDays} Present
            </span>
            {halfDays > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px]">
                {halfDays} Half
              </span>
            )}
            <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200 text-[11px]">
              {absentDays} Absent
            </span>
            {arrivalTotals.earlyDays > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200 text-[11px]">
                {arrivalTotals.earlyDays} Early ({formatDurationShort(arrivalTotals.totalEarlyMinutes)})
              </span>
            )}
            {arrivalTotals.lateDays > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-orange-50 text-orange-800 border border-orange-200 text-[11px]">
                {arrivalTotals.lateDays} Late ({formatDurationShort(arrivalTotals.totalLateMinutes)})
              </span>
            )}
          </div>
        </div>

        {/* Card 4: Net Payable */}
        <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 text-white shadow-md shadow-slate-950/20 border border-slate-800 flex flex-col justify-between hover:border-slate-700 transition-colors">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-400 bg-emerald-500/20 border border-emerald-500/30 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
              Net Payable
            </span>
            <Receipt className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="mt-3">
            <span className="text-2xl sm:text-3xl font-black font-mono text-emerald-400 tracking-tight">
              {formatCurrency(netPayablePending)}
            </span>
            <p className="text-[11px] text-slate-400 mt-1">
              {existingPayment ? (
                <span className="text-emerald-400 font-semibold">
                  ✓ Paid & Settled ({formatCurrency(existingPayment.net)})
                </span>
              ) : currentLoanDeduction > 0 ? (
                'Gross − Advances − Loan = Net'
              ) : (
                'Gross − Advances = Net'
              )}
            </p>
            {totalPastPendingAmount > 0 && (
              <p className="text-[10px] text-amber-300 font-bold mt-1">
                + {formatCurrency(totalPastPendingAmount)} past pending ({pendingPastMonths.length}{' '}
                {pendingPastMonths.length === 1 ? 'mo' : 'mos'})
              </p>
            )}
          </div>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          4. THE MAIN LEDGER SHEET TABLE (PROFESSIONAL & AIRY)
      ───────────────────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="overflow-x-auto max-h-[560px]">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="sticky top-0 bg-slate-100/95 backdrop-blur-xs text-slate-600 font-bold text-[11px] uppercase tracking-wider z-10 border-b border-slate-200">
              <tr>
                <th className="py-3 px-3.5 text-center w-12 border-r border-slate-200/80">
                  Day
                </th>
                <th className="py-3 px-4 min-w-[120px] border-r border-slate-200/80">
                  Date &amp; Day
                </th>
                <th className="py-3 px-3 text-center w-20 border-r border-slate-200/80">
                  In Time
                </th>
                <th className="py-3 px-3 text-center w-20 border-r border-slate-200/80">
                  Out Time
                </th>
                <th className="py-3 px-3 text-center w-24 border-r border-slate-200/80 text-sky-800">
                  Early
                </th>
                <th className="py-3 px-3 text-center w-24 border-r border-slate-200/80 text-rose-800">
                  Late
                </th>
                <th className="py-3 px-3.5 text-center min-w-[110px] border-r border-slate-200/80">
                  Status
                </th>
                <th className="py-3 px-3 text-center w-20 border-r border-slate-200/80">
                  OT (Hrs)
                </th>
                <th className="py-3 px-4 text-right min-w-[130px] border-r border-slate-200/80 text-emerald-800">
                  Day Wage (Earned)
                </th>
                <th className="py-3 px-4 text-right min-w-[130px] text-rose-800">
                  Advance (Debit)
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100 text-xs">
              {daysArray.map((dayNum) => {
                const dayStr = String(dayNum).padStart(2, '0');
                const dateStr = `${month}-${dayStr}`;
                const att = monthAttendance.find((a) => a.date === dateStr);
                const dayAdvances = advanceEntries.filter((a) => a.date === dateStr);
                const dayAdvanceTotal = dayAdvances.reduce((sum, a) => sum + (a.amount || 0), 0);

                const dateObj = new Date(year, monthNum - 1, dayNum);
                const dayName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dateObj.getDay()];
                const isSunday = dateObj.getDay() === 0;

                // Daily earning calculation
                let dailyEarn = 0;
                if (att?.status === 'present') {
                  dailyEarn = staff.wage + (Number(att.ot) || 0) * (staff.otRate || 0);
                } else if (att?.status === 'half') {
                  dailyEarn = staff.wage * 0.5 + (Number(att.ot) || 0) * (staff.otRate || 0);
                }

                // In and Out displays
                const inDisplay =
                  att?.inTime ||
                  (att?.status === 'present' || att?.status === 'half'
                    ? '09:00'
                    : att?.status === 'leave'
                    ? 'LEAVE'
                    : att?.status === 'absent'
                    ? 'ABS'
                    : '—');

                const outDisplay =
                  att?.outTime ||
                  (att?.verificationMode === 'biometric'
                    ? '—'
                    : att?.status === 'present'
                    ? '18:00'
                    : att?.status === 'half'
                    ? '13:30'
                    : '—');

                const otDisplay = att && Number(att.ot) > 0 ? `+${att.ot}h` : '';
                const dayTiming = computeDayTimingAndDeduction(att, staff, staffShifts);
                const arrivalVariance = dayTiming.variance;
                const lateDeduction = dayTiming.lateDeduction;
                dailyEarn = Math.max(0, dailyEarn - lateDeduction);

                return (
                  <tr
                    key={dayNum}
                    className={`transition-colors hover:bg-slate-50/80 ${
                      isSunday ? 'bg-amber-50/30' : ''
                    }`}
                  >
                    {/* Day number */}
                    <td className="py-2.5 px-3 text-center font-bold font-mono text-slate-700 border-r border-slate-100">
                      {dayStr}
                    </td>

                    {/* Date & Day of week */}
                    <td className="py-2.5 px-4 font-medium text-slate-800 border-r border-slate-100">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-slate-900 font-semibold">{dayStr} {formatMonthName(month).slice(0, 3)}</span>
                        <span
                          className={`text-[10px] font-bold px-1.5 py-0.2 rounded ${
                            isSunday ? 'bg-amber-100 text-amber-900' : 'text-slate-400'
                          }`}
                        >
                          ({dayName})
                        </span>
                      </div>
                    </td>

                    {/* In Time */}
                    <td className="py-2.5 px-3 text-center font-mono text-[11px] text-slate-600 border-r border-slate-100">
                      {inDisplay}
                    </td>

                    {/* Out Time */}
                    <td className="py-2.5 px-3 text-center font-mono text-[11px] text-slate-600 border-r border-slate-100">
                      {outDisplay}
                    </td>

                    {/* Early */}
                    <td className="py-2.5 px-3 text-center border-r border-slate-100">
                      {arrivalVariance?.type === 'early' ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-50 text-sky-800 border border-sky-200 font-mono">
                          {formatDurationShort(arrivalVariance.minutes)}
                        </span>
                      ) : arrivalVariance?.type === 'ontime' ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          On Time
                        </span>
                      ) : (
                        <span className="text-[11px] font-mono text-slate-300">—</span>
                      )}
                    </td>

                    {/* Late */}
                    <td className="py-2.5 px-3 text-center border-r border-slate-100">
                      {arrivalVariance?.type === 'late' ? (
                        <div className="inline-flex flex-col items-center gap-0.5">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-800 border border-rose-200 font-mono">
                            {formatDurationShort(arrivalVariance.minutes)}
                          </span>
                          {lateDeduction > 0 && (
                            <span className="text-[10px] font-bold font-mono text-rose-600">
                              -{formatCurrency(lateDeduction)}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] font-mono text-slate-300">—</span>
                      )}
                    </td>

                    {/* Status Pill */}
                    <td className="py-2.5 px-3.5 text-center border-r border-slate-100">
                      {att?.status === 'present' && (
                        <div className="inline-flex flex-col items-center gap-0.5">
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                            <span>Present</span>
                          </span>
                          {att.verificationMode === 'biometric' && att.biometricVerifyMode === 'face' && (
                            <span className="text-[9px] font-bold uppercase text-indigo-700">
                              Face ID
                            </span>
                          )}
                        </div>
                      )}
                      {att?.status === 'half' && (
                        <div className="inline-flex flex-col items-center gap-0.5">
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                            <Clock className="w-3 h-3 text-amber-600" />
                            <span>Half-Day</span>
                          </span>
                          {att.verificationMode === 'biometric' && att.biometricVerifyMode === 'face' && (
                            <span className="text-[9px] font-bold uppercase text-indigo-700">
                              Face ID
                            </span>
                          )}
                        </div>
                      )}
                      {att?.status === 'absent' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-800 border border-rose-200">
                          <XCircle className="w-3 h-3 text-rose-600" />
                          <span>Absent</span>
                        </span>
                      )}
                      {att?.status === 'leave' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200">
                          <span>Leave</span>
                        </span>
                      )}
                      {!att?.status && (
                        <span className="text-[11px] font-mono text-slate-300">—</span>
                      )}
                    </td>

                    {/* Overtime (OT) */}
                    <td className="py-2.5 px-3 text-center border-r border-slate-100 font-mono">
                      {otDisplay ? (
                        <div className="inline-flex flex-col items-center gap-0.5">
                          <span className="font-bold text-purple-700 bg-purple-50 px-2 py-0.5 rounded text-[11px] border border-purple-200/60">
                            {otDisplay}
                          </span>
                          {dayTiming.otExtraMinutes > 30 && (
                            <span className="text-[9px] font-semibold text-purple-600">
                              +{formatDurationShort(dayTiming.otExtraMinutes)} extra
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-300 text-[11px]">—</span>
                      )}
                    </td>

                    {/* Daily Wage Earned (Credit) */}
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900 border-r border-slate-100">
                      {dailyEarn > 0 ? (
                        <span className="text-emerald-700 font-bold">+{formatCurrency(dailyEarn)}</span>
                      ) : (
                        <span className="text-slate-300 font-normal">₹0</span>
                      )}
                    </td>

                    {/* Advance Deducted (Debit) */}
                    <td className="py-2.5 px-4 text-right font-mono font-bold">
                      {dayAdvanceTotal > 0 ? (
                        <span className="text-rose-700 bg-rose-50 px-2.5 py-0.5 rounded text-[11px] border border-rose-200/80 inline-flex items-center gap-1 font-bold shadow-2xs">
                          <ArrowDownRight className="w-3 h-3 text-rose-500" />
                          <span>-{formatCurrency(dayAdvanceTotal)}</span>
                        </span>
                      ) : (
                        <span className="text-slate-300 font-normal">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}

              {/* Subtotal & Summary Footer Row */}
              <tr className="bg-slate-900 text-white font-extrabold text-xs border-t-2 border-emerald-500/40 sticky bottom-0 shadow-inner">
                <td colSpan={4} className="py-3 px-4 uppercase tracking-wider text-slate-300 border-r border-slate-800">
                  <div className="flex items-center justify-between">
                    <span>Monthly Totals:</span>
                    <span className="font-mono text-[11px] font-semibold text-slate-400">
                      {effectiveWorkDays} Net Days
                    </span>
                  </div>
                </td>
                <td className="py-3 px-3 text-center border-r border-slate-800 font-mono text-[11px]">
                  {arrivalTotals.earlyDays > 0 ? (
                    <span className="text-sky-300">
                      {arrivalTotals.earlyDays}d · {formatDurationShort(arrivalTotals.totalEarlyMinutes)}
                    </span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                <td className="py-3 px-3 text-center border-r border-slate-800 font-mono text-[11px]">
                  {arrivalTotals.lateDays > 0 ? (
                    <div className="flex flex-col items-center gap-0.5">
                      <span className="text-rose-300">
                        {arrivalTotals.lateDays}d · {formatDurationShort(arrivalTotals.totalLateMinutes)}
                      </span>
                      {arrivalTotals.totalLateDeduction > 0 && (
                        <span className="text-[10px] text-rose-400 font-bold">
                          -{formatCurrency(arrivalTotals.totalLateDeduction)}
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                <td className="py-3 px-3.5 text-center border-r border-slate-800">
                  <span className="text-emerald-300 font-mono text-[11px]">
                    {presentDays}P · {halfDays}H · {absentDays}A
                  </span>
                </td>
                <td className="py-3 px-3 text-center border-r border-slate-800 font-mono text-violet-300">
                  {totalOtHours > 0 ? `+${totalOtHours}h` : '0h'}
                </td>
                <td className="py-3 px-4 text-right border-r border-slate-800 font-mono text-emerald-400 text-sm">
                  +{formatCurrency(grossSalary)}
                </td>
                <td className="py-3 px-4 text-right font-mono text-rose-300 text-sm font-bold">
                  -{formatCurrency(totalAdvances)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          5. SETTLEMENT COMPUTATION CARD (OVERALL PAYMENT CARD)
      ───────────────────────────────────────────────────────────── */}
      <div className="p-5 sm:p-6 rounded-2xl bg-gradient-to-r from-slate-950 via-slate-900 to-indigo-950 text-white shadow-lg border border-slate-800 flex flex-col md:flex-row items-center justify-between gap-5 relative overflow-hidden">
        <div className="absolute -right-8 -top-8 w-48 h-48 bg-emerald-500/10 rounded-full blur-2xl pointer-events-none" />
        
        <div className="space-y-1.5 text-center md:text-left z-1">
          <span className="text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2.5 py-0.5 rounded-full inline-block">
            Final Salary Settlement
          </span>
          <div className="text-xs text-slate-300 flex items-center gap-2 flex-wrap font-medium pt-1">
            <span>Gross: <strong className="text-emerald-300 font-mono">+{formatCurrency(grossSalary)}</strong></span>
            {totalAdvances > 0 && (
              <>
                <span className="text-slate-500">−</span>
                <span>Advances (Debit): <strong className="text-rose-400 font-mono">-{formatCurrency(totalAdvances)}</strong></span>
              </>
            )}
            {currentLoanDeduction > 0 && (
              <>
                <span className="text-slate-500">−</span>
                <span className="text-amber-300">
                  Loan Repayment (Debit): <strong className="text-amber-300 font-mono">-{formatCurrency(currentLoanDeduction)}</strong>
                </span>
              </>
            )}
          </div>
          {(priorLoanBal > 0 || currentLoanDeduction > 0) && (
            <p className="text-[11px] text-slate-400 mt-1">
              Active loan balance: <strong className="text-amber-300">{formatCurrency(priorLoanBal)}</strong>
              {currentLoanDeduction > 0 && ` (Balance after recovery: ${formatCurrency(remainingLoanAfterDeduct)})`}
            </p>
          )}
        </div>

        <div className="flex items-center gap-3 text-center sm:text-right z-1 shrink-0">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
              {existingPayment ? 'Pending Net Payable' : 'Total Net Payable'}
            </span>
            <span className="text-3xl sm:text-4xl font-black font-mono text-emerald-400 tracking-tight drop-shadow-xs">
              {formatCurrency(netPayablePending)}
            </span>
            {existingPayment && (
              <span className="text-[10px] text-emerald-300 font-semibold block mt-0.5">
                Paid: {formatCurrency(existingPayment.net)}
              </span>
            )}
            {totalPastPendingAmount > 0 && (
              <span className="text-[11px] text-amber-300 font-bold block mt-1">
                + {formatCurrency(totalPastPendingAmount)} Past Arrears ({pendingPastMonths.length}{' '}
                {pendingPastMonths.length === 1 ? 'month' : 'months'}) · Total Due:{' '}
                {formatCurrency(netPayablePending + totalPastPendingAmount)}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          LOANS & ADVANCES LEDGER (PLACED UNDER OVERALL PAYMENT CARD & ABOVE SALARY SETTLEMENT & PAYOUT)
      ───────────────────────────────────────────────────────────── */}
      {loanAdvanceCard}

      {/* ─────────────────────────────────────────────────────────────
          6. PROFESSIONAL SALARY DISBURSEMENT & SETTLEMENT ACTION CARD
      ───────────────────────────────────────────────────────────── */}
      <div className="space-y-4">
        {/* Verified Paid Receipt Card for currently selected month */}
        {existingPayment && !isEditing && (
          <div className="p-5 sm:p-6 rounded-2xl bg-white border border-emerald-200/90 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start sm:items-center gap-3.5">
                <div className="p-2.5 rounded-xl bg-emerald-100 text-emerald-800 shrink-0">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold text-slate-900">
                      Salary Settled &amp; Disbursed ({formatMonthName(month)})
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-emerald-100 text-emerald-900 border border-emerald-300 shadow-2xs">
                      Paid
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200 inline-flex items-center gap-1 shadow-2xs">
                      {existingPayment.paymentMethod === 'UPI' && <QrCode className="w-3 h-3 text-violet-600" />}
                      {existingPayment.paymentMethod === 'Cash' && <Banknote className="w-3 h-3 text-emerald-600" />}
                      {existingPayment.paymentMethod === 'Bank Transfer' && <Landmark className="w-3 h-3 text-blue-600" />}
                      {existingPayment.paymentMethod === 'Split' && <Split className="w-3 h-3 text-amber-600" />}
                      <span>{existingPayment.paymentMethod}</span>
                    </span>
                    {existingPayment.paymentMethod === 'Split' && (existingPayment.splitCash || existingPayment.splitUpi) && (
                      <span className="text-[10px] font-mono font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
                        Cash: {formatCurrency(existingPayment.splitCash || 0)} · UPI: {formatCurrency(existingPayment.splitUpi || 0)}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500 mt-1.5 flex items-center gap-3 flex-wrap font-medium">
                    <span>
                      Disbursed on: <strong className="text-slate-800">{formatDatePretty(existingPayment.date)}</strong>
                    </span>
                    <span>•</span>
                    <span>
                      Amount: <strong className="font-mono text-emerald-700 text-sm font-bold">{formatCurrency(existingPayment.net)}</strong>
                    </span>
                    {existingPayment.notes && (
                      <>
                        <span>•</span>
                        <span className="italic text-slate-600">"{existingPayment.notes}"</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 self-end sm:self-center shrink-0 no-print">
                <button
                  type="button"
                  onClick={() => {
                    setSettlementTarget(month);
                    setIsEditing(true);
                  }}
                  className="px-3.5 py-1.5 text-xs font-bold text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-xl transition-all inline-flex items-center gap-1.5 cursor-pointer shadow-2xs active:scale-[0.98]"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const confirmed = window.confirm(
                      `Undo salary payment of ${formatCurrency(existingPayment.net)} for ${staff.name} (${formatMonthName(month)})?\nThis will mark the salary as unpaid and restore any pending balance.`
                    );
                    if (confirmed) {
                      await deletePayment(existingPayment.id);
                      showToast(`Salary payment undone. Marked as unpaid.`, 'info', 'Payment Undone');
                    }
                  }}
                  className="px-3.5 py-1.5 text-xs font-bold text-amber-800 hover:text-amber-950 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-xl transition-all inline-flex items-center gap-1.5 cursor-pointer shadow-2xs active:scale-[0.98]"
                  title="Undo salary payment and mark as unpaid"
                >
                  <Undo2 className="w-3.5 h-3.5 text-amber-700" />
                  <span>Undo Paid</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const confirmed = window.confirm(
                      `Remove salary payment of ${formatCurrency(existingPayment.net)} for ${staff.name} (${formatMonthName(month)})?\nThis will mark the salary as unpaid.`
                    );
                    if (confirmed) {
                      await deletePayment(existingPayment.id);
                      showToast(`Settlement record removed. Salary marked unpaid.`, 'info');
                    }
                  }}
                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-all cursor-pointer"
                  title="Delete payment record"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Past Months Pending Salary Dues List */}
        {pendingPastMonths.length > 0 && (
          <div className="p-5 sm:p-6 rounded-2xl bg-gradient-to-br from-amber-50/90 via-rose-50/40 to-white border border-amber-300/80 shadow-xs space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-amber-200/80 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-amber-100 text-amber-800 border border-amber-300/80 shrink-0">
                  <AlertCircle className="w-4 h-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-950">
                      Pending Past Month Salaries
                    </h4>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-rose-100 text-rose-800 border border-rose-200">
                      {pendingPastMonths.length} {pendingPastMonths.length === 1 ? 'Month' : 'Months'} Pending
                    </span>
                  </div>
                  <p className="text-[11px] text-amber-900/80 font-medium mt-0.5">
                    Unpaid salary balances from earlier months. Select a month or pay all pending dues below to clear them.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 self-end sm:self-center shrink-0">
                <div className="text-right">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 block">
                    Total Past Pending
                  </span>
                  <span className="text-base font-black font-mono text-rose-700">
                    {formatCurrency(totalPastPendingAmount)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsEditing(false);
                    setSettlementTarget('all_past');
                    settlementFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                  }}
                  className={`no-print px-3.5 py-2 text-xs font-extrabold rounded-xl transition-all cursor-pointer shadow-xs inline-flex items-center gap-1.5 ${
                    resolvedTarget === 'all_past'
                      ? 'bg-slate-900 text-white ring-2 ring-amber-400'
                      : 'bg-amber-600 hover:bg-amber-700 text-white'
                  }`}
                >
                  <Wallet className="w-3.5 h-3.5" />
                  <span>
                    {pendingPastMonths.length > 1 ? 'Pay All Past Pending' : 'Pay Pending'}
                  </span>
                </button>
              </div>
            </div>

            <div className="divide-y divide-amber-200/60 border border-amber-200/80 rounded-xl overflow-hidden bg-white">
              {pendingPastMonths.map((item) => {
                const isSelected = resolvedTarget === item.month || resolvedTarget === 'all_past' || resolvedTarget === 'all_pending';
                const isDirectlySelected = resolvedTarget === item.month;
                return (
                  <div
                    key={item.month}
                    className={`p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                      isDirectlySelected
                        ? 'bg-emerald-50/70'
                        : isSelected
                        ? 'bg-amber-50/50'
                        : 'hover:bg-slate-50/80'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-xs text-slate-900">
                          {formatMonthName(item.month)}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-amber-100 text-amber-900 border border-amber-300">
                          Pending Payout
                        </span>
                        {isDirectlySelected && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            Selected Below
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-600 font-medium flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-semibold text-slate-800">
                          {item.effectiveDays} Days
                        </span>
                        {item.otHours > 0 && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span className="text-purple-700 font-semibold">OT +{item.otHours}h</span>
                          </>
                        )}
                        <span className="text-slate-300">·</span>
                        <span>
                          Gross: <strong className="font-mono text-emerald-700">{formatCurrency(item.gross)}</strong>
                        </span>
                        {item.advance > 0 && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span>
                              Adv: <strong className="font-mono text-rose-600">-{formatCurrency(item.advance)}</strong>
                            </span>
                          </>
                        )}
                        {item.loanDeduct > 0 && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span>
                              Loan: <strong className="font-mono text-amber-700">-{formatCurrency(item.loanDeduct)}</strong>
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                      <span className="font-mono font-black text-sm text-rose-700">
                        {formatCurrency(item.net)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setIsEditing(false);
                          setSettlementTarget(item.month);
                          settlementFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }}
                        className={`no-print px-3 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                          isDirectlySelected
                            ? 'bg-emerald-600 text-white shadow-2xs'
                            : 'bg-slate-900 hover:bg-emerald-600 text-white shadow-2xs'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{isDirectlySelected ? 'Ready to Pay' : `Pay ${formatMonthName(item.month).split(' ')[0]}`}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Settlement Input Form Card */}
        {showSettlementForm && (
          <div
            ref={settlementFormRef}
            className="p-5 sm:p-6 rounded-2xl bg-white border border-slate-200/90 shadow-xs space-y-4 no-print"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 gap-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200/70">
                  <Receipt className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-900">
                    {isEditing && existingPayment
                      ? `Update Salary Settlement (${formatMonthName(month)})`
                      : resolvedTarget === 'all_past'
                      ? `Salary Settlement & Payout — All ${pendingPastMonths.length} Past Pending Months`
                      : resolvedTarget === 'all_pending'
                      ? `Salary Settlement & Payout — All Pending (${pendingPastMonths.length + 1} Months)`
                      : `Salary Settlement & Payout — ${formatMonthName(resolvedTarget)}`}
                  </h4>
                  <p className="text-[11px] text-slate-500 font-medium">
                    Record official disbursement of{' '}
                    <strong className="text-slate-900 font-mono">{formatCurrency(activeSettlementNet)}</strong>{' '}
                    to {staff.name}
                    {resolvedTarget === 'all_past'
                      ? ` (${pendingPastMonths.map((p) => formatMonthName(p.month).split(' ')[0]).join(', ')})`
                      : resolvedTarget === 'all_pending'
                      ? ` (${pendingPastMonths.map((p) => formatMonthName(p.month).split(' ')[0]).join(', ')} & ${formatMonthName(month).split(' ')[0]})`
                      : ` for ${formatMonthName(resolvedTarget)}`}
                  </p>
                </div>
              </div>

              {isEditing && existingPayment && (
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="text-xs font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>

            {/* Target Month Selector Tabs (shown when there are pending past months and not editing an existing receipt) */}
            {!isEditing && pendingPastMonths.length > 0 && (
              <div className="p-3 bg-slate-50/90 border border-slate-200/80 rounded-xl space-y-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                  Select Month(s) to Settle
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {pendingPastMonths.map((item) => (
                    <button
                      key={item.month}
                      type="button"
                      onClick={() => setSettlementTarget(item.month)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer border inline-flex items-center gap-1.5 ${
                        resolvedTarget === item.month
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                          : 'bg-white text-amber-900 border-amber-300 hover:bg-amber-50'
                      }`}
                    >
                      <span>{formatMonthName(item.month)}</span>
                      <span className="font-mono">({formatCurrency(item.net)})</span>
                    </button>
                  ))}

                  {!existingPayment && (
                    <button
                      type="button"
                      onClick={() => setSettlementTarget(month)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer border inline-flex items-center gap-1.5 ${
                        resolvedTarget === month
                          ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      <span>{formatMonthName(month)} (Current)</span>
                      <span className="font-mono">({formatCurrency(settlementNetAmount)})</span>
                    </button>
                  )}

                  {pendingPastMonths.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setSettlementTarget('all_past')}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer border inline-flex items-center gap-1.5 ${
                        resolvedTarget === 'all_past'
                          ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                          : 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
                      }`}
                    >
                      <span>All Past ({pendingPastMonths.length})</span>
                      <span className="font-mono">({formatCurrency(totalPastPendingAmount)})</span>
                    </button>
                  )}

                  {!existingPayment && netPayablePending > 0 && (
                    <button
                      type="button"
                      onClick={() => setSettlementTarget('all_pending')}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer border inline-flex items-center gap-1.5 ${
                        resolvedTarget === 'all_pending'
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-indigo-50 text-indigo-900 border-indigo-200 hover:bg-indigo-100'
                      }`}
                    >
                      <span>All Pending Total</span>
                      <span className="font-mono">
                        ({formatCurrency(totalPastPendingAmount + netPayablePending)})
                      </span>
                    </button>
                  )}
                </div>
              </div>
            )}

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setIsSubmitting(true);
                try {
                  if (
                    selectedMethod === 'Split' &&
                    Math.abs(splitCash + splitUpi - activeSettlementNet) > 0.01
                  ) {
                    showToast(
                      `Split total (₹${splitCash + splitUpi}) must match net total (₹${activeSettlementNet}).`,
                      'error',
                      'Invalid Split Amount'
                    );
                    setIsSubmitting(false);
                    return;
                  }

                  let remainingSplitCash = selectedMethod === 'Split' ? splitCash : 0;
                  let remainingSplitUpi = selectedMethod === 'Split' ? splitUpi : 0;

                  for (const item of targetItemsToPay) {
                    let itemCash = 0;
                    let itemUpi = 0;
                    if (selectedMethod === 'Split') {
                      itemCash = Math.min(remainingSplitCash, item.net);
                      itemUpi = Math.max(0, item.net - itemCash);
                      remainingSplitCash = Math.max(0, remainingSplitCash - itemCash);
                      remainingSplitUpi = Math.max(0, remainingSplitUpi - itemUpi);
                    }

                    const defaultNotes =
                      selectedMethod === 'Split'
                        ? `Split settlement: Cash ₹${itemCash} + UPI ₹${itemUpi}`
                        : `${selectedMethod} salary settlement for ${formatMonthName(item.month)}`;

                    const customNote =
                      paymentNotes.trim() && targetItemsToPay.length > 1
                        ? `${paymentNotes.trim()} (${formatMonthName(item.month)})`
                        : paymentNotes.trim();

                    await recordPayment({
                      branchId: staff.branchId || '',
                      date: paymentDate,
                      month: item.month,
                      staffId: staff.id,
                      staffName: staff.name,
                      dailyWage: staff.wage,
                      daysPresent: item.effectiveDays,
                      otHours: item.otHours,
                      otRate: staff.otRate,
                      otEarnings: item.otEarnings,
                      gross: item.gross,
                      advance: item.advance,
                      loanDeduct: item.loanDeduct,
                      net: item.net,
                      status: 'Paid',
                      paymentMethod: selectedMethod,
                      splitCash: itemCash,
                      splitUpi: itemUpi,
                      notes: customNote || defaultNotes,
                    });
                  }

                  if (targetItemsToPay.length > 1) {
                    showToast(
                      `Cleared ${targetItemsToPay.length} months totaling ${formatCurrency(activeSettlementNet)} via ${selectedMethod} for ${staff.name}`,
                      'success',
                      'Pending Salaries Cleared'
                    );
                  } else {
                    const paidItem = targetItemsToPay[0];
                    showToast(
                      `Salary of ${formatCurrency(paidItem.net)} for ${formatMonthName(paidItem.month)} settled via ${selectedMethod} for ${staff.name}`,
                      'success',
                      'Salary Settled'
                    );
                  }
                  setSettlementTarget(month);
                  setIsEditing(false);
                } catch (err: any) {
                  showToast(err.message || 'Failed to record settlement', 'error');
                } finally {
                  setIsSubmitting(false);
                }
              }}
              className="space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {/* Payment Method Selector (UPI / Cash / Bank Transfer) */}
                <div className="sm:col-span-2 lg:col-span-1">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Payment Method <span className="text-rose-500">*</span>
                  </label>
                  <div className="grid grid-cols-4 gap-1.5 p-1 bg-slate-100 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setSelectedMethod('UPI')}
                      className={`py-2 px-1 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer ${
                        selectedMethod === 'UPI'
                          ? 'bg-white text-indigo-950 shadow-xs border border-indigo-200/80 font-bold'
                          : 'text-slate-600 hover:text-slate-900 font-medium'
                      }`}
                    >
                      <QrCode className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      <span>UPI</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedMethod('Cash')}
                      className={`py-2 px-1 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer ${
                        selectedMethod === 'Cash'
                          ? 'bg-white text-emerald-950 shadow-xs border border-emerald-200/80 font-bold'
                          : 'text-slate-600 hover:text-slate-900 font-medium'
                      }`}
                    >
                      <Banknote className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>Cash</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedMethod('Bank Transfer')}
                      className={`py-2 px-1 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer ${
                        selectedMethod === 'Bank Transfer'
                          ? 'bg-white text-blue-950 shadow-xs border border-blue-200/80 font-bold'
                          : 'text-slate-600 hover:text-slate-900 font-medium'
                      }`}
                    >
                      <Landmark className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span>Bank</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMethod('Split');
                        if (splitCash === 0 && splitUpi === 0) {
                          const halfCash = Math.round(activeSettlementNet / 2);
                          setSplitCash(halfCash);
                          setSplitUpi(Math.max(0, activeSettlementNet - halfCash));
                        }
                      }}
                      className={`py-2 px-1 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer ${
                        selectedMethod === 'Split'
                          ? 'bg-white text-amber-950 shadow-xs border border-amber-300 font-bold'
                          : 'text-slate-600 hover:text-slate-900 font-medium'
                      }`}
                      title="Split payment into Cash and UPI"
                    >
                      <Split className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>Split</span>
                    </button>
                  </div>
                </div>

                {/* Payment Date */}
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Settlement Date <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="date"
                      required
                      value={paymentDate}
                      onChange={(e) => setPaymentDate(e.target.value)}
                      className="w-full pl-9 pr-3 py-2 text-xs font-bold text-slate-900 border border-slate-300/80 rounded-xl bg-slate-50/60 hover:bg-white focus:bg-white focus:outline-hidden focus:border-emerald-600 focus:ring-3 focus:ring-emerald-500/15 transition-all"
                    />
                  </div>
                </div>

                {/* Remarks / Reference Notes */}
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Remarks / Ref ID
                  </label>
                  <input
                    type="text"
                    value={paymentNotes}
                    onChange={(e) => setPaymentNotes(e.target.value)}
                    placeholder={
                      selectedMethod === 'UPI'
                        ? 'e.g. GPay / PhonePe Txn ID'
                        : selectedMethod === 'Cash'
                        ? 'e.g. Handed over cash'
                        : selectedMethod === 'Split'
                        ? 'e.g. 10000 cash, 5000 UPI'
                        : 'e.g. NEFT / IMPS ref'
                    }
                    className="w-full px-3 py-2 text-xs text-slate-900 border border-slate-300/80 rounded-xl bg-slate-50/60 hover:bg-white focus:bg-white focus:outline-hidden focus:border-emerald-600 focus:ring-3 focus:ring-emerald-500/15 transition-all"
                  />
                </div>
              </div>

              {/* Split Amount Inputs if Split is selected */}
              {selectedMethod === 'Split' && (
                <div className="p-3.5 bg-amber-50/70 border border-amber-200/90 rounded-2xl space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Split className="w-4 h-4 text-amber-700" />
                      <span className="text-xs font-bold uppercase tracking-wider text-amber-950">
                        Split Payment Breakdown
                      </span>
                    </div>
                    <span
                      className={`text-xs font-mono font-bold px-2 py-0.5 rounded-md border ${
                        Math.abs(splitCash + splitUpi - activeSettlementNet) <= 0.01
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                          : 'bg-rose-50 text-rose-800 border-rose-300'
                      }`}
                    >
                      Sum: {formatCurrency(splitCash + splitUpi)} / {formatCurrency(activeSettlementNet)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="bg-white p-3 rounded-xl border border-amber-200 space-y-1.5">
                      <label className="text-[11px] font-bold text-slate-700 flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <Banknote className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Cash Amount</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSplitCash(activeSettlementNet);
                            setSplitUpi(0);
                          }}
                          className="text-[10px] text-emerald-700 hover:underline cursor-pointer"
                        >
                          All Cash
                        </button>
                      </label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                          ₹
                        </span>
                        <input
                          type="number"
                          min="0"
                          max={activeSettlementNet}
                          value={splitCash || ''}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setSplitCash(val);
                            setSplitUpi(Math.max(0, activeSettlementNet - val));
                          }}
                          placeholder="e.g. 10000"
                          className="w-full pl-7 pr-3 py-1.5 text-xs font-mono font-bold text-slate-900 border border-slate-200 rounded-lg bg-white focus:outline-hidden focus:border-amber-600"
                        />
                      </div>
                    </div>

                    <div className="bg-white p-3 rounded-xl border border-amber-200 space-y-1.5">
                      <label className="text-[11px] font-bold text-slate-700 flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <QrCode className="w-3.5 h-3.5 text-violet-600" />
                          <span>UPI / Online Amount</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSplitUpi(activeSettlementNet);
                            setSplitCash(0);
                          }}
                          className="text-[10px] text-violet-700 hover:underline cursor-pointer"
                        >
                          All UPI
                        </button>
                      </label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                          ₹
                        </span>
                        <input
                          type="number"
                          min="0"
                          max={activeSettlementNet}
                          value={splitUpi || ''}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setSplitUpi(val);
                            setSplitCash(Math.max(0, activeSettlementNet - val));
                          }}
                          placeholder="e.g. 5000"
                          className="w-full pl-7 pr-3 py-1.5 text-xs font-mono font-bold text-slate-900 border border-slate-200 rounded-lg bg-white focus:outline-hidden focus:border-amber-600"
                        />
                      </div>
                    </div>
                  </div>

                  {Math.abs(splitCash + splitUpi - activeSettlementNet) > 0.01 && (
                    <p className="text-[11px] text-rose-700 font-semibold flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Difference: {formatCurrency(Math.abs(activeSettlementNet - (splitCash + splitUpi)))} (
                        {splitCash + splitUpi < activeSettlementNet ? 'under by' : 'exceeds by'} this amount)
                      </span>
                    </p>
                  )}
                </div>
              )}

              {/* Settle Action Bar */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-slate-100">
                <div className="text-xs text-slate-500">
                  Net settlement amount{' '}
                  {targetItemsToPay.length > 1 && `(${targetItemsToPay.length} months)`}:{' '}
                  <span className="font-mono font-black text-sm text-slate-900">
                    {formatCurrency(activeSettlementNet)}
                  </span>
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full sm:w-auto px-6 py-2.5 text-xs font-black text-white bg-gradient-to-r from-emerald-600 via-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 active:scale-[0.98] rounded-xl shadow-md shadow-emerald-600/20 transition-all inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-4 h-4" />
                  <span>
                    {isEditing && existingPayment
                      ? `Update Settlement (${formatCurrency(activeSettlementNet)})`
                      : targetItemsToPay.length > 1
                      ? `Pay All ${targetItemsToPay.length} Months via ${selectedMethod} (${formatCurrency(activeSettlementNet)})`
                      : `Mark ${formatMonthName(resolvedTarget).split(' ')[0]} Paid via ${selectedMethod} (${formatCurrency(activeSettlementNet)})`}
                  </span>
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* Sign-Off Signature Line (Print / Official Record) */}
      {/* <div className="pt-6 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-6 text-center text-xs text-slate-500">
        <div className="space-y-1">
          <div className="h-10 border-b border-slate-300 border-dashed" />
          <span className="font-semibold text-slate-700 block">Prepared By</span>
          <span className="text-[10px] text-slate-400">Accounts &amp; HR Department</span>
        </div>

        <div className="space-y-1">
          <div className="h-10 border-b border-slate-300 border-dashed" />
          <span className="font-semibold text-slate-700 block">Employee Signature</span>
          <span className="text-[10px] text-slate-400">{staff.name} ({staff.id})</span>
        </div>

        <div className="space-y-1">
          <div className="h-10 border-b border-slate-300 border-dashed" />
          <span className="font-semibold text-slate-700 block">Authorized Signatory</span>
          <span className="text-[10px] text-slate-400">Shree Lakshmi Bhavan Management</span>
        </div>
      </div> */}
    </div>
  );
};
