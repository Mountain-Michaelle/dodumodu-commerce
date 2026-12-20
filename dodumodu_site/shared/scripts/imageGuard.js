// Photos cannot be dragged out of the page (Firefox ignores the CSS rule, so this covers it). Saving from the menu (right-click, long-press)
// stays allowed on purpose: customers share product photos on WhatsApp.
document.addEventListener("dragstart", function (e) {
  if (e.target && e.target.tagName === "IMG") e.preventDefault();
});
