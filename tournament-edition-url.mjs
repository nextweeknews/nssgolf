// Existing tournament bookmarks without a year open the 2026 edition.
export function tournamentEditionFromSearch(search) {
  return new URLSearchParams(search).get("year") || "2026";
}

export function tournamentEditionUrl(path, edition) {
  return path + "?" + new URLSearchParams({ year: edition });
}
