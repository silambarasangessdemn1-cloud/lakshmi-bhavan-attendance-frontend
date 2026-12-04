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

/**
 * Builds the failure popup shown when a live face fails matching against registered staff.
 * Never reveals any guessed employee name or identity.
 */
export function buildNotMatchedPopup(): FaceScanPopupState {
  return {
    kind: 'not_matched',
    title: 'Face Not Matched',
    messageLines: [
      'Your face could not be matched with a registered employee.',
      'Attendance was not recorded.',
      'Please try again or contact your manager.',
    ],
  };
}

/**
 * Builds the popup shown when a face matches, but attendance saving fails on the backend or network.
 */
export function buildAttendanceSaveFailedPopup(
  candidate: { staffId: string; name: string },
  errorDetail?: string
): FaceScanPopupState {
  return {
    kind: 'save_failed',
    title: 'Face Matched, but Attendance Was Not Recorded',
    staffName: candidate.name,
    staffId: candidate.staffId,
    messageLines: [
      'We could not save your attendance. Please try again or contact your manager.',
      ...(errorDetail ? [errorDetail] : []),
    ],
  };
}

/**
 * Translates the backend face-mark response into the exact verification popup without guessing times client-side.
 */
export function buildAttendanceResultPopup(
  res: FaceMarkResult,
  candidate: { staffId: string; name: string }
): FaceScanPopupState {
  const employeeName = res.staff?.name || candidate.name;
  const employeeId = res.staff?.id || candidate.staffId;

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
        res.message || `Today's attendance for ${employeeName} is already completed.`,
        ...(timeSummary ? [timeSummary] : []),
      ],
    };
  }

  if (res.success && (res.actionTaken === 'check-in' || res.actionTaken === 'check-out')) {
    const rawSavedTime =
      res.recordedTime ||
      (res.actionTaken === 'check-out' ? res.data?.outTime : res.data?.inTime);
    const formattedSavedTime = formatTime12Hour(rawSavedTime);

    // Require an actual server-saved time before showing attendance recorded confirmation
    if (!formattedSavedTime) {
      return buildAttendanceSaveFailedPopup(
        { staffId: employeeId, name: employeeName },
        'Server confirmation did not include the saved attendance time.'
      );
    }

    if (res.actionTaken === 'check-out') {
      return {
        kind: 'match_success',
        title: 'Face Matched Successfully!',
        greeting: `Thank you, ${employeeName}.`,
        staffName: employeeName,
        staffId: employeeId,
        actionTaken: 'check-out',
        timeLabel: formattedSavedTime,
        messageLines: [
          `Your check-out time is ${formattedSavedTime}.`,
          'Attendance recorded successfully.',
        ],
      };
    }

    return {
      kind: 'match_success',
      title: 'Face Matched Successfully!',
      greeting: `Welcome, ${employeeName}.`,
      staffName: employeeName,
      staffId: employeeId,
      actionTaken: 'check-in',
      timeLabel: formattedSavedTime,
      messageLines: [
        `Your check-in time is ${formattedSavedTime}.`,
        'Attendance recorded successfully.',
      ],
    };
  }

  return buildAttendanceSaveFailedPopup(
    { staffId: employeeId, name: employeeName },
    res.message
  );
}
