import { el, clear } from "../dom.js";
import { EFFECTS, EFFECT_LIMITS, EFFECT_WHEN, DEFAULT_EFFECT_TEXTS } from "../../../effects/registry.js";
import { EFFECT_BLURBS } from "../../../effects/blurbs.js";

const WHEN_LABELS = { any: "Every day", sunday: "Sundays only" };
let uid = 0;

/** "Offer strip animation": pick ONE effect (or none) and edit each effect's own messages. getValue() returns the `effects` object. */
export function effectsPanel(effects) {
  const state = { active: effects.active, items: {} };
  for (const e of EFFECTS) {
    const saved = effects.items && effects.items[e.id];
    state.items[e.id] = { texts: ((saved && saved.texts) || DEFAULT_EFFECT_TEXTS).map((t) => ({ ...t })) };
  }
  const root = el("div", { class: "fx-panel" });
  const radioName = `fx_active_${++uid}`;

  function textRow(id, texts, text, index, rerender) {
    const move = (to) => { const [item] = texts.splice(index, 1); texts.splice(to, 0, item); rerender(); };
    const input = (key, label, max) => el("label", { class: "field" },
      el("span", { class: "field-label", text: label }),
      el("input", { class: "input", type: "text", value: text[key] || "", maxlength: max,
        oninput: (event) => { text[key] = event.target.value; } }));
    const when = el("select", { class: "input", onchange: (event) => { text.when = event.target.value; } },
      EFFECT_WHEN.map((value) => el("option", { value, text: WHEN_LABELS[value], selected: text.when === value })));
    return el("section", { class: "page-list-row", "aria-label": `Message ${index + 1}` },
      el("div", { class: "page-list-row-head" },
        el("label", { class: "page-list-row-title" },
          el("input", { type: "checkbox", checked: text.on !== false, onchange: (event) => { text.on = event.target.checked; } }),
          ` Message ${index + 1}`),
        el("div", { class: "page-list-actions" },
          el("button", { class: "button button-small", type: "button", text: "Move up", disabled: index === 0, onclick: () => move(index - 1) }),
          el("button", { class: "button button-small", type: "button", text: "Move down", disabled: index === texts.length - 1, onclick: () => move(index + 1) }),
          el("button", { class: "button button-small button-danger", type: "button", text: "Remove", onclick: () => { texts.splice(index, 1); rerender(); } }))),
      el("div", { class: "page-list-fields" },
        input("main", "Big text", EFFECT_LIMITS.main), input("sub", "Small text (optional)", EFFECT_LIMITS.sub),
        el("label", { class: "field" }, el("span", { class: "field-label", text: "Show" }), when)));
  }

  function editor(e) {
    const texts = state.items[e.id].texts;
    const holder = el("div", { class: "page-list" });
    const add = el("button", { class: "button", type: "button", text: "Add message",
      onclick: () => { texts.push({ main: "", sub: "", when: "any", on: true }); draw(); } });
    function draw() {
      clear(holder);
      add.disabled = texts.length >= EFFECT_LIMITS.texts;
      texts.forEach((text, index) => holder.append(textRow(e.id, texts, text, index, draw)));
    }
    draw();
    return el("div", { class: "fx-texts" }, el("h5", { text: `Messages for ${e.name} ${e.version}` }), holder, el("div", {}, add));
  }

  function render() {
    clear(root);
    const none = el("label", { class: "fx-choice" },
      el("input", { type: "radio", name: radioName, checked: state.active === "", onchange: () => { state.active = ""; render(); } }),
      el("span", {}, el("strong", { text: "No animation" }),
        el("span", { class: "hint", text: " On Sundays and Saturday evenings the strip stays hidden; other days keep the plain countdown." })));
    root.append(el("p", { class: "form-note" },
      `Only one effect ships on the page: the one selected here. Messages cycle at random. Use {discount} for the page's best package saving (the message is skipped when none has one). Up to ${EFFECT_LIMITS.texts} messages, ${EFFECT_LIMITS.main} characters each. Saturday after the cutoff and all of Sunday show only these messages, never a "delivery tomorrow" promise.`), none);
    for (const e of EFFECTS) {
      const on = state.active === e.id;
      root.append(el("div", { class: `fx-effect${on ? " is-active" : ""}` },
        el("label", { class: "fx-choice" },
          el("input", { type: "radio", name: radioName, checked: on, onchange: () => { state.active = e.id; render(); } }),
          el("span", {}, el("strong", { text: `${e.name} · ${e.version}` }), el("span", { class: "hint", text: ` ${EFFECT_BLURBS[e.id] || ""}` }))),
        on ? editor(e) : null));
    }
  }
  render();
  return {
    node: root,
    getValue: () => ({
      active: state.active,
      items: Object.fromEntries(EFFECTS.map((e) => [e.id, { texts: state.items[e.id].texts.map((t) => ({
        main: String(t.main || "").trim(), sub: String(t.sub || "").trim(), when: t.when === "sunday" ? "sunday" : "any", on: t.on !== false,
      })).filter((t) => t.main) }])),
    }),
  };
}
