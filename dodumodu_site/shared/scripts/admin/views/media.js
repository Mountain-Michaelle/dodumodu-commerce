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
  let host;
  let ui;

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

  function render({ media, page }) {
    ui.results(
      el("div", { class: "list-summary" }, resultCount({ page, noun: "image" })),
      adminTable({
        caption: "Media",
        rows: media,
        rowKey: (row) => row.id,
        columns: [
          { label: "Preview", className: "col-thumb", render: ({ row }) => el("img", {
            class: "thumb", src: `${IMAGE_BASE}/${row.r2Key}`, alt: "", loading: "lazy", width: 48, height: 48,
          }) },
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
        ],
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

  /**
   * Gives every image uploaded before watermarks existed its watermarked copy. The copy is drawn here, in the browser, and is only ever
   * served when someone opens the image link directly (docs/image-protection.md). Safe to run again: it just replaces the copies.
   */
  async function protectAll(button) {
    const ok = await confirmDialog({
      title: "Add watermarked copies to existing images?",
      confirmLabel: "Start",
      body: el("p", { text: "Each image is downloaded, a watermarked copy is made in this browser and uploaded next to it. Nothing on the storefront changes. Keep this tab open until it finishes." }),
    });
    if (!ok) return;
    button.disabled = true;
    let done = 0;
    let failed = 0;
    try {
      for (let page = 1; ; page++) {
        const data = await api.get(`/media${qs({ page, pageSize: 100 })}`);
        for (const row of data.media) {
          try {
            const res = await fetch(`${IMAGE_BASE}/${row.r2Key}`, { cache: "no-store" });
            const twin = res.ok ? await watermarkBlob(await res.blob()) : null;
            if (!twin) throw new Error("no copy");
            const form = new FormData();
            form.append("watermark", new File([twin], "wm.webp", { type: "image/webp" }));
            await api.putUpload(`/media/${row.id}/watermark`, form);
            done++;
          } catch {
            failed++;
          }
          button.textContent = `Protecting… ${done + failed}`;
        }
        if (page >= (data.page?.totalPages || 1)) break;
      }
      toast(`Watermarked copies: ${done} made${failed ? `, ${failed} could not be made` : ""}`, failed ? "error" : "success", 8000);
    } catch (err) {
      toastError(err);
    } finally {
      button.disabled = false;
      button.textContent = "Protect existing images";
    }
  }

  /** Asks the image domain for the newest image the way a direct open does, and says whether the Cloudflare rule is turning it into the watermarked copy. */
  async function checkProtection(button) {
    button.disabled = true;
    try {
      const { media } = await api.get(`/media${qs({ page: 1, pageSize: 1 })}`);
      const key = media && media[0] && media[0].r2Key;
      if (!key) { toast("Upload an image first", "error"); return; }
      const copyKey = `${key.replace(/\.[^./]+$/, "")}.wm.webp`;
      const [plain, copy] = await Promise.all(
        [key, copyKey].map((k) => fetch(`${IMAGE_BASE}/${k}`, { cache: "no-store" }).then(async (r) => ({ ok: r.ok, size: r.ok ? (await r.blob()).size : 0 }))));
      if (!copy.ok) toast("This image has no watermarked copy yet. Use “Protect existing images”.", "error", 9000);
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
            can("media:write") ? el("button", { type: "button", class: "btn secondary", text: "Protect existing images", onclick: (e) => protectAll(e.currentTarget) }) : null,
            can("media:write") ? el("button", { type: "button", class: "btn secondary", text: "Check protection", onclick: (e) => checkProtection(e.currentTarget) }) : null,
            can("media:write") ? adminImageUploader({
              onUploaded: () => { toast("Image uploaded", "success"); load(); },
            }) : null),
          host));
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
