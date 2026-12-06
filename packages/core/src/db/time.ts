/** Whole-second Date. SQLite stores unix seconds and PG timestamptz is
 *  declared with precision 0; truncating here keeps both dialects equal. */
export function dbNow(): Date {
  return new Date(Math.floor(Date.now() / 1000) * 1000);
}
