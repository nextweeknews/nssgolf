// Ranked seasons run three months, starting and ending on the first of a month at 10:00 US Central time.
// Each league is anchored on one season's end: NSS Season 14 ends January 1, 2027 and NSSR Season 1
// ends February 1, 2027; every other season is three months earlier or later per season.
const SEASON_END = {
  nss: { season: 14, year: 2027, month: 0 },
  resort: { season: 1, year: 2027, month: 1 },
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const CENTRAL_HOUR = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", hourCycle: "h23" });

// 10:00 in Chicago on the first of the month: 16:00 UTC under standard time, 15:00 UTC under daylight time.
function centralTen(year, month) {
  for (const offset of [6, 5]) {
    const date = new Date(Date.UTC(year, month, 1, 10 + offset));
    if (Number(CENTRAL_HOUR.format(date)) === 10) return date;
  }
  return new Date(Date.UTC(year, month, 1, 16));
}

function monthStart(index) {
  const year = Math.floor(index / 12);
  const month = index - year * 12;
  return { year, month, at: centralTen(year, month), label: `${MONTHS[month]} 1, ${year}` };
}

// The start and end of a league's season, each with its instant and a "[month] 1, [year]" label.
export function seasonDates(game, season) {
  const anchor = SEASON_END[game];
  if (!anchor || !Number.isInteger(season) || season < 1) return null;
  const end = anchor.year * 12 + anchor.month + 3 * (season - anchor.season);
  return { start: monthStart(end - 3), end: monthStart(end) };
}

// The moment in the visitor's own time, e.g. "January 1, 2027 at 10:00 AM"; being local, it needs no zone.
export function localDateTime(at, timeZone = undefined) {
  return new Intl.DateTimeFormat("en-US", {
    month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone,
  }).format(at);
}

// Time left as days, hours, minutes and seconds, or null once it has run out.
export function countdown(until, now = Date.now()) {
  const left = Math.floor((until - now) / 1000);
  if (left <= 0) return null;
  const days = Math.floor(left / 86400);
  const hours = Math.floor(left / 3600) % 24;
  const minutes = Math.floor(left / 60) % 60;
  const seconds = left % 60;
  const pad = value => String(value).padStart(2, "0");
  return `${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;
}
