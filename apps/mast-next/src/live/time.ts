/** How long ago, in the shortest plain words: "4 m", "3 h", "2 d". */
export const ago = (t: number | null | undefined) => {
  if (!t) return "";
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  if (m < 1) return "now";
  return m < 60 ? `${m} m` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};
