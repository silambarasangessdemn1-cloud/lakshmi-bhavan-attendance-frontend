import { AttendanceRecord, StaffMember } from '../types';

export const LATE_GRACE_MINUTES = 60; // 1 hour grace before automatic salary deduction
export const OT_GRACE_MINUTES = 30; // 30 minutes grace after shift out-time before OT starts

export interface StaffShiftInfo {
  inMinutes: number;
  outMinutes: number | null;
  durationHours: number;
}

export interface ArrivalVariance {
  type: 'early' | 'late' | 'ontime';
  minutes: number;
}

export interface DayTimingResult {
  variance: ArrivalVariance | null;
  shiftHours: number;
  lateDeduction: number;
  otExtraMinutes: number;
  autoOtHours: number;
}

export function parseTimeToMinutes(time?: string): number | null {
  if (!time) return null;
  const match = String(time).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function formatDurationShort(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function getStaffShifts(staff: StaffMember): StaffShiftInfo[] {
  const rawShifts: Array<{ inTime?: string; outTime?: string }> = [];
  if (Array.isArray(staff.customTimings) && staff.customTimings.length > 0) {
    for (const t of staff.customTimings) {
      if (t?.inTime) rawShifts.push({ inTime: t.inTime, outTime: t.outTime });
    }
  } else if (staff.shiftInTime) {
    rawShifts.push({ inTime: staff.shiftInTime, outTime: staff.shiftOutTime });
  }

  const shifts: StaffShiftInfo[] = [];
  for (const s of rawShifts) {
    const inMinutes = parseTimeToMinutes(s.inTime);
    if (inMinutes === null) continue;
    const outMinutes = parseTimeToMinutes(s.outTime);
    let durationHours = 8;
    if (outMinutes !== null) {
      if (outMinutes === inMinutes) {
        durationHours = 24;
      } else {
        const diff = outMinutes > inMinutes ? outMinutes - inMinutes : outMinutes + 1440 - inMinutes;
        if (diff > 0) durationHours = diff / 60;
      }
    }
    shifts.push({ inMinutes, outMinutes, durationHours });
  }
  return shifts;
}

export function computeDayTimingAndDeduction(
  att: AttendanceRecord | undefined,
  staff: StaffMember,
  precomputedShifts?: StaffShiftInfo[]
): DayTimingResult {
  if (!att || (att.status !== 'present' && att.status !== 'half')) {
    return { variance: null, shiftHours: 8, lateDeduction: 0, otExtraMinutes: 0, autoOtHours: 0 };
  }

  const shifts = precomputedShifts ?? getStaffShifts(staff);
  if (shifts.length === 0) {
    return { variance: null, shiftHours: 8, lateDeduction: 0, otExtraMinutes: 0, autoOtHours: 0 };
  }

  const actualIn = parseTimeToMinutes(att.inTime || '09:00');
  if (actualIn === null) {
    return { variance: null, shiftHours: 8, lateDeduction: 0, otExtraMinutes: 0, autoOtHours: 0 };
  }

  let matchedShift = shifts[0];
  let minAbsDiff = Math.abs(actualIn - matchedShift.inMinutes);
  for (let i = 1; i < shifts.length; i++) {
    const absDiff = Math.abs(actualIn - shifts[i].inMinutes);
    if (absDiff < minAbsDiff) {
      minAbsDiff = absDiff;
      matchedShift = shifts[i];
    }
  }

  const diff = actualIn - matchedShift.inMinutes;
  let variance: ArrivalVariance;
  if (diff < 0) variance = { type: 'early', minutes: Math.abs(diff) };
  else if (diff > 0) variance = { type: 'late', minutes: diff };
  else variance = { type: 'ontime', minutes: 0 };

  let lateDeduction = 0;
  if (variance.type === 'late' && variance.minutes > LATE_GRACE_MINUTES) {
    const dailyWage = Math.max(0, Number(staff.wage) || 0);
    const baseDayWage = att.status === 'present' ? dailyWage : dailyWage * 0.5;
    const hourlyWage = dailyWage / matchedShift.durationHours;
    const rawDeduction = Math.round((variance.minutes / 60) * hourlyWage);
    lateDeduction = Math.min(baseDayWage, Math.max(0, rawDeduction));
  }

  let otExtraMinutes = 0;
  let autoOtHours = 0;
  const actualOut = parseTimeToMinutes(att.outTime);
  if (actualOut !== null && matchedShift.outMinutes !== null) {
    if (matchedShift.outMinutes === matchedShift.inMinutes) {
      otExtraMinutes = Math.max(0, actualOut - matchedShift.outMinutes);
    } else if (matchedShift.outMinutes < matchedShift.inMinutes) {
      const shiftOutAdj = matchedShift.outMinutes + 1440;
      const actualOutAdj = actualOut < matchedShift.inMinutes ? actualOut + 1440 : actualOut;
      otExtraMinutes = Math.max(0, actualOutAdj - shiftOutAdj);
    } else {
      const actualOutAdj = actualOut < matchedShift.inMinutes - 60 ? actualOut + 1440 : actualOut;
      otExtraMinutes = Math.max(0, actualOutAdj - matchedShift.outMinutes);
    }
    if (otExtraMinutes > OT_GRACE_MINUTES) {
      autoOtHours = Math.round((otExtraMinutes / 60) * 100) / 100;
    }
  }

  return {
    variance,
    shiftHours: matchedShift.durationHours,
    lateDeduction,
    otExtraMinutes,
    autoOtHours,
  };
}
