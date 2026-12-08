export type AssignmentResultRelease = 'immediate' | 'after_close' | 'manual';

type ScheduledAssignment = {
  status?: string | null;
  opens_at?: Date | string | null;
  due_at?: Date | string | null;
  closes_at?: Date | string | null;
  result_release?: string | null;
  results_released_at?: Date | string | null;
};

function timestamp(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const parsed = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

export function assignmentIsOpen(assignment: ScheduledAssignment, now = Date.now()): boolean {
  if (assignment.status !== 'active') return false;
  const opensAt = timestamp(assignment.opens_at);
  const closesAt = timestamp(assignment.closes_at ?? assignment.due_at);
  return (opensAt == null || opensAt <= now) && (closesAt == null || closesAt > now);
}

export function assignmentResultsReleased(assignment: ScheduledAssignment, now = Date.now()): boolean {
  const policy = assignment.result_release || 'immediate';
  if (policy === 'immediate') return true;
  if (policy === 'manual') return timestamp(assignment.results_released_at) != null;
  if (policy === 'after_close') {
    const closesAt = timestamp(assignment.closes_at ?? assignment.due_at);
    return assignment.status === 'closed' || (closesAt != null && closesAt <= now);
  }
  return false;
}

export function validResultRelease(value: unknown): value is AssignmentResultRelease {
  return value === 'immediate' || value === 'after_close' || value === 'manual';
}
