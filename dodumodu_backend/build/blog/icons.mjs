// Small, reusable icon set for pages that do not carry the storefront sprite's social icons: ONE hidden <svg> of symbols per page,
// referenced with <use>. Stroke icons follow currentColor; brand glyphs are filled. Add a symbol here and every page that calls
// iconSprite() / icon() can use it.
const STROKE = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'
const SYMBOLS = {
  share: `<symbol id="i-share" viewBox="0 0 24 24" ${STROKE}><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></symbol>`,
  mail: `<symbol id="i-mail" viewBox="0 0 24 24" ${STROKE}><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/></symbol>`,
  tag: `<symbol id="i-tag" viewBox="0 0 24 24" ${STROKE}><path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.3"/></symbol>`,
  whatsapp: '<symbol id="i-whatsapp" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2.5a9.4 9.4 0 0 0-8.1 14.2L2.5 21.5l4.9-1.3A9.4 9.4 0 1 0 12 2.5zm0 1.9a7.5 7.5 0 1 1-3.9 13.9l-.3-.2-2.9.8.8-2.8-.2-.3A7.5 7.5 0 0 1 12 4.4zM8.7 7.6c-.2 0-.5.1-.7.4-.3.4-.9 1-.9 2.300 0 1.300.9 2.500 1 2.700.1.200 1.900 3 4.700 4.100 2.300.9 2.800.7 3.300.7.500-.1 1.600-.7 1.800-1.300.2-.6.2-1.200.2-1.300-.1-.1-.2-.2-.5-.3l-1.700-.8c-.2-.1-.4-.1-.6.1l-.7.9c-.1.200-.3.200-.5.100-.9-.4-1.800-1-2.500-1.800-.6-.6-1-1.300-1.100-1.500-.1-.2 0-.3.1-.4l.4-.5c.1-.1.2-.3.200-.4.1-.1 0-.3 0-.4l-.8-1.900c-.2-.5-.4-.5-.6-.5z"/></symbol>',
  facebook: '<symbol id="i-facebook" viewBox="0 0 24 24"><path fill="currentColor" d="M13.5 21v-8h2.7l.4-3.2h-3.1V7.800c0-.9.3-1.500 1.600-1.500h1.700V3.400c-.3 0-1.300-.1-2.400-.1-2.400 0-4 1.400-4 4.100v2.400H7.700V13h2.700v8h3.100z"/></symbol>',
  x: '<symbol id="i-x" viewBox="0 0 24 24"><path fill="currentColor" d="M17.500 3h2.900l-6.300 7.300L21.500 21h-5.800l-4.500-6-5.200 6H3.100l6.700-7.800L2.800 3h6l4.100 5.500L17.500 3zm-1 16.300h1.600L7.600 4.600H5.900l10.600 14.700z"/></symbol>',
}
export const iconSprite = (names = Object.keys(SYMBOLS)) => `<svg class="ic-defs" width="0" height="0" aria-hidden="true" focusable="false">${names.map((n) => SYMBOLS[n]).join('')}</svg>`
export const icon = (name, cls = '') => `<svg class="ic${cls ? ` ${cls}` : ''}" aria-hidden="true" focusable="false" width="20" height="20"><use href="#i-${name}" xlink:href="#i-${name}"/></svg>`
