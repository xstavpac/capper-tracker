// The vision model that reads screenshots, as an Anthropic model id. Switching models is this one line
// (e.g. "claude-sonnet-5-5"): the request in server/data/screenshot-read.ts sends nothing model-specific.
export const SCREENSHOT_MODEL = "claude-haiku-5-5";
