import { el, mount, clipped } from "../dom.js";
import { api, ApiError, qs } from "../api.js";
import {
  adminTable, adminPagination, adminField, fieldset, saveBar, readForm, applyFieldErrors, actionButtons, statusBadge,
  toast, toastError, openModal, errorState, adminImageUploader, adminImagePicker, imageBase, resultCount, listScaffold, confirmDialog,
} from "../ui.js";

// Blog. Articles are written here, stored in Neon, and published as static pages by the storefront build.
//
// What the operator sees is the WORKING COPY. "Publish" freezes it (server side) and asks for a site rebuild; until then the
// public page is unchanged. The server sanitises every save, so this editor is a convenience, never the security boundary:
// the article HTML shown back after a save is the server's cleaned version.
//
// The rich editor is a contenteditable field. Its HTML is never assigned raw: loaded content goes through `inertInto` (parsed in an
// inert document, unsafe elements and event/style attributes removed) before it enters the page.

const STATUS = { draft: ["unprocessed", "Draft"], published: ["active", "Published"], archived: ["inactive", "Archived"] };
const UNSAFE = "script,style,iframe,object,embed,link,meta,form,input,button,textarea,select,svg,math,base";

function inertInto(target, html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
  for (const bad of doc.querySelectorAll(UNSAFE)) bad.remove();
  for (const node of doc.body.querySelectorAll("*")) {
    for (const attr of [...node.attributes]) if (/^on/i.test(attr.name) || attr.name === "style") node.removeAttribute(attr.name);
  }
  target.textContent = "";
  while (doc.body.firstChild) target.append(document.adoptNode(doc.body.firstChild));
}

const csv = (value) => String(value || "").split(",").map((s) => s.trim()).filter(Boolean);

export function blogView({ shell, identity }) {
  let host;
  let ui;
  let groups = [];
  const state = { page: 1, pageSize: 20, search: "", status: "" };
  const can = (permission) => (identity?.permissions || []).includes(permission);

  async function loadGroups() {
    try { groups = (await api.get("/blog/groups")).categories || []; } catch { groups = []; }
  }

  async function load() {
    try {
      const data = await ui.load((signal) => api.get(`/blog${qs({
        page: state.page, pageSize: state.pageSize, search: state.search || undefined, status: state.status || undefined, sort: "updatedAt", order: "desc",
      })}`, signal), { pending: "Loading articles…" });
      if (data) render(data);
    } catch (err) { ui.results(errorState(err, load)); }
  }

  function render({ posts, page }) {
    ui.results(
      el("div", { class: "list-summary" }, resultCount({ page, noun: "article" })),
      adminTable({
        caption: "Articles",
        rows: posts || [],
        rowKey: (row) => row.id,
        onRowClick: (row) => openEditor(row.id),
        empty: "No articles yet. Press “+ New article” to write the first one.",
        columns: [
          { label: "Title", render: ({ row }) => clipped(row.title || "(untitled)", { class: "strong" }) },
          { label: "Status", render: ({ row }) => statusBadge(STATUS[row.status]?.[0] || "inactive", STATUS[row.status]?.[1] || row.status) },
          { label: "Address", render: ({ row }) => el("span", { class: "muted", text: `/blog/${row.slug}/` }) },
          { label: "Home", render: ({ row }) => el("span", { class: "muted", text: row.featured ? `Featured #${row.featuredOrder}` : "" }) },
          { label: "Updated", render: ({ row }) => el("span", { class: "muted", text: String(row.updatedAt || "").slice(0, 10) }) },
          { label: "Actions", className: "col-actions", render: ({ row }) => actionButtons([{ label: "Edit", onSelect: () => openEditor(row.id) }]) },
        ],
      }),
      adminPagination({
        page, pageSizeOptions: [20, 50, 100],
        onPage: (n) => { state.page = n; load(); },
        onPageSize: (n) => { state.pageSize = n; state.page = 1; load(); },
      }));
  }

  async function createArticle() {
    const title = window.prompt("Working title for the new article");
    if (!title || !title.trim()) return;
    try {
      const data = await api.post("/blog", { title: title.trim() });
      toast("Draft created", "success");
      load();
      openEditor(data.post.id);
    } catch (err) { toastError(err); }
  }

  async function openEditor(id) {
    let data;
    try { data = await api.get(`/blog/${id}`); } catch (err) { toastError(err); return; }
    let post = data.post;
    const featuredMax = data.featuredMax || 5;
    const intents = data.intents || [];
    const body = el("div");
    const modal = openModal({ title: post.title || "Article", render: () => body, width: "wide" });

    let cover = post.coverR2Key ? { r2Key: post.coverR2Key, width: post.coverWidth, height: post.coverHeight, variants: post.coverVariants || [] } : null;
    let videos = (post.videos || []).map((v) => ({ ...v, url: v.url || (v.provider === "youtube" ? `https://www.youtube.com/watch?v=${v.videoId}` : `https://vimeo.com/${v.videoId}`) }));

    // ---- rich text ----
    const editor = el("div", { class: "rte prose", contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": "Article body" });
    inertInto(editor, post.bodyHtml);
    const source = el("textarea", { class: "input textarea rte-source", rows: 14, hidden: true, "aria-label": "Article HTML" });
    let sourceMode = false;
    const run = (cmd, arg) => { editor.focus(); document.execCommand(cmd, false, arg); scheduleCheck(); };
    const tool = (label, title, fn) => el("button", { class: "button button-small", type: "button", text: label, title, onclick: fn });
    const toolbar = el("div", { class: "rte-bar", role: "toolbar", "aria-label": "Formatting" },
      tool("H2", "Section heading", () => run("formatBlock", "h2")),
      tool("H3", "Sub-heading", () => run("formatBlock", "h3")),
      tool("P", "Paragraph", () => run("formatBlock", "p")),
      tool("B", "Bold", () => run("bold")),
      tool("I", "Italic", () => run("italic")),
      tool("• List", "Bulleted list", () => run("insertUnorderedList")),
      tool("1. List", "Numbered list", () => run("insertOrderedList")),
      tool("Quote", "Quote", () => run("formatBlock", "blockquote")),
      tool("Link", "Link", () => { const u = window.prompt("Address (https://…, /page/, mailto:)"); if (u) run("createLink", u.trim()); }),
      tool("Unlink", "Remove link", () => run("unlink")),
      tool("HTML", "Edit the HTML directly", () => {
        sourceMode = !sourceMode;
        if (sourceMode) { source.value = editor.innerHTML; source.hidden = false; editor.hidden = true; }
        else { inertInto(editor, source.value); source.hidden = true; editor.hidden = false; }
      }));
    const currentHtml = () => (sourceMode ? source.value : editor.innerHTML);

    // inline image: alt text is mandatory, because an image without it cannot be published
    const imgAlt = el("input", { class: "input", type: "text", placeholder: "Image description (alt text, required)", maxlength: 300 });
    const imgCap = el("input", { class: "input", type: "text", placeholder: "Caption (optional)", maxlength: 300 });
    const insertImage = (media) => {
      if (!media) return;
      const alt = imgAlt.value.trim();
      if (!alt) { toast("Describe the image first (alt text)", "error"); return; }
      const fig = document.createElement("figure");
      const img = document.createElement("img");
      img.setAttribute("src", `${imageBase()}/${media.r2Key}`);
      img.setAttribute("alt", alt);
      if (media.width && media.height) { img.setAttribute("width", String(media.width)); img.setAttribute("height", String(media.height)); }
      fig.append(img);
      if (imgCap.value.trim()) { const cap = document.createElement("figcaption"); cap.textContent = imgCap.value.trim(); fig.append(cap); }
      if (sourceMode) source.value += fig.outerHTML; else editor.append(fig);
      imgAlt.value = ""; imgCap.value = "";
      scheduleCheck();
    };
    const imageBar = el("div", { class: "rte-images" }, imgAlt, imgCap,
      adminImageUploader({ label: "Upload & insert", onUploaded: (media, dims) => insertImage({ ...media, width: dims?.width || media.width, height: dims?.height || media.height }) }),
      adminImagePicker({ label: "Insert uploaded image", title: "Choose the image to insert", max: 1, onSelect: ([m]) => insertImage(m) }));

    // ---- cover ----
    const coverBox = el("div", { class: "field-row" });
    const paintCover = () => mount(coverBox,
      el("div", { class: "uploader-row" },
        cover ? el("div", { class: "image-preview" }, el("img", { class: "picker-thumb", src: `${imageBase()}/${cover.r2Key}`, alt: "", loading: "lazy" })) : el("span", { class: "muted", text: "No cover image" }),
        adminImageUploader({ label: cover ? "Change cover" : "Upload cover", onUploaded: (m, d) => { cover = { r2Key: m.r2Key, width: d?.width || m.width || null, height: d?.height || m.height || null, variants: [] }; paintCover(); scheduleCheck(); } }),
        adminImagePicker({ label: "Reuse uploaded", title: "Choose the cover image", max: 1, onSelect: ([m]) => { if (m) { cover = { r2Key: m.r2Key, width: m.width || null, height: m.height || null, variants: [] }; paintCover(); scheduleCheck(); } } }),
        cover ? el("button", { class: "button button-small", type: "button", text: "Remove", onclick: () => { cover = null; paintCover(); scheduleCheck(); } }) : null));
    paintCover();

    // ---- videos (YouTube / Vimeo links only; shown as our own thumbnail that links out, no third-party script) ----
    const videoBox = el("div", { class: "video-list" });
    const paintVideos = () => mount(videoBox,
      ...videos.map((v, i) => el("div", { class: "video-row" },
        el("input", { class: "input", type: "url", placeholder: "YouTube or Vimeo address", value: v.url || "", oninput: (e) => { v.url = e.target.value; } }),
        el("input", { class: "input", type: "text", placeholder: "Title", value: v.title || "", oninput: (e) => { v.title = e.target.value; } }),
        el("input", { class: "input", type: "text", placeholder: "Thumbnail description (alt)", value: v.thumbAlt || "", oninput: (e) => { v.thumbAlt = e.target.value; } }),
        el("div", { class: "uploader-row" },
          v.thumbKey ? el("img", { class: "picker-thumb", src: `${imageBase()}/${v.thumbKey}`, alt: "", loading: "lazy" }) : el("span", { class: "muted", text: "No thumbnail" }),
          adminImageUploader({ label: "Thumbnail", onUploaded: (m, d) => { v.thumbKey = m.r2Key; v.thumbWidth = d?.width || m.width || null; v.thumbHeight = d?.height || m.height || null; paintVideos(); } }),
          el("button", { class: "button button-small", type: "button", text: "Remove video", onclick: () => { videos.splice(i, 1); paintVideos(); } })))),
      videos.length < 10 ? el("button", { class: "button button-small", type: "button", text: "+ Add video", onclick: () => { videos.push({ url: "", title: "", thumbAlt: "" }); paintVideos(); } }) : null);
    paintVideos();

    // ---- SEO checklist: advice from the server (one source of truth), never a score ----
    const checkBox = el("div", { class: "seo-checks", "aria-live": "polite" });
    let timer = null;
    let seq = 0;
    function scheduleCheck() { clearTimeout(timer); timer = setTimeout(runCheck, 900); }
    async function runCheck() {
      const mine = ++seq;
      try {
        const res = await api.post("/blog/seo-check", { ...collect(), id: post.id });
        if (mine !== seq) return;
        const groupsMap = {};
        for (const c of res.checks || []) (groupsMap[c.group] = groupsMap[c.group] || []).push(c);
        mount(checkBox,
          el("p", { class: "hint", text: "Advice for readers and search engines. Nothing here is a score, and writing naturally beats hitting every tick." }),
          ...Object.entries(groupsMap).map(([group, list]) => el("div", { class: "seo-group" },
            el("h4", { text: group }),
            el("ul", {}, ...list.map((c) => el("li", { class: `seo-${c.status}` },
              el("strong", { text: ({ pass: "✓ ", warn: "! ", fail: "✕ ", info: "i " })[c.status] + c.label }),
              c.detail ? el("span", { class: "muted", text: ` — ${c.detail}` }) : null))))));
      } catch { /* advice only: a failed check must never get in the way of writing */ }
    }

    // ---- form ----
    const form = el("form", { class: "form", onsubmit: (e) => e.preventDefault() },
      post.live ? el("p", { class: "hint" }, `Live at ${post.livePath}. `, post.hasUnpublishedChanges ? "You have changes that are not published yet." : "No unpublished changes.") : null,
      fieldset({ legend: "Article", columns: 1, fields: [
        adminField({ name: "title", label: "Title", value: post.title }),
        adminField({ name: "slug", label: "Address (slug)", value: post.slug, hint: post.live ? "Changing a live article’s address keeps the old one redirecting to the new one." : "Lower-case words and hyphens." }),
        adminField({ name: "excerpt", label: "Summary (shown on cards and as the opening line)", type: "textarea", rows: 3, value: post.excerpt }),
      ] }),
      el("div", { class: "field" }, el("span", { class: "field-label", text: "Body" }), toolbar, editor, source, imageBar,
        el("p", { class: "field-error", dataset: { errorFor: "bodyHtml" } })),
      fieldset({ legend: "Cover image", columns: 1, fields: [coverBox, adminField({ name: "coverAlt", label: "Cover description (alt text)", value: post.coverAlt })] }),
      fieldset({ legend: "Videos", columns: 1, fields: [videoBox] }),
      fieldset({ legend: "Organise", columns: 2, fields: [
        adminField({ name: "categoryId", label: "Category", type: "select", value: post.categoryId ?? "", options: [{ value: "", label: "— none —" }, ...groups.map((g) => ({ value: g.id, label: g.name }))] }),
        adminField({ name: "newCategory", label: "…or a new category", value: "", placeholder: "e.g. Skincare tips" }),
        adminField({ name: "tags", label: "Tags (comma separated)", value: (post.tags || []).join(", ") }),
        adminField({ name: "authorName", label: "Author", value: post.authorName }),
        adminField({ name: "authorRole", label: "Author role", value: post.authorRole }),
      ] }),
      fieldset({ legend: "Search intent", columns: 2, fields: [
        adminField({ name: "searchIntent", label: "What is the reader trying to do?", type: "select", value: post.searchIntent || "", options: [{ value: "", label: "— choose —" }, ...intents.map((i) => ({ value: i, label: i }))] }),
        adminField({ name: "focusQuery", label: "Main search phrase", value: post.focusQuery, hint: "One natural phrase a person would type. Use it where it fits, not everywhere." }),
        adminField({ name: "relatedTerms", label: "Related phrases (comma separated)", value: (post.relatedTerms || []).join(", ") }),
      ] }),
      fieldset({ legend: "Products", columns: 2, fields: [
        adminField({ name: "relatedProducts", label: "Related products (slugs, comma separated)", value: (post.relatedProducts || []).join(", ") }),
        adminField({ name: "ctaProductSlug", label: "Call-to-action product (slug)", value: post.ctaProductSlug }),
        adminField({ name: "ctaText", label: "Call-to-action text", value: post.ctaText }),
      ] }),
      fieldset({ legend: "Search appearance", columns: 1, fields: [
        adminField({ name: "seoTitle", label: "SEO title (about 50–60 characters, unique)", value: post.seoTitle }),
        adminField({ name: "seoDescription", label: "SEO description (about 120–160 characters, unique)", type: "textarea", rows: 2, value: post.seoDescription }),
        adminField({ name: "canonicalUrl", label: "Canonical address (only if the original lives elsewhere)", value: post.canonicalUrl, placeholder: "https://…" }),
        adminField({ name: "indexable", label: "Let search engines index this article", type: "checkbox", value: post.indexable !== false }),
      ] }),
      fieldset({ legend: "Homepage", columns: 2, fields: [
        adminField({ name: "featured", label: `Feature on the homepage (up to ${featuredMax})`, type: "checkbox", value: post.featured }),
        adminField({ name: "featuredOrder", label: "Order (smaller first)", type: "number", value: post.featuredOrder ?? 0, min: 0, step: 1 }),
      ] }),
      el("details", { class: "seo-panel", open: true }, el("summary", { text: "Search checklist" }), checkBox));
    form.addEventListener("input", scheduleCheck);

    function collect() {
      const v = readForm(form);
      return {
        slug: v.slug || "", title: v.title || "", excerpt: v.excerpt || "", bodyHtml: currentHtml(),
        categoryId: v.categoryId ? Number(v.categoryId) : null, tags: csv(v.tags),
        authorName: v.authorName || "", authorRole: v.authorRole || "", searchIntent: v.searchIntent || "", focusQuery: v.focusQuery || "", relatedTerms: csv(v.relatedTerms),
        cover: cover ? { r2Key: cover.r2Key, width: cover.width || null, height: cover.height || null, variants: cover.variants || [] } : null, coverAlt: v.coverAlt || "",
        videos: videos.filter((x) => (x.url || "").trim()).map((x) => ({ url: x.url, title: x.title || "", thumbKey: x.thumbKey || "", thumbAlt: x.thumbAlt || "", thumbWidth: x.thumbWidth || null, thumbHeight: x.thumbHeight || null, description: x.description || "" })),
        relatedProducts: csv(v.relatedProducts), ctaProductSlug: v.ctaProductSlug || "", ctaText: v.ctaText || "",
        seoTitle: v.seoTitle || "", seoDescription: v.seoDescription || "", canonicalUrl: v.canonicalUrl || "",
        indexable: Boolean(v.indexable), featured: Boolean(v.featured), featuredOrder: Number(v.featuredOrder) || 0,
      };
    }

    async function save() {
      try {
        const nc = (readForm(form).newCategory || "").trim();
        let payload = collect();
        if (nc) {
          const made = await api.post("/blog/groups", { name: nc });
          payload.categoryId = made.category.id;
          await loadGroups();
        }
        const res = await api.put(`/blog/${post.id}`, { ...payload, expectedUpdatedAt: post.updatedAt ? new Date(post.updatedAt).toISOString() : undefined });
        post = res.post;
        inertInto(editor, post.bodyHtml); // what the server kept, not what was typed
        if (sourceMode) source.value = post.bodyHtml;
        applyFieldErrors(form, {});
        toast(res.warnings && res.warnings.length ? `Saved. ${res.warnings[0]}` : "Saved", "success");
        load();
        runCheck();
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.isValidation && err.fields) applyFieldErrors(form, err.fields);
        toastError(err);
        return false;
      }
    }

    async function lifecycle(action, label, extra = {}) {
      if (extra.confirm && !(await confirmDialog({ title: label, body: extra.confirm, confirmLabel: label, danger: Boolean(extra.danger) }))) return;
      if (action !== "restore" && action !== "unpublish" && action !== "archive" && !(await save())) return;
      try {
        const res = await api.post(`/blog/${post.id}/${action}`, {});
        post = res.post;
        const failed = res.build && res.build.dispatched === false;
        toast(failed ? `${label}: done, but the site rebuild could not be started. Use “Retry rebuild”.` : (res.changed === false ? "Nothing changed since the last publish" : `${label}: done. The site rebuilds in a few minutes.`), failed ? "error" : "success", 7000);
        modal.close();
        load();
      } catch (err) {
        if (err instanceof ApiError && err.fields) {
          const reasons = Object.values(err.fields).flat();
          toast(`${err.message}${reasons.length ? ": " + reasons.join("; ") : ""}`, "error", 12000);
        } else toastError(err);
      }
    }

    async function preview() {
      if (!(await save())) return;
      const box = el("article", { class: "prose blog-preview" });
      const inner = el("div", {},
        el("p", { class: "hint", text: "How the body reads. The public page uses the site’s own design and is only updated when you publish." }),
        post.coverR2Key ? el("img", { class: "blog-preview-cover", src: `${imageBase()}/${post.coverR2Key}`, alt: post.coverAlt || "" }) : null,
        el("h2", { text: post.title }), el("p", { class: "muted", text: post.excerpt }), box);
      inertInto(box, post.bodyHtml);
      openModal({ title: "Preview", render: () => inner, width: "wide" });
    }

    const actions = el("div", { class: "blog-actions" },
      el("button", { class: "button", type: "button", text: "Preview", onclick: preview }),
      post.live && post.liveUrl ? el("a", { class: "button", href: post.liveUrl, target: "_blank", rel: "noopener", text: "View live" }) : null,
      can("blog:publish") && post.status !== "archived" ? el("button", { class: "button button-primary", type: "button", text: post.live ? "Save & republish" : "Save & publish", onclick: () => lifecycle("publish", post.live ? "Republish" : "Publish") }) : null,
      can("blog:publish") && post.live ? el("button", { class: "button", type: "button", text: "Unpublish", onclick: () => lifecycle("unpublish", "Unpublish", { confirm: "The article leaves the site (and the sitemap) after the next rebuild." }) }) : null,
      can("blog:publish") && post.status === "published" ? el("button", { class: "button", type: "button", text: "Archive", onclick: () => lifecycle("archive", "Archive", { confirm: "The article leaves the site and is kept here." }) }) : null,
      can("blog:publish") && post.status === "archived" ? el("button", { class: "button", type: "button", text: "Restore to draft", onclick: () => lifecycle("restore", "Restore") }) : null,
      can("blog:publish") ? el("button", { class: "button", type: "button", text: "Retry rebuild", onclick: async () => { try { await api.post("/blog/rebuild", {}); toast("Rebuild requested", "success"); } catch (e) { toastError(e); } } }) : null,
      can("blog:publish") ? el("button", { class: "button button-danger", type: "button", text: "Delete", onclick: async () => {
        if (!(await confirmDialog({ title: "Delete article", body: "This removes the article for good.", confirmLabel: "Delete", danger: true }))) return;
        try { await api.del(`/blog/${post.id}`); toast("Deleted", "success"); modal.close(); load(); } catch (e) { toastError(e); }
      } }) : null);

    mount(body, actions, form,
      saveBar({ saveLabel: "Save draft", onCancel: () => modal.close(), onSave: async () => { if (await save()) { /* stay open so writing can continue */ } } }));
    runCheck();
  }

  return {
    start() {
      host = el("div");
      mount(shell.content,
        el("div", { class: "list-panel" },
          el("div", { class: "list-head" },
            el("h2", { class: "list-title", text: "Blog" }),
            can("blog:write") ? el("button", { class: "button button-primary", type: "button", text: "+ New article", onclick: createArticle }) : null),
          host));
      ui = listScaffold(host);
      let t = null;
      ui.controls.append(
        el("input", { class: "input", type: "search", placeholder: "Search articles…", "aria-label": "Search articles", oninput: (e) => { clearTimeout(t); const v = e.target.value; t = setTimeout(() => { state.search = v.trim(); state.page = 1; load(); }, 300); } }),
        el("select", { class: "select", "aria-label": "Status", onchange: (e) => { state.status = e.target.value; state.page = 1; load(); } },
          el("option", { value: "", text: "All statuses" }), el("option", { value: "draft", text: "Drafts" }), el("option", { value: "published", text: "Published" }), el("option", { value: "archived", text: "Archived" })));
      loadGroups();
      load();
    },
  };
}
