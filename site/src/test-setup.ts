/**
 * Global jsdom shims shared by every test file.
 *
 * jsdom intentionally does not implement scrolling; window.scrollTo exists but
 * throws a "Not implemented" virtual-console error when called, so every test
 * rendering a page that scrolls floods the output. Stub it plus the element
 * variant used by carousels and drawers.
 */
const noop = () => {}

if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'scrollTo', { value: noop, writable: true, configurable: true })
}

if (typeof Element !== 'undefined') {
  Object.defineProperty(Element.prototype, 'scrollTo', {
    value: noop,
    writable: true,
    configurable: true,
  })
}
