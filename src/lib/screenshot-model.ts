// The vision model that reads screenshots, as a Vercel AI Gateway id. Switching models is this one line
// (e.g. "anthropic/claude-sonnet-5.5"): the request in server/data/screenshot-read.ts sends nothing model-specific.
export const SCREENSHOT_MODEL = "anthropic/claude-haiku-5.5";
