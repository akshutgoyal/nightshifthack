// BUG (timezone-dependent): formats the calendar date in the machine's local timezone.
// In UTC (or UTC-negative zones) 2026-12-17T23:30Z is still the 17th, but in UTC+14 it is the 18th.
export function formatDateLabel(isoString) {
  const date = new Date(isoString);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
