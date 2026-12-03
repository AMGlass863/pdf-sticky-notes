"use strict";

const obsidian = require("obsidian");
const { Plugin, Menu, Notice, MarkdownView, TFile, Platform, Component, MarkdownRenderer, Keymap, editorLivePreviewField, editorInfoField } = obsidian;
const { ViewPlugin, Decoration, WidgetType, EditorView, keymap, placeholder } = require("@codemirror/view");
const { RangeSetBuilder, EditorState, Prec, Compartment } = require("@codemirror/state");
let cmCommands = {};
try { cmCommands = require("@codemirror/commands"); } catch (e) {}

/*
 * Note format stored inside the markdown file:
 *   {sn:ID|TEXT}  or  {sn:ID|TEXT|COLOR,ICON,OPACITY}
 * ID   = base36 timestamp (also gives the creation date)
 * TEXT = note text, with special characters percent-encoded
 */

const ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" xmlns="http://www.w3.org/2000/svg">' +
  '<path d="M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 4v-4H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="#f7d44a" stroke="#8a6d00" stroke-width="1.2"/>' +
  '<path d="M6.5 8h11M6.5 11h11" stroke="#8a6d00" stroke-width="1.4" stroke-linecap="round"/></svg>';

const ESC_RE = /[%{}*_~=`\[\]<>|#!$^&\\:\/\n\r]/g;
const enc = (s) => s.replace(ESC_RE, (c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"));
const dec = (s) => s.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));


/* ---------- Styles (color / icon / opacity) ---------- */
const NOTE_SRC = "\\{sn:([0-9a-z]+)\\|([^}|]*)(?:\\|([^}]*))?\\}";
const PRESETS = { Red: "f0694b", Purple: "a06fd6", Indigo: "5a78c8", Blue: "5cc8f2", Green: "6ab04c", Yellow: "ffee58", Gray: "c8c8c8" };
const OPACITIES = [100, 80, 60, 40, 20];
const ICON_KEYS = ["comment", "check", "circle", "cross", "help", "star", "arrow", "triangle", "note"];
const DEFAULT_STYLE = { color: "ffee58", icon: "comment", opacity: 100 };

const styleStr = (st) => st.color + "," + st.icon + "," + st.opacity + (st.locked ? ",1" : "");
function parseStyle(str, def) {
  const st = Object.assign({}, def);
  if (str) {
    const [c, i, o, l] = str.split(",");
    st.locked = l === "1";
    if (/^[0-9a-fA-F]{6}$/.test(c || "")) st.color = c.toLowerCase();
    if (ICON_KEYS.includes(i)) st.icon = i;
    const n = parseInt(o, 10);
    if (n >= 10 && n <= 100) st.opacity = n;
  }
  return st;
}
function shade(hex, f) {
  const n = parseInt(hex, 16);
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * f))).toString(16).padStart(2, "0");
  return "#" + c((n >> 16) & 255) + c((n >> 8) & 255) + c(n & 255);
}
function isDark(hex) {
  const n = parseInt(hex, 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 < 0.55;
}
function mk(id, text, sty) {
  return `{sn:${id}|${enc(text)}${sty && sty !== styleStr(DEFAULT_STYLE) ? "|" + sty : ""}}`;
}
function iconSvg(icon, color) {
  const c = "#" + color, d = shade(color, 0.55);
  const S = (b) => `<svg viewBox="0 0 24 24" width="18" height="18" xmlns="http://www.w3.org/2000/svg">${b}</svg>`;
  const fs = `fill="${c}" stroke="${d}" stroke-width="1.2" stroke-linejoin="round"`;
  switch (icon) {
    case "check": return S(`<polygon points="3,12 5.5,9.5 9.5,13.5 18.5,4.5 21,7 9.5,18.5" ${fs}/>`);
    case "circle": return S(`<circle cx="12" cy="12" r="8.5" fill="none" stroke="${d}" stroke-width="4.4"/><circle cx="12" cy="12" r="8.5" fill="none" stroke="${c}" stroke-width="2.4"/>`);
    case "cross": return S(`<path d="M4 4L20 20M20 4L4 20" stroke="${d}" stroke-width="4.4" stroke-linecap="round"/><path d="M4 4L20 20M20 4L4 20" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>`);
    case "help": return S(`<circle cx="12" cy="12" r="10" ${fs}/><text x="12" y="17.5" text-anchor="middle" font-size="15" font-weight="bold" fill="${d}">?</text>`);
    case "star": return S(`<polygon points="12,2 15,9 22,9.5 16.5,14.5 18.5,22 12,18 5.5,22 7.5,14.5 2,9.5 9,9" ${fs}/>`);
    case "arrow": return S(`<polygon points="3,9 14,9 14,4 22,12 14,20 14,15 3,15" ${fs}/>`);
    case "triangle": return S(`<polygon points="12,3 22,21 2,21" ${fs}/>`);
    case "note": return S(`<path d="M5 2h10l5 5v15H5z" ${fs}/><path d="M8 12h8M8 16h8" stroke="${d}" stroke-width="1.4" stroke-linecap="round"/>`);
    default: return S(`<path d="M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 4v-4H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" ${fs}/><path d="M6.5 8h11M6.5 11h11" stroke="${d}" stroke-width="1.4" stroke-linecap="round"/>`);
  }
}

function normMd(t) {
  return t
    .replace(/==[ \t]*([^=\n]+?)[ \t]*==/g, "==$1==")
    .replace(/\*\*[ \t]*([^*\n]+?)[ \t]*\*\*/g, "**$1**")
    .replace(/~~[ \t]*([^~\n]+?)[ \t]*~~/g, "~~$1~~");
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDate(id) {
  const d = new Date(parseInt(id, 36));
  const p = (n) => String(n).padStart(2, "0");
  let h = d.getHours();
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${p(d.getDate())}-${MONTHS[d.getMonth()]}-${String(d.getFullYear()).slice(2)}, ${h}:${p(d.getMinutes())}:${p(d.getSeconds())} ${ap}`;
}

class StickyNotesPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({ current: Object.assign({}, DEFAULT_STYLE) }, await this.loadData());
    this.popups = new Map();
    this.zTop = 1000;
    this.tip = null;
    this.tipTimer = null;

    this.registerEditorExtension(this.buildExtension());
    this.registerMarkdownPostProcessor((el, ctx) => this.processReading(el, ctx.sourcePath));

    this.addCommand({
      id: "add-sticky-note",
      name: "Add sticky note to selection",
      editorCallback: (editor) => this.addNote(editor),
      hotkeys: [{ modifiers: ["Mod", "Alt"], key: "n" }],
    });

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        menu.addItem((item) =>
          item.setTitle("Add sticky note").setIcon("message-square").onClick(() => this.addNote(editor))
        );
      })
    );

    // click anywhere outside a popup -> make it transparent
    this.registerDomEvent(document, "pointerdown", (e) => this.onGlobalPointer(e), true);
    this.registerDomEvent(document, "scroll", () => this.hideTip(), true);
  }

  onunload() {
    this.closeSuggest();
    for (const p of this.popups.values()) {
      if (p.ta && p.ta.view) p.ta.view.destroy();
      if (p.conn) p.conn.remove();
      p.el.remove();
    }
    this.popups.clear();
    this.hideTip();
  }

  /* ---------------- Adding a note ---------------- */

  addNote(editor) {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const path = view && view.file ? view.file.path : null;
    if (!path) return;

    const id = Date.now().toString(36);
    const to = editor.getCursor("to");
    const cur = parseStyle(styleStr(this.settings.current), DEFAULT_STYLE);
    editor.replaceRange(mk(id, "", styleStr(cur)), to);

    let x = window.innerWidth / 2 - 160;
    let y = window.innerHeight / 3;
    try {
      const c = editor.cm.coordsAtPos(editor.posToOffset(to));
      if (c) {
        x = c.left;
        y = c.bottom + 8;
      }
    } catch (e) {}

    setTimeout(() => this.openPopup(id, path, "", styleStr(cur), x, y), 120);
  }

  /* ---------------- Icon (shared by editor + reading view) ---------------- */

  makeIcon(id, path, text, sty, view) {
    const st = parseStyle(sty, DEFAULT_STYLE);
    const el = document.createElement("span");
    el.className = "sn-icon";
    el.innerHTML = iconSvg(st.icon, st.color);
    el.style.opacity = String(st.opacity / 100);
    el.setAttribute("data-sn-id", id);
    const draggable = !!view && !st.locked;
    el.style.cursor = draggable ? "grab" : "pointer";
    if (draggable) el.style.touchAction = "none";

    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("pointerdown", (e) => {
      if (!draggable || e.button !== 0) return;
      const sx = e.clientX, sy = e.clientY;
      let dragging = false, ghost = null, line = null;
      const move = (ev) => {
        if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        if (!dragging) {
          dragging = true;
          this.hideTip();
          ghost = el.cloneNode(true);
          ghost.classList.add("sn-ghost");
          document.body.appendChild(ghost);
          line = document.createElement("div");
          line.className = "sn-dropline";
          document.body.appendChild(line);
          el.classList.add("sn-dragging");
        }
        ghost.style.left = ev.clientX + 4 + "px";
        ghost.style.top = ev.clientY + 4 + "px";
        const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
        const c = pos != null ? view.coordsAtPos(pos) : null;
        line.style.display = c ? "block" : "none";
        if (c) {
          line.style.left = c.left + "px";
          line.style.top = c.top + "px";
          line.style.height = c.bottom - c.top + "px";
        }
      };
      const up = (ev) => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", up, true);
        if (!dragging) return;
        ghost.remove();
        line.remove();
        el.classList.remove("sn-dragging");
        el._snDragged = true;
        setTimeout(() => (el._snDragged = false), 50);
        this.moveNote(view, id, ev.clientX, ev.clientY);
      };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
    });
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (el._snDragged) return;
      this.hideTip();
      const r = el.getBoundingClientRect();
      this.openPopup(id, path, text, sty, r.left, r.bottom + 6);
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const m = new Menu();
      m.addItem((i) =>
        i.setTitle("Open").setIcon("message-square").onClick(() => {
          const r = el.getBoundingClientRect();
          this.openPopup(id, path, text, sty, r.left, r.bottom + 6);
        })
      );
      m.addItem((i) => i.setTitle("Delete").setIcon("trash").onClick(() => this.deleteNote(path, id)));
      m.showAtMouseEvent(e);
    });
    el.addEventListener("mouseenter", () => this.showTip(el, path, id, text));
    el.addEventListener("mouseleave", () => this.hideTip());
    return el;
  }

  /* ---------------- Live Preview / Source decorations ---------------- */

  buildExtension() {
    const plugin = this;

    class NoteWidget extends WidgetType {
      constructor(id, text, path, sty) {
        super();
        this.id = id;
        this.text = text;
        this.path = path;
        this.sty = sty;
      }
      eq(o) {
        return o.id === this.id && o.text === this.text && o.path === this.path && o.sty === this.sty;
      }
      toDOM(view) {
        return plugin.makeIcon(this.id, this.path, this.text, this.sty, view);
      }
      ignoreEvent() {
        return true;
      }
    }

    const build = (view) => {
      const lp = view.state.field(editorLivePreviewField, false);
      if (lp === false) return Decoration.none; // Source mode: show raw marker
      let path = "";
      try {
        const info = view.state.field(editorInfoField, false);
        if (info && info.file) path = info.file.path;
      } catch (e) {}
      if (!path) {
        const f = plugin.app.workspace.getActiveFile();
        if (f) path = f.path;
      }

      const builder = new RangeSetBuilder();
      for (const { from, to } of view.visibleRanges) {
        const text = view.state.doc.sliceString(from, to);
        const re = new RegExp(NOTE_SRC, "g");
        let m;
        while ((m = re.exec(text))) {
          builder.add(
            from + m.index,
            from + m.index + m[0].length,
            Decoration.replace({ widget: new NoteWidget(m[1], dec(m[2]), path, m[3] || "") })
          );
        }
      }
      return builder.finish();
    };

    return ViewPlugin.fromClass(
      class {
        constructor(view) {
          this.decorations = build(view);
        }
        update(u) {
          const modeChanged =
            u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false);
          if (u.docChanged || u.viewportChanged || modeChanged) this.decorations = build(u.view);
        }
      },
      {
        decorations: (v) => v.decorations,
        provide: (pl) =>
          EditorView.atomicRanges.of((view) => {
            const inst = view.plugin(pl);
            return inst ? inst.decorations : Decoration.none;
          }),
      }
    );
  }

  /* ---------------- Reading view ---------------- */

  processReading(el, path) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const targets = [];
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeValue.includes("{sn:") && !(n.parentElement && n.parentElement.closest("code, pre"))) {
        targets.push(n);
      }
    }
    for (const node of targets) {
      const s = node.nodeValue;
      const re = new RegExp(NOTE_SRC, "g");
      const frag = document.createDocumentFragment();
      let last = 0;
      let found = false;
      let m;
      while ((m = re.exec(s))) {
        found = true;
        if (m.index > last) frag.appendChild(document.createTextNode(s.slice(last, m.index)));
        frag.appendChild(this.makeIcon(m[1], path, dec(m[2]), m[3] || ""));
        last = m.index + m[0].length;
      }
      if (!found) continue;
      if (last < s.length) frag.appendChild(document.createTextNode(s.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
  }

  /* ---------------- Updating the file ---------------- */

  async updateNote(path, id, newText, newStyle) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return false;

    const re = new RegExp("\\{sn:" + id + "\\|[^}]*\\}");
    const replacement = newText === null ? "" : mk(id, newText, newStyle);

    let editor = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const v = leaf.view;
      if (v instanceof MarkdownView && v.file && v.file.path === path && v.getMode() === "source") {
        editor = v.editor;
      }
    });

    if (editor) {
      const value = editor.getValue();
      const m = re.exec(value);
      if (!m) return false;
      editor.replaceRange(
        replacement,
        editor.offsetToPos(m.index),
        editor.offsetToPos(m.index + m[0].length)
      );
      return true;
    }

    await this.app.vault.process(file, (data) => data.replace(re, () => replacement));
    return true;
  }

  async deleteNote(path, id) {
    const key = path + "::" + id;
    const p = this.popups.get(key);
    if (p) {
      p.dirty = false;
      clearTimeout(p.timer);
      if (p.ta && p.ta.view) p.ta.view.destroy();
      if (p.conn) p.conn.remove();
      p.el.remove();
      this.popups.delete(key);
    }
    await this.updateNote(path, id, null);
    new Notice("Sticky note deleted");
  }

  /* ---------------- Popup ---------------- */

  openPopup(id, path, text, sty, x, y) {
    const key = path + "::" + id;
    const existing = this.popups.get(key);
    if (existing) {
      this.activate(existing);
      existing.ta.focus();
      return;
    }

    const el = document.createElement("div");
    el.className = "sn-popup sn-active";

    const head = el.createDiv({ cls: "sn-head" });
    head.createSpan({ cls: "sn-title", text: "Sticky Note - " + fmtDate(id) });
    const close = head.createEl("button", { cls: "sn-close", text: "\u00D7", attr: { "aria-label": "Close" } });

    const host = el.createDiv({ cls: "sn-text sn-cm" });
    const ta = {
      host,
      view: null,
      init: text,
      listeners: [],
      get value() { return this.view ? this.view.state.doc.toString() : this.init; },
      set value(v) {
        if (this.view) this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: v } });
        else this.init = v;
      },
      focus() { if (this.view) this.view.focus(); },
      addEventListener(type, cb) { if (type === "input") this.listeners.push(cb); },
    };

    const foot = el.createDiv({ cls: "sn-foot" });
    const menuBtn = foot.createEl("button", { cls: "sn-menu", text: "\u22EE", attr: { "aria-label": "Options" } });
    const lockLbl = foot.createEl("label", { cls: "sn-lock", attr: { title: "Lock icon position" } });
    const lockCb = lockLbl.createEl("input", { attr: { type: "checkbox" } });
    lockLbl.createSpan({ text: "\u{1F512}" });

    document.body.appendChild(el);

    const w = Math.min(320, window.innerWidth - 16);
    el.style.width = w + "px";
    let left = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    let top = Math.max(8, Math.min(y, window.innerHeight - 238));
    if (Platform.isMobile) {
      left = (window.innerWidth - w) / 2;
      top = 56; // stay clear of the on-screen keyboard
    }
    el.style.left = left + "px";
    el.style.top = top + "px";

    const p = { key, id, path, el, ta, timer: null, dirty: false, left, top };
    this.popups.set(key, p);
    this.activate(p);
    p.style = parseStyle(sty, DEFAULT_STYLE);
    p.lockCb = lockCb;
    lockCb.addEventListener("change", () => {
      p.style.locked = lockCb.checked;
      this.styleChanged(p);
    });
    this.buildStylePanel(p, el, foot);
    this.applyStyle(p);
    this.buildEditor(p, el, ta);
    const NS = "http://www.w3.org/2000/svg";
    const conn = document.createElementNS(NS, "svg");
    conn.setAttribute("class", "sn-conn");
    conn.appendChild(document.createElementNS(NS, "polygon"));
    document.body.appendChild(conn);
    p.conn = conn;
    this.startLoop();

    ta.addEventListener("input", () => {
      p.dirty = true;
      clearTimeout(p.timer);
      p.timer = setTimeout(() => this.flush(p), 500);
    });

    close.addEventListener("click", () => this.closePopup(p));

    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (this.sug) this.closeSuggest();
        else this.closePopup(p);
      }
    });
    el.addEventListener("pointerenter", () => this.activate(p));
    el.addEventListener("pointerdown", () => this.activate(p));
    el.addEventListener("focusin", () => this.activate(p));

    menuBtn.addEventListener("click", (e) => {
      const m = new Menu();
      m.addItem((i) => i.setTitle("Hide Pop-Up Note").setIcon("eye-off").onClick(() => this.closePopup(p)));
      m.addItem((i) =>
        i.setTitle("Reset Pop-Up Note Location").setIcon("rotate-ccw").onClick(() => {
          el.style.left = p.left + "px";
          el.style.top = p.top + "px";
        })
      );
      m.addItem((i) =>
        i.setTitle("Style...").setIcon("palette").onClick(() => {
          const on = !p.panel.classList.contains("sn-show");
          p.panel.classList.toggle("sn-show", on);
          el.classList.toggle("sn-styling", on);
        })
      );
      m.addSeparator();
      m.addItem((i) =>
        i.setTitle("Copy Text").setIcon("copy").onClick(() => {
          navigator.clipboard.writeText(ta.value);
          new Notice("Copied");
        })
      );
      m.addSeparator();
      m.addItem((i) => i.setTitle("Delete").setIcon("trash").onClick(() => this.deleteNote(path, id)));
      if (Platform.isMobile) {
        m.showAtMouseEvent(e);
      } else {
        const r = el.getBoundingClientRect();
        const room = window.innerWidth - r.right;
        m.showAtPosition({ x: room > 250 ? r.right + 6 : Math.max(8, r.left - 240), y: Math.max(8, r.top) });
      }
    });

    // drag by header
    head.addEventListener("pointerdown", (e) => {
      if (e.target === close) return;
      const r = el.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      head.setPointerCapture(e.pointerId);
      const move = (ev) => {
        el.style.left = Math.max(0, Math.min(ev.clientX - dx, window.innerWidth - 60)) + "px";
        el.style.top = Math.max(0, Math.min(ev.clientY - dy, window.innerHeight - 40)) + "px";
      };
      const up = () => {
        head.removeEventListener("pointermove", move);
        head.removeEventListener("pointerup", up);
      };
      head.addEventListener("pointermove", move);
      head.addEventListener("pointerup", up);
      e.preventDefault();
    });

    setTimeout(() => ta.focus(), 60);
  }

  buildEditor(p, el, ta) {
    const bar = document.createElement("div");
    bar.className = "sn-bar";
    el.insertBefore(bar, ta.host);
    p.hoverParent = { hoverPopover: null };

    const btn = (label, title, fn) => {
      const b = bar.createEl("button", { cls: "sn-fmt", text: label, attr: { title, "aria-label": title } });
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", () => fn());
      return b;
    };
    const v = () => ta.view;
    btn("B", "Bold (Ctrl+B)", () => this.wrapSel(v(), "**", "**")).style.fontWeight = "bold";
    btn("I", "Italic (Ctrl+I)", () => this.wrapSel(v(), "*", "*")).style.fontStyle = "italic";
    btn("U", "Underline (Ctrl+U)", () => this.wrapSel(v(), "<u>", "</u>")).style.textDecoration = "underline";
    btn("S", "Strikethrough", () => this.wrapSel(v(), "~~", "~~")).style.textDecoration = "line-through";
    btn("H", "Highlight (Ctrl+Shift+H)", () => this.wrapSel(v(), "==", "==")).style.background = "rgba(255,208,0,.7)";
    btn("[[ ]]", "Link to note (Ctrl+K)", () => this.wrapSel(v(), "[[", "]]"));
    btn("H#", "Header (cycles H1 > H2 > H3 > none)", () => this.cycleLine(v(), "header"));
    btn("\u2022", "Bullet list", () => this.cycleLine(v(), "bullet"));
    btn("</>", "Inline code", () => this.wrapSel(v(), "`", "`"));

    this.createCM(p, ta);
  }

  createCM(p, ta) {
    const plugin = this;

    class OpenWidget extends WidgetType {
      constructor(href) { super(); this.href = href; }
      eq(o) { return o.href === this.href; }
      toDOM() {
        const sp = document.createElement("span");
        sp.className = "sn-open";
        sp.textContent = "\u2197";
        sp.title = "Open note (creates it if missing)";
        sp.addEventListener("mousedown", (e) => e.preventDefault());
        sp.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          plugin.openLink(this.href, p.path, true);
        });
        return sp;
      }
      ignoreEvent() { return true; }
    }
    class BulletWidget extends WidgetType {
      eq() { return true; }
      toDOM() {
        const sp = document.createElement("span");
        sp.className = "sn-bullet";
        sp.textContent = "\u2022 ";
        return sp;
      }
    }

    const hide = Decoration.replace({});
    const dim = Decoration.mark({ class: "sn-mk" });

    // Live-preview: markers are hidden except on the token the cursor is touching
    const build = (view) => {
      const doc = view.state.doc;
      const sel = view.state.selection.main;
      const focused = view.hasFocus;
      const out = [];
      const hides = [];
      const H = (a, b) => { if (b > a) { const r = hide.range(a, b); out.push(r); hides.push(r); } };
      const D = (a, b) => { if (b > a) out.push(dim.range(a, b)); };
      const M = (a, b, cls, attrs) => {
        if (b > a) out.push(Decoration.mark(attrs ? { class: cls, attributes: attrs } : { class: cls }).range(a, b));
      };
      for (let n = 1; n <= doc.lines; n++) {
        const line = doc.line(n), t = line.text, L = line.from;
        const lineActive = focused && sel.from <= line.to && sel.to >= line.from;
        let m = /^(#{1,3})[ \t]+/.exec(t);
        if (m) {
          const len = m[0].length;
          M(L + len, line.to, "sn-h sn-h" + m[1].length);
          if (lineActive) D(L, L + len); else H(L, L + len);
        } else if ((m = /^([ \t]*)[-*+] /.exec(t))) {
          const x = L + m[1].length;
          if (lineActive) D(x, x + 2);
          else {
            const r = Decoration.replace({ widget: new BulletWidget() }).range(x, x + 2);
            out.push(r);
            hides.push(r);
          }
        }
        const taken = [];
        const free = (x, y) => !taken.some(([a, b]) => x < b && y > a);
        const pair = (re, open, close, cls, pre) => {
          let k;
          while ((k = re.exec(t))) {
            const start = k.index + (pre ? k[1].length : 0);
            const end = k.index + k[0].length;
            if (!free(start, end)) continue;
            if (cls === "sn-code") taken.push([start, end]);
            const active = focused && sel.from <= L + end && sel.to >= L + start;
            M(L + start + open, L + end - close, cls);
            if (active) { D(L + start, L + start + open); D(L + end - close, L + end); }
            else { H(L + start, L + start + open); H(L + end - close, L + end); }
          }
        };
        pair(/`([^`\n]+)`/g, 1, 1, "sn-code");
        pair(/\*\*([^*\s][^*\n]*?)\*\*/g, 2, 2, "sn-b");
        pair(/(^|[^*])\*([^*\s][^*\n]*?)\*(?!\*)/g, 1, 1, "sn-i", true);
        pair(/<u>([^\n]+?)<\/u>/g, 3, 4, "sn-u");
        pair(/==([^=\n]+?)==/g, 2, 2, "sn-hl");
        pair(/~~([^~\n]+?)~~/g, 2, 2, "sn-st");

        const lre = /\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/g;
        let k;
        while ((k = lre.exec(t))) {
          const start = k.index, end = start + k[0].length;
          if (!free(start, end)) continue;
          const target = k[1].trim();
          const openLen = k[2] ? 2 + k[1].length + 1 : 2;
          const linkpath = target.split("#")[0].split("^")[0].trim();
          const unresolved = !!linkpath && !plugin.app.metadataCache.getFirstLinkpathDest(linkpath, p.path);
          M(L + start + openLen, L + end - 2, "sn-link" + (unresolved ? " sn-unresolved" : ""), { "data-href": target });
          const active = focused && sel.from <= L + end && sel.to >= L + start;
          if (active) { D(L + start, L + start + openLen); D(L + end - 2, L + end); }
          else {
            H(L + start, L + start + openLen);
            H(L + end - 2, L + end);
            out.push(Decoration.widget({ widget: new OpenWidget(target), side: 1 }).range(L + end));
          }
        }
      }
      return { deco: Decoration.set(out, true), atoms: Decoration.set(hides, true) };
    };

    const lp = ViewPlugin.fromClass(
      class {
        constructor(view) {
          const r = build(view);
          this.decorations = r.deco;
          this.atoms = r.atoms;
        }
        update(u) {
          if (u.docChanged || u.selectionSet || u.focusChanged || u.viewportChanged) {
            const r = build(u.view);
            this.decorations = r.deco;
            this.atoms = r.atoms;
          }
        }
      },
      {
        decorations: (v) => v.decorations,
        provide: (pl) =>
          EditorView.atomicRanges.of((view) => {
            const inst = view.plugin(pl);
            return inst ? inst.atoms : Decoration.none;
          }),
      }
    );

    const listEnter = (v) => {
      if (v.state.readOnly) return false;
      const sel = v.state.selection.main;
      if (!sel.empty) return false;
      const line = v.state.doc.lineAt(sel.head);
      const m = /^(\s*)([-*+]) (.*)$/.exec(line.text);
      if (!m || sel.head < line.from + m[1].length + 2) return false;
      if (m[3].trim() === "") {
        v.dispatch({ changes: { from: line.from, to: line.to, insert: "" }, selection: { anchor: line.from } });
        return true;
      }
      const ins = "\n" + m[1] + m[2] + " ";
      v.dispatch({ changes: { from: sel.head, insert: ins }, selection: { anchor: sel.head + ins.length } });
      return true;
    };

    const fmt = (a, b) => (v) => { plugin.wrapSel(v, a, b); return true; };
    p.roComp = new Compartment();
    const exts = [
      lp,
      p.roComp.of(EditorState.readOnly.of(!!p.style.locked)),
      // Allow OS text suggestions / spellcheck while typing, but not inside [[ ]] (note-name list is shown there)
      EditorView.contentAttributes.of((view) => {
        const h = view.state.selection.main.head;
        const ln = view.state.doc.lineAt(h);
        const inLink = /\[\[[^\]\n]*$/.test(ln.text.slice(0, h - ln.from));
        return inLink
          ? { spellcheck: "false", autocorrect: "off", autocapitalize: "off" }
          : { spellcheck: "true", autocorrect: "on", autocapitalize: "off" };
      }),
      EditorView.lineWrapping,
      placeholder("Enter text..."),
      Prec.highest(
        keymap.of([
          { key: "ArrowDown", run: () => (plugin.sug ? (plugin.sugMove(1), true) : false) },
          { key: "ArrowUp", run: () => (plugin.sug ? (plugin.sugMove(-1), true) : false) },
          { key: "Tab", run: () => (plugin.sug ? (plugin.sugAccept(), true) : false) },
          { key: "Escape", run: () => !!plugin.sug },
          { key: "Enter", run: (v) => (plugin.sug ? (plugin.sugAccept(), true) : listEnter(v)) },
          { key: "Mod-b", run: fmt("**", "**") },
          { key: "Mod-i", run: fmt("*", "*") },
          { key: "Mod-u", run: fmt("<u>", "</u>") },
          { key: "Mod-k", run: fmt("[[", "]]") },
          { key: "Mod-Shift-h", run: fmt("==", "==") },
        ])
      ),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) for (const f of ta.listeners) f();
        if (u.docChanged || u.selectionSet) plugin.updateSuggest(u.view, p);
        if (u.focusChanged && !u.view.hasFocus) plugin.closeSuggest();
      }),
      EditorView.domEventHandlers({
        mouseover: (e) => {
          const a = e.target.closest ? e.target.closest(".sn-link") : null;
          if (!a) return false;
          try {
            plugin.app.workspace.trigger("hover-link", {
              event: e, source: "sticky-notes", hoverParent: p.hoverParent,
              targetEl: a, linkText: a.getAttribute("data-href"), sourcePath: p.path,
            });
          } catch (err) {}
          return false;
        },
        click: (e) => {
          const a = e.target.closest ? e.target.closest(".sn-link") : null;
          if (a && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            plugin.openLink(a.getAttribute("data-href"), p.path, true);
            return true;
          }
          return false;
        },
      }),
    ];
    if (cmCommands.history) {
      exts.push(cmCommands.history());
      exts.push(keymap.of(cmCommands.historyKeymap || []));
    }
    if (cmCommands.defaultKeymap) exts.push(keymap.of(cmCommands.defaultKeymap.filter((k) => k.key !== "Escape")));

    ta.view = new EditorView({
      state: EditorState.create({ doc: ta.init, extensions: exts }),
      parent: ta.host,
    });
  }

  /* ---- formatting commands (work on the word under the cursor too) ---- */

  wrapSel(view, a, b) {
    if (!view || view.state.readOnly) return;
    const doc = view.state.doc;
    let { from, to } = view.state.selection.main;
    if (from === to) {
      const w = view.state.wordAt(from);
      if (w) { from = w.from; to = w.to; }
    }
    while (from < to && /\s/.test(doc.sliceString(from, from + 1))) from++;
    while (to > from && /\s/.test(doc.sliceString(to - 1, to))) to--;
    const sel = doc.sliceString(from, to);
    let changes, anchor, head;
    if (sel.length >= a.length + b.length && sel.startsWith(a) && sel.endsWith(b)) {
      const inner = sel.slice(a.length, sel.length - b.length);
      changes = { from, to, insert: inner };
      anchor = from;
      head = from + inner.length;
    } else if (from >= a.length && doc.sliceString(from - a.length, from) === a && doc.sliceString(to, to + b.length) === b) {
      changes = [{ from: from - a.length, to: from, insert: "" }, { from: to, to: to + b.length, insert: "" }];
      anchor = from - a.length;
      head = anchor + sel.length;
    } else {
      changes = { from, to, insert: a + sel + b };
      anchor = from + a.length;
      head = anchor + sel.length;
    }
    view.dispatch({ changes, selection: { anchor, head } });
    view.focus();
  }

  cycleLine(view, kind) {
    if (!view || view.state.readOnly) return;
    const pos = view.state.selection.main.head;
    const line = view.state.doc.lineAt(pos);
    const t = line.text;
    let nl;
    if (kind === "header") {
      const m = /^(#{1,3}) /.exec(t);
      if (!m) nl = "# " + t;
      else if (m[1].length < 3) nl = "#" + t;
      else nl = t.slice(4);
    } else {
      nl = /^- /.test(t) ? t.slice(2) : "- " + t;
    }
    const np = Math.max(line.from, Math.min(line.from + nl.length, pos + nl.length - t.length));
    view.dispatch({ changes: { from: line.from, to: line.to, insert: nl }, selection: { anchor: np } });
    view.focus();
  }

  /* ---- [[ note-name suggestions ---- */

  updateSuggest(view, p) {
    const sel = view.state.selection.main;
    if (!sel.empty || !view.hasFocus) return this.closeSuggest();
    const line = view.state.doc.lineAt(sel.head);
    const before = line.text.slice(0, sel.head - line.from);
    const m = /\[\[([^\]\n|]*)$/.exec(before);
    if (!m) return this.closeSuggest();
    const q = m[1].toLowerCase();
    const files = this.app.vault.getMarkdownFiles();
    const items = files
      .filter((f) => f.basename.toLowerCase().includes(q))
      .sort((x, y) => {
        const xs = x.basename.toLowerCase().startsWith(q), ys = y.basename.toLowerCase().startsWith(q);
        return xs === ys ? x.basename.length - y.basename.length : xs ? -1 : 1;
      })
      .slice(0, 8)
      .map((f) => ({ name: f.basename, path: f.path, create: false }));
    if (m[1].trim() && !files.some((f) => f.basename.toLowerCase() === q)) items.push({ name: m[1].trim(), create: true });
    if (!items.length) return this.closeSuggest();

    if (!this.sug) {
      const box = document.createElement("div");
      box.className = "sn-sug";
      document.body.appendChild(box);
      this.sug = { el: box, idx: 0 };
    }
    Object.assign(this.sug, { items, view, p, from: sel.head - m[1].length });
    if (this.sug.idx >= items.length) this.sug.idx = 0;
    this.renderSuggest();
  }

  renderSuggest() {
    const s = this.sug;
    s.el.empty();
    s.items.forEach((it, i) => {
      const row = s.el.createDiv({ cls: i === s.idx ? ["sn-sug-item", "sn-sug-sel"] : ["sn-sug-item"] });
      row.createSpan({ text: it.create ? "+ Create new note: " + it.name : it.name });
      if (!it.create && it.path.includes("/")) row.createSpan({ cls: "sn-sug-path", text: it.path.replace(/\/[^/]*$/, "") });
      row.addEventListener("mousedown", (e) => e.preventDefault());
      row.addEventListener("click", () => { s.idx = i; this.sugAccept(); });
    });
    const c = s.view.coordsAtPos(s.view.state.selection.main.head);
    if (c) {
      const w = s.el.offsetWidth, h = s.el.offsetHeight;
      s.el.style.left = Math.max(8, Math.min(c.left, window.innerWidth - w - 8)) + "px";
      let top = c.bottom + 2;
      if (top + h > window.innerHeight - 8) top = Math.max(8, c.top - h - 2);
      s.el.style.top = top + "px";
    }
  }

  sugMove(d) {
    const s = this.sug;
    if (!s) return;
    s.idx = (s.idx + d + s.items.length) % s.items.length;
    this.renderSuggest();
  }

  async sugAccept() {
    const s = this.sug;
    if (!s) return;
    const it = s.items[s.idx];
    const view = s.view, p = s.p, from = s.from;
    const head = view.state.selection.main.head;
    const after = view.state.doc.sliceString(head, head + 2);
    view.dispatch({
      changes: { from, to: head, insert: it.name + (after === "]]" ? "" : "]]") },
      selection: { anchor: from + it.name.length + 2 },
    });
    this.closeSuggest();
    view.focus();
    if (it.create) await this.createNote(it.name, p.path);
  }

  closeSuggest() {
    if (this.sug) {
      this.sug.el.remove();
      this.sug = null;
    }
  }

  /* ---- open a [[link]]; create the note if it doesn't exist ---- */

  async createNote(name, sourcePath) {
    try {
      const parent = this.app.fileManager.getNewFileParent(sourcePath);
      const clean = name.replace(/[\\:*?"<>|]/g, "-");
      const path = (parent.path === "/" ? "" : parent.path + "/") + clean + ".md";
      if (this.app.vault.getAbstractFileByPath(path)) return;
      await this.app.vault.create(path, "");
      new Notice("Created new note: " + clean);
    } catch (e) {
      new Notice("Could not create note: " + name);
    }
  }

  async openLink(href, sourcePath, newLeaf) {
    const linkpath = (href || "").split("#")[0].split("^")[0].trim();
    if (linkpath && !this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)) {
      await this.createNote(linkpath, sourcePath);
    }
    this.app.workspace.openLinkText(href, sourcePath, !!newLeaf);
  }

  moveNote(view, id, x, y) {
    const pos = view.posAtCoords({ x, y });
    if (pos == null) return;
    const text = view.state.doc.toString();
    let mine = null, ins = pos, m;
    const re = /\{sn:([0-9a-z]+)\|[^}]*\}/g;
    while ((m = re.exec(text))) {
      const a = m.index, b = a + m[0].length;
      if (m[1] === id) mine = [a, b];
      else if (pos > a && pos < b) ins = b;
    }
    if (!mine || (ins >= mine[0] && ins <= mine[1])) return;
    view.dispatch({
      changes: [
        { from: mine[0], to: mine[1], insert: "" },
        { from: ins, insert: text.slice(mine[0], mine[1]) },
      ],
    });
  }

  startLoop() {
    if (this.raf) return;
    const tick = () => {
      this.raf = 0;
      if (!this.popups.size) return;
      for (const p of this.popups.values()) this.updateConn(p);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  updateConn(p) {
    const conn = p.conn;
    if (!conn) return;
    let icon = null;
    for (const n of document.querySelectorAll('.sn-icon[data-sn-id="' + p.id + '"]')) {
      const r = n.getBoundingClientRect();
      if (r.width && r.height) { icon = r; break; }
    }
    if (!icon) { conn.style.display = "none"; return; }
    const R = p.el.getBoundingClientRect();
    const ax = icon.left + icon.width / 2, ay = icon.top + icon.height / 2;
    const hh = 34;
    let pts;
    if (ax < R.left) pts = [[ax, ay], [R.left, R.top], [R.left, R.top + hh]];
    else if (ax > R.right) pts = [[ax, ay], [R.right, R.top], [R.right, R.top + hh]];
    else {
      const cx = Math.max(R.left + 20, Math.min(ax, R.right - 20));
      const ey = ay < R.top ? R.top : R.bottom;
      pts = [[ax, ay], [cx - 20, ey], [cx + 20, ey]];
    }
    conn.style.display = "";
    const poly = conn.firstChild;
    poly.setAttribute("points", pts.map((q) => q.join(",")).join(" "));
    poly.setAttribute("fill", "#" + p.style.color);
    conn.style.zIndex = String(parseInt(p.el.style.zIndex || "1000", 10) - 1);
    conn.style.opacity = String(0.5 * (p.style.opacity / 100) * (p.el.classList.contains("sn-inactive") ? 0.45 : 1));
  }

  setLocked(p, locked) {
    p.el.classList.toggle("sn-locked", locked);
    if (p.lockedState === locked) return;
    p.lockedState = locked;
    if (p.ta && p.ta.view && p.roComp) {
      p.ta.view.dispatch({ effects: p.roComp.reconfigure(EditorState.readOnly.of(locked)) });
    }
  }

  applyStyle(p) {
    const st = p.style;
    p.el.style.background = "#" + st.color;
    p.el.style.borderColor = shade(st.color, 0.7);
    p.el.style.color = isDark(st.color) ? "#fff" : "#222";
    p.el.style.setProperty("--sn-op", String(st.opacity / 100));
    for (const [key, btn] of p.icoBtns) {
      btn.innerHTML = iconSvg(key, st.color);
      btn.classList.toggle("sn-sel", key === st.icon);
    }
    p.pick.value = "#" + st.color;
    if (p.lockCb) p.lockCb.checked = !!st.locked;
    this.setLocked(p, !!st.locked);
    p.opSel.value = String(st.opacity);
  }

  styleChanged(p) {
    this.applyStyle(p);
    p.dirty = true;
    clearTimeout(p.timer);
    p.timer = setTimeout(() => this.flush(p), 300);
  }

  buildStylePanel(p, el, foot) {
    const panel = document.createElement("div");
    panel.className = "sn-style";
    el.insertBefore(panel, foot);
    p.panel = panel;

    const row1 = panel.createDiv({ cls: "sn-row" });
    for (const [name, c] of Object.entries(PRESETS)) {
      const b = row1.createEl("button", { cls: "sn-dot", attr: { title: name, "aria-label": name } });
      b.style.background = "#" + c;
      b.addEventListener("click", () => {
        p.style.color = c;
        this.styleChanged(p);
      });
    }
    p.pick = row1.createEl("input", { cls: "sn-pick", attr: { type: "color" } });
    p.pick.addEventListener("input", () => {
      p.style.color = p.pick.value.slice(1);
      this.styleChanged(p);
    });

    const row2 = panel.createDiv({ cls: "sn-row" });
    p.icoBtns = new Map();
    for (const key of ICON_KEYS) {
      const b = row2.createEl("button", { cls: "sn-ico", attr: { title: key, "aria-label": key } });
      b.addEventListener("click", () => {
        p.style.icon = key;
        this.styleChanged(p);
      });
      p.icoBtns.set(key, b);
    }

    const row3 = panel.createDiv({ cls: "sn-row" });
    row3.createSpan({ text: "Opacity" });
    p.opSel = row3.createEl("select", { cls: "dropdown" });
    for (const o of OPACITIES) p.opSel.createEl("option", { value: String(o), text: o + "%" });
    p.opSel.addEventListener("change", () => {
      p.style.opacity = parseInt(p.opSel.value, 10);
      this.styleChanged(p);
    });
    const setCur = row3.createEl("button", { text: "Set Current" });
    setCur.addEventListener("click", async () => {
      this.settings.current = Object.assign({}, p.style);
      delete this.settings.current.locked;
      await this.saveData(this.settings);
      new Notice("Default style for new notes updated");
    });
  }

  activate(p) {
    p.el.classList.add("sn-active");
    p.el.classList.remove("sn-inactive");
    p.el.style.zIndex = String(++this.zTop);
  }

  onGlobalPointer(e) {
    for (const p of this.popups.values()) {
      if (!p.el.contains(e.target) && !(e.target.closest && e.target.closest(".sn-sug"))) {
        p.el.classList.remove("sn-active");
        p.el.classList.add("sn-inactive");
      }
    }
  }

  async flush(p) {
    clearTimeout(p.timer);
    if (p.dirty) {
      p.dirty = false;
      await this.updateNote(p.path, p.id, p.ta.value, styleStr(p.style));
    }
  }

  async closePopup(p) {
    await this.flush(p);
    if (p.ta && p.ta.view) p.ta.view.destroy();
    if (p.conn) p.conn.remove();
    p.el.remove();
    this.popups.delete(p.key);
  }

  /* ---------------- Hover preview ---------------- */

  showTip(anchor, path, id, text) {
    this.hideTip();
    if (Platform.isMobile || this.popups.has(path + "::" + id)) return;
    this.tipTimer = setTimeout(() => {
      const tip = document.createElement("div");
      tip.className = "sn-tip";
      tip.createDiv({ cls: "sn-tip-head", text: "Sticky Note" });
      tip.createDiv({ cls: "sn-tip-sep" });
      const body = tip.createDiv({ cls: ["sn-tip-body", "markdown-rendered"], attr: { dir: "auto" } });
      document.body.appendChild(tip);
      this.tip = tip;
      const place = () => {
        const r = anchor.getBoundingClientRect();
        const tw = tip.offsetWidth;
        const th = tip.offsetHeight;
        const left = Math.max(8, Math.min(r.left, window.innerWidth - tw - 8));
        let top = r.bottom + 4;
        if (top + th > window.innerHeight - 8) top = Math.max(8, r.top - th - 4);
        tip.style.left = left + "px";
        tip.style.top = top + "px";
      };
      place();
      this.tipComp = new Component();
      this.tipComp.load();
      try {
        MarkdownRenderer.render(this.app, normMd(text || "(empty)"), body, path, this.tipComp).then(place);
      } catch (e) {
        body.setText(text || "(empty)");
      }
    }, 150);
  }

  hideTip() {
    clearTimeout(this.tipTimer);
    if (this.tipComp) {
      this.tipComp.unload();
      this.tipComp = null;
    }
    if (this.tip) {
      this.tip.remove();
      this.tip = null;
    }
  }
}

module.exports = StickyNotesPlugin;
