// Entry of the separate "check" file (check.<hash>.min.js): the whole bot-check module, kept OUT of the main bundle so the
// page's own script is smaller. turnstileLazy.js (in the main bundle) fetches this file on the first selection in the form.
import * as core from "./turnstile.js";
window.__turnstileCore = core;
