/** Per shot: one initial generation plus two fresh chat retries (kept short so a blocked shot does not stall the queue). */
export const OUTPUT_MISSING_MAX_RETRIES = 2;
export const OUTPUT_MISSING_MAX_ATTEMPTS = 1 + OUTPUT_MISSING_MAX_RETRIES;
export const OUTPUT_MISSING_RETRY_DELAY_MS = 5000;
