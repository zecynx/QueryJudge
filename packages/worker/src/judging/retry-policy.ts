/** A pending background job/item older than this may have lost its queue
 * message. Manual retry endpoints reset and redispatch only rows past this
 * boundary; fresh pending work is left to the in-flight consumer. */
export const STALE_PENDING_MINUTES = 10;
