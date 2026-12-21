import { el, mount, formatBytes, formatDateTime } from "../dom.js";
import { api, ApiError, qs } from "../api.js";
import { watermarkBlob } from "../watermark.js";
import {
  adminTable, adminSearch, adminFilters, adminPagination, resultCount, statusBadge,
  actionButtons, toast, toastError, confirmDialog, errorState, adminImageUploader,
  listScaffold,
} from "../ui.js";

// The media library: everything that has ever been uploaded, and whether anything
// still points at it.

/**
 * "Product image on #42" -> a short label an operator can act on.
 *
 * Built from the server's `usedBy`, so it names the same attachment the delete
 * refusal would list. `text` throughout, never innerHTML: ownerId and source come
 * from the database, and an operator must not be able to inject markup by naming a
 * file.
 */
function referenceLabel(ref) {
  const source = typeof ref?.source === "string" ? ref.source : "unknown";
  const id = Number.isFinite(ref?.ownerId) ? ` #${ref.ownerId}` : "";
  return `${source}${id}`;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * The "protected" padlock: a closed lock, drawn as SVG (no image request, no font), white on a dark disc so it reads on any photo.
 * Built with createElementNS because el() makes HTML elements. aria-hidden: the words next to it carry the meaning.
 */
function lockIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "lock-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const shackle = document.createElementNS(SVG_NS, "path");
  shackle.setAttribute("d", "M8 11V8a4 4 0 0 1 8 0v3");
  shackle.setAttribute("class", "lock-shackle");
  const body = document.createElementNS(SVG_NS, "rect");
  body.setAttribute("x", "5"); body.setAttribute("y", "11"); body.setAttribute("width", "14"); body.setAttribute("height", "10");
  body.setAttribute("rx", "2.5"); body.setAttribute("class", "lock-body");
  const keyhole = document.createElementNS(SVG_NS, "circle");
  keyhole.setAttribute("cx", "12"); keyhole.setAttribute("cy", "16"); keyhole.setAttribute("r", "1.6"); keyhole.setAttribute("class", "lock-hole");
  svg.append(shackle, body, keyhole);
  return svg;
}

/**
 * Loads an image the way the storefront does (an <img>, so the Cloudflare rule treats it as an on-site view and returns the CLEAN file,
 * not the watermarked copy) and hands back a canvas-made blob. fetch() would be answered with the watermarked copy and the new copy
 * would be a watermark drawn over a watermark. The `?pc=1` keeps the browser's own cached copy of the normal address out of it.
 */
function loadOriginal(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) { reject(new Error("no canvas")); return; }
      ctx.drawImage(img, 0, 0);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no blob"))), "image/png");
    };
    img.onerror = () => reject(new Error("image not readable"));
    img.src = `${url}${url.includes("?") ? "&" : "?"}pc=1`;
  });
}
//
// The interesting rule is that an image in use cannot be deleted. Deleting an
// object a live product page still references leaves a broken image on a page
// customers are looking at, and the reference lives in several tables - so the
// server asks all of them, live, and returns what it found. This screen shows
// that list rather than keeping its own tally, which would go stale the moment
// somebody edited a product.

const IMAGE_BASE = (typeof window !== "undefined" && window.IMAGE_DELIVERY_BASE) || "/media";

export function mediaView({ shell, identity }) {
  const state = { page: 1, pageSize: 50, q: "", filter: "" };
  // The images ticked for Protect / Open. Kept across pages and searches until cleared, so a selection can be built up.
  const selected = new Map();
  let host;
  let ui;
  let bar;
  let lastRows = [];

  const can = (permission) => (identity?.permissions || []).includes(permission);

  async function load() {
    try {
      const data = await ui.load((signal) => api.get(`/media${qs({
        q: state.q, filter: state.filter, page: state.page, pageSize: state.pageSize,
      })}`, signal), { pending: "Loading media…" });
      if (!data) return;
      render(data);
    } catch (err) {
      ui.results(errorState(err, load));
    }
  }

  function renderBar() {
    if (!bar) return;
    const count = selected.size;
    const busy = bar.dataset.busy === "1";
    bar.replaceChildren(
      el("span", { class: "select-count", text: count ? `${count} selected` : "Tick images to protect them or leave them open" }),
      el("button", { type: "button", class: "btn secondary", text: "Select this page", disabled: busy, onclick: () => {
        for (const row of lastRows) selected.set(row.id, row);
        renderBar(); markRows();
      } }),
      count ? el("button", { type: "button", class: "btn", text: "Protect selected", disabled: busy, onclick: (e) => changeProtection(true, e.currentTarget) }) : null,
      count ? el("button", { type: "button", class: "btn secondary", text: "Leave selected open", disabled: busy, onclick: (e) => changeProtection(false, e.currentTarget) }) : null,
      count ? el("button", { type: "button", class: "btn secondary", text: "Clear", disabled: busy, onclick: () => { selected.clear(); renderBar(); markRows(); } }) : null);
  }

  /** Ticks the boxes that match the selection without re-rendering (and so without losing the scroll position). */
  function markRows() {
    for (const box of host.querySelectorAll("input[data-select-id]")) box.checked = selected.has(Number(box.dataset.selectId));
  }

  /**
   * Protects (draws the watermarked copy here in the browser and uploads it) or opens (the server makes a plain copy) every selected image,
   * one at a time so a slow connection is never asked for many large images at once. A failure on one image never stops the rest.
   */
  async function changeProtection(protect, button) {
    const rows = Array.from(selected.values());
    const ok = await confirmDialog({
      title: protect ? `Protect ${rows.length} image${rows.length === 1 ? "" : "s"}?` : `Leave ${rows.length} image${rows.length === 1 ? "" : "s"} open?`,
      confirmLabel: protect ? "Protect" : "Leave open",
      body: el("p", { text: protect
        ? "Opening the image link directly will show a copy with the \u201cdodumo stores\u201d watermark. Pages on your storefront are not affected. Keep this tab open until it finishes."
        : "Opening the image link directly will show the clean image. Pages on your storefront are not affected." }),
    });
    if (!ok) return;
    bar.dataset.busy = "1";
    renderBar();
    let done = 0;
    let failed = 0;
    try {
      for (const row of rows) {
        try {
          const form = new FormData();
          form.append("protected", protect ? "true" : "false");
          if (protect) {
            const twin = await watermarkBlob(await loadOriginal(`${IMAGE_BASE}/${row.r2Key}`));
            if (!twin) throw new Error("no copy");
            form.append("watermark", new File([twin], "wm.webp", { type: "image/webp" }));
          }
          await api.putUpload(`/media/${row.id}/protection`, form);
          selected.delete(row.id);
          done++;
        } catch {
          failed++;
        }
        button.textContent = `Working… ${done + failed}/${rows.length}`;
      }
      toast(`${protect ? "Protected" : "Left open"}: ${done}${failed ? `, ${failed} could not be changed (still selected)` : ""}`, failed ? "error" : "success", 8000);
    } catch (err) {
      toastError(err);
    } finally {
      bar.dataset.busy = "0";
      load();
    }
  }

  function render({ media, page }) {
    lastRows = media;
    renderBar();
    ui.results(
      el("div", { class: "list-summary" }, resultCount({ page, noun: "image" })),
      adminTable({
        caption: "Media",
        rows: media,
        rowKey: (row) => row.id,
        columns: [
          can("media:write") ? { label: "Select", className: "col-check", render: ({ row }) => el("input", {
            type: "checkbox", class: "checkbox", "aria-label": `Select ${row.r2Key}`, dataset: { selectId: String(row.id) },
            checked: selected.has(row.id),
            onchange: (e) => { if (e.currentTarget.checked) selected.set(row.id, row); else selected.delete(row.id); renderBar(); },
          }) } : null,
          { label: "Preview", className: "col-thumb", render: ({ row }) => el("span", { class: "thumb-wrap" },
            el("img", { class: "thumb", src: `${IMAGE_BASE}/${row.r2Key}`, alt: "", loading: "lazy", width: 48, height: 48 }),
            row.isProtected ? el("span", { class: "lock-badge", title: "Protected" }, lockIcon()) : null) },
          { label: "Protection", render: ({ row }) => el("span", { class: row.isProtected ? "protect-chip is-protected" : "protect-chip", text: row.isProtected ? "Protected" : "Open" }) },
          { label: "Storage key", render: ({ row }) => el("code", { class: "reference", text: row.r2Key }) },
          { label: "Type", render: ({ row }) => el("span", { class: "muted", text: row.contentType || "—" }) },
          { label: "Size", className: "col-num", render: ({ row }) => formatBytes(row.byteSize) },
          { label: "Dimensions", className: "col-num", render: ({ row }) => (row.width && row.height ? `${row.width}×${row.height}` : "—") },
          { label: "In use", render: ({ row }) => statusBadge(row.inUse ? "active" : "unused", row.inUse ? "In use" : "Unused") },
          // WHO uses it. "In use" alone makes an operator open every product to
          // find out; this names the attachment the server already resolved, and
          // it is the same data the delete refusal cites, so the two agree.
          {
            label: "Used by",
            render: ({ row }) => {
              const used = Array.isArray(row.usedBy) ? row.usedBy : [];
              if (used.length === 0) return el("span", { class: "muted", text: "—" });
              const shown = used.slice(0, 3).map((ref) => el("span", { class: "chip", text: referenceLabel(ref) }));
              if (used.length > 3) {
                shown.push(el("span", { class: "chip muted", text: `+${used.length - 3} more` }));
              }
              return el("div", { class: "chips" }, shown);
            },
          },
          { label: "Uploaded", className: "col-when", render: ({ row }) => el("span", { class: "nowrap", text: formatDateTime(row.createdAt) }) },
          { label: "Actions", className: "col-actions", render: ({ row }) => actionButtons(
            can("media:write")
              ? [{ label: "Delete", danger: true, onSelect: () => remove(row) }]
              : [],
          ) },
        ].filter(Boolean),
      }),
      adminPagination({
        page,
        onPage: (n) => { state.page = n; load(); },
        onPageSize: (n) => { state.pageSize = n; state.page = 1; load(); },
      }));
  }

  /**
   * Deleting is refused while the key is referenced, and the refusal names where.
   * That answer comes from the server's live reference query, so it is the truth
   * rather than a flag some other screen was supposed to keep in step.
   */
  async function remove(row) {
    const ok = await confirmDialog({
      title: "Delete this image?",
      danger: true,
      requireText: "DELETE",
      confirmLabel: "Delete image",
      body: el("div", {},
        el("p", {}, "This removes the stored file and its registry row."),
        el("p", { class: "muted", text: "If a product, category or testimonial still points at it, the server refuses and lists what is using it." })),
    });
    if (!ok) return;

    try {
      await api.del(`/media/${row.id}`);
      toast("Image deleted", "success");
      load();
    } catch (err) {
      if (err instanceof ApiError && err.isConflict) {
        const references = Array.isArray(err.current?.references) ? err.current.references : [];
        await confirmDialog({
          title: "This image is still in use",
          confirmLabel: "Understood",
          body: references.length
            ? el("div", {},
              el("p", { text: err.message }),
              el("ul", { class: "dialog-list" }, references.map((ref) => el("li", { text: ref.source }))))
            : el("p", { text: err.message }),
        });
        return;
      }
      toastError(err);
    }
  }

  /** Asks the image domain for the newest image the way a direct open does, and says whether the Cloudflare rule is turning it into the watermarked copy. */
  async function checkProtection(button) {
    button.disabled = true;
    try {
      // An OPEN image's twin is a plain copy, which is exactly what a direct open returns with or without the rule, so only a protected
      // image can show whether the rule is working.
      const { media } = await api.get(`/media${qs({ page: 1, pageSize: 50 })}`);
      const pick = (media || []).find((row) => row.isProtected);
      const key = pick && pick.r2Key;
      if (!key) { toast("Protect an image first (tick one, then Protect selected), then check.", "error", 9000); return; }
      const copyKey = `${key.replace(/\.[^./]+$/, "")}.wm.webp`;
      const [plain, copy] = await Promise.all(
        [key, copyKey].map((k) => fetch(`${IMAGE_BASE}/${k}`, { cache: "no-store" }).then(async (r) => ({ ok: r.ok, size: r.ok ? (await r.blob()).size : 0 }))));
      if (!copy.ok) toast("This image has no watermarked copy yet. Tick it and choose Protect selected.", "error", 9000);
      else if (plain.ok && plain.size === copy.size) toast("Protection is on: a direct open of the image link returns the watermarked copy.", "success", 9000);
      else toast("The watermarked copy exists, but the Cloudflare rule is not turning direct opens into it yet. See docs/image-protection.md.", "error", 12000);
    } catch (err) {
      toast("Could not check: the browser was not allowed to read the image address from here.", "error", 9000);
    } finally {
      button.disabled = false;
    }
  }

  return {
    start() {
      host = el("div", { class: "list" });
      mount(shell.content,
        el("div", { class: "list-panel" },
          el("div", { class: "list-head" },
            el("h2", { class: "list-title", text: "Uploaded images" }),
            can("media:write") ? el("button", { type: "button", class: "btn secondary", text: "Check protection", onclick: (e) => checkProtection(e.currentTarget) }) : null,
            can("media:write") ? adminImageUploader({
              onUploaded: () => { toast("Image uploaded", "success"); load(); },
            }) : null),
          can("media:write") ? (bar = el("div", { class: "select-bar", role: "toolbar", "aria-label": "Image protection" })) : null,
          host));
      renderBar();
      // Built once. Rebuilding these on every render() is what closed the search
      // box after each pause.
      ui = listScaffold(host);
      mount(ui.controls,
        adminSearch({
          value: state.q, placeholder: "Search storage key",
          onSearch: (value) => { state.q = value; state.page = 1; load(); },
        }),
        adminFilters({
          value: { filter: state.filter },
          // "" (the primitive's own first option) is the no-filter state; a view
          // default of "all" would read as applied and show Clear filters on load.
          filters: [{ key: "filter", label: "Show", options: [
            { value: "unattached", label: "Never attached" },
            { value: "unused", label: "Not referenced" },
          ] }],
          onChange: (next) => { state.filter = next.filter || ""; state.page = 1; load(); },
        }));
      load();
    },
  };
}
