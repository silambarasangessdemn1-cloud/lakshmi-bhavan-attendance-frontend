import { FaceMarkResult } from '../types';
import { formatTime12Hour } from './formatters';

export type FaceScanPopupKind =
  | 'match_success'
  | 'not_matched'
  | 'save_failed'
  | 'duplicate_blocked'
  | 'already_completed';

export interface FaceScanPopupState {
  kind: FaceScanPopupKind;
  title: string;
  greeting?: string;
  staffName?: string;
  staffId?: string;
  actionTaken?: 'check-in' | 'check-out';
  timeLabel?: string;
  messageLines: string[];
}

export function buildNotMatchedPopup(detail?: string): FaceScanPopupState {
  return {
    kind: 'not_matched',
    title: 'Employee Not Recognized',
    messageLines: [
      'Your face could not be matched with an authorized registered employee.',
      'Attendance was not recorded.',
      ...(detail ? [detail] : ['Please try again or contact your manager.']),
    ],
  };
}

export function buildAttendanceSaveFailedPopup(
  candidate: { staffId?: string; name?: string },
  errorDetail?: string
): FaceScanPopupState {
  return {
    kind: 'save_failed',
    title: 'Verification Could Not Save Attendance',
    staffName: candidate.name,
    staffId: candidate.staffId,
    messageLines: [
      'We could not record attendance right now. Please try again or contact your manager.',
      ...(errorDetail ? [errorDetail] : []),
    ],
  };
}

export function buildAttendanceResultPopup(
  res: FaceMarkResult,
  fallbackCandidate?: { staffId?: string; name?: string }
): FaceScanPopupState {
  const employeeName = res.staff?.name || fallbackCandidate?.name;
  const employeeId = res.staff?.id || fallbackCandidate?.staffId;

  if (res.matched === false && !res.duplicateBlocked && !res.alreadyCompleted && !res.conflict) {
    if (res.rejectionReason === 'RECOGNITION_SERVICE_ERROR') {
      return buildAttendanceSaveFailedPopup(
        {},
        res.message || 'Face recognition service is unavailable.'
      );
    }
    return buildNotMatchedPopup(
      res.rejectionReason === 'NO_INSIGHTFACE_ENROLLED_EMPLOYEES'
        ? res.message
        : undefined
    );
  }

  if (res.duplicateBlocked) {
    return {
      kind: 'duplicate_blocked',
      title: 'Duplicate Scan Blocked',
      staffName: employeeName,
      staffId: employeeId,
      messageLines: [
        res.message || 'Check-in was recorded just now. Please wait before checking out.',
        'No new attendance action was recorded.',
      ],
    };
  }

  if (res.alreadyCompleted) {
    const inFormatted = formatTime12Hour(res.data?.inTime);
    const outFormatted = formatTime12Hour(res.data?.outTime);
    const timeSummary =
      inFormatted && outFormatted
        ? `Check-In: ${inFormatted} · Check-Out: ${outFormatted}`
        : inFormatted
        ? `Check-In: ${inFormatted}`
        : '';

    return {
      kind: 'already_completed',
      title: 'Attendance Already Completed Today',
      staffName: employeeName,
      staffId: employeeId,
      messageLines: [
        res.message || `Today's attendance for ${employeeName || 'employee'} is already completed.`,
        ...(timeSummary ? [timeSummary] : []),
      ],
    };
  }

  if (res.success && (res.actionTaken === 'check-in' || res.actionTaken === 'check-out')) {
    const rawSavedTime =
      res.recordedTime ||
      (res.actionTaken === 'check-out' ? res.data?.outTime : res.data?.inTime);
    const formattedSavedTime = formatTime12Hour(rawSavedTime);

    if (!formattedSavedTime || !employeeName || !employeeId) {
      return buildAttendanceSaveFailedPopup(
        { staffId: employeeId, name: employeeName },
        'Server confirmation did not include verified employee or saved attendance time.'
      );
    }

    if (res.actionTaken === 'check-out') {
      return {
        kind: 'match_success',
        title: 'Employee Verified — Attendance Successfully Recorded',
        greeting: `Thank you, ${employeeName}.`,
        staffName: employeeName,
        staffId: employeeId,
        actionTaken: 'check-out',
        timeLabel: formattedSavedTime,
        messageLines: [
          `Your check-out time is ${formattedSavedTime}.`,
          'Attendance successfully recorded.',
        ],
      };
    }

    return {
      kind: 'match_success',
      title: 'Employee Verified — Attendance Successfully Recorded',
      greeting: `Welcome, ${employeeName}.`,
      staffName: employeeName,
      staffId: employeeId,
      actionTaken: 'check-in',
      timeLabel: formattedSavedTime,
      messageLines: [
        `Your check-in time is ${formattedSavedTime}.`,
        'Attendance successfully recorded.',
      ],
    };
  }

  return buildAttendanceSaveFailedPopup(
    { staffId: employeeId, name: employeeName },
    res.message
  );
}
