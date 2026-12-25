// Newsroom style: Dec. 14, 3:02 PM; March, April, May, June and July are not shortened.
const MONTHS = ["Jan.", "Feb.", "March", "April", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec."];

export function newsroomDay(date: Date): string {
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

export function newsroomTime(date: Date): string {
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

export function newsroomMonth(monthIndex: number): string {
  return MONTHS[monthIndex];
}
