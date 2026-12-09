// A date input exposes its calendar day at UTC midnight. Build the boundary in the user's time zone.
function localMidnight(day: Date, offset: number) {
  const midnight = new Date(0);
  midnight.setHours(0, 0, 0, 0);
  return midnight.setFullYear(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + offset);
}

export function localDateRange(from: HTMLInputElement, through: HTMLInputElement) {
  const first = from.valueAsDate, last = through.valueAsDate;
  if (from.validity.badInput || through.validity.badInput || (from.value && !first) || (through.value && !last)) return;
  const start = first ? localMidnight(first, 0) : -Infinity;
  const until = last ? localMidnight(last, 1) : Infinity;
  if (start < until) return { start, until };
}
