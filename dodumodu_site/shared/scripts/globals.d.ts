// What the page puts on `window` (runtime config injected by the build, the Cloudflare Turnstile script) and a deliberately loose
// view of DOM elements. Scripts here look elements up by id/selector and then use them as the field they know them to be; checking
// that against the generic `Element` type produces hundreds of complaints that say nothing about OUR bugs. Loosening just those lets
// the checker report what matters: a misspelled name, an import that does not exist, a call with the wrong arguments.
export {};
declare global {
  interface Window {
    API_BASE?: string;
    IMAGE_DELIVERY_BASE?: string;
    IMAGE_MODE?: string;
    turnstile?: any;
    __turnstileLoaded?: () => void;
    [key: string]: any;
  }
  interface Element { dataset: DOMStringMap; disabled: boolean; value: string; name: string; checked: boolean; elements: any; focus(options?: FocusOptions): void; select(): void; style: CSSStyleDeclaration; hidden: boolean; type: string; options: any; selectedOptions: any }
  interface EventTarget { name: string; value: string; matches(selector: string): boolean; closest(selector: string): any; tagName: string; type: string; dataset: DOMStringMap }
  interface HTMLElement { elements: any; value: string; disabled: boolean; name: string; reset(): void }
  interface Element { content: string; offsetHeight: number; click(): void }
  /** apiClient attaches what the server said to the Error it throws. */
  interface Error { status?: number; fields?: any; code?: string; detail?: any; retryAfterSeconds?: number; contactUrl?: string }
  /** `(inputEl() || 0).value` is used as a null-safe read in turnstile.js. */
  interface Number { value?: string; content?: string }
}
