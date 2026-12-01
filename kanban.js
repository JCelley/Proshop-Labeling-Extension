// kanban.js — Kanban shelf labels, order cards and low-stock board for ProShop COTS items.
// Loaded after config.js, qrcode.js and content.js (see manifest.json).
(function () {
  const cfg  = window.PROSHOP_LABEL_CONFIG || {};
  const kcfg = cfg.kanban || {};
  if (!cfg.pageMatch?.test(location.href)) return;
  if (document.getElementById("apw-kanban-shelf-btn")) return; // already injected in this frame

  const A = window.__APW || {};
  const norm = (s) => String(s ?? "").trim().replace(/\s+/g, " ");
  const esc  = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

  const FIELDS = Object.assign({
    id:         ["COTS Id", "COTS ID", "COTS #"],
    type:       ["COTS Type", "Type"],
    aka:        ["A.K.A.", "AKA"],
    description:["Description"],
    qty:        ["Qty In Shop", "Qty", "Qty On Hand", "On Hand", "Quantity"],
    min:        ["Safety Stock", "Min Qty", "Minimum Qty", "Min", "Reorder Point"],
    location:   ["Location", "Bin Location", "Bin", "Storage Location"],
    vendor:     ["Vendor", "Preferred Vendor", "Supplier"],
    edp:        ["EDP#", "EDP #", "EDP", "Vendor Part #", "Mfg Part #"]
  }, kcfg.fields || {});
  const LOCATION_COLUMNS = kcfg.locationColumns || [["Rack", "Rack"], ["Shelf", "Shelf"], ["Position", "Pos"]];
  const PANEL_TITLE = kcfg.panelTitle || "COTS Details";
  const LOW_FACTOR  = kcfg.lowFactor  ?? 1.25;
  const CONCURRENCY = kcfg.concurrency ?? 4;
  const LABEL_W = cfg.label?.widthIn  ?? 3.5;
  const LABEL_H = cfg.label?.heightIn ?? 1.1;
  const FONT = "Arial, Helvetica, sans-serif";

  // ----------------- small utils -----------------
  const num = (s) => {
    const m = String(s ?? "").replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  };
  const fmt = (n) => (n == null ? "" : (Number.isInteger(n) ? String(n) : String(+n.toFixed(3))));

  // Record URL without ProShop's "$formName=..." suffix, query or hash (keeps QR codes small).
  function cleanRecordUrl(href) {
    try {
      const u = new URL(href, location.origin);
      // Keep ProShop's trailing "$" (record URLs look like /procnc/ots/KAN/KAN-104$), drop what follows it.
      const m = u.pathname.match(/^(.*?)(?:\$|%24)/i);
      return u.origin + (m ? m[1] + "$" : u.pathname);
    } catch { return String(href || ""); }
  }
  function idFromUrl(href) {
    try {
      const last = decodeURIComponent(new URL(href, location.origin).pathname.split("/").filter(Boolean).pop() || "");
      const m = last.replace(/\$.*$/, "").match(/^[A-Za-z]+-\d+/);
      return m ? m[0].toUpperCase() : "";
    } catch { return ""; }
  }
  const typeFromId = (id) => (String(id || "").match(/^([A-Za-z]+)-/)?.[1] || "").toUpperCase();
  const isKan = (item) => (item.type || typeFromId(item.id)) === "KAN";

  // ----------------- field extraction (works on live document or a fetched one) -----------------
  function findPanelIn(root, title) {
    const want = norm(title).replace(/:$/, "").toLowerCase();
    for (const el of root.querySelectorAll("section,div,article")) {
      const h = el.querySelector("h1,h2,h3,.MuiTypography-h6,.panel-title,.card-title");
      if (h && norm(h.innerText ?? h.textContent).replace(/:$/, "").toLowerCase() === want) return el;
    }
    return null;
  }
  // Known field names + other ProShop column headers, so a header is never mistaken for a value.
  const OTHER_HEADERS = ["Approved Brand", "Cost", "Lead time", "Multiplier Markup", "Qty Needed", "Qty Available",
    "Qty On Order", "PO# In / Item#", "WO# Out", "Rack", "Shelf", "Position", "Depth", "Note", "Notes"];
  const ALL_LABELS = new Set([...Object.values(FIELDS).flat(), ...OTHER_HEADERS].map((l) => norm(l).replace(/:$/, "").toLowerCase()));
  // Lower-case label without a leading (i)/◉ icon glyph or trailing colon.
  const labelKey = (s) => norm(s).replace(/^[^A-Za-z0-9#]+/, "").replace(/:$/, "").toLowerCase();
  const looksLikeLabel = (v) => /:$/.test(norm(v)) || ALL_LABELS.has(labelKey(v));

  // Returns the value for `label`, "" if the field exists but is blank, or null if the label isn't on the page.
  // (The shared findRowValueIn falls through to the *next* row's label when a value is blank, so check rows first.)
  // Cell text without ProShop's (i) tooltip text, which sits inside label/header cells.
  // ProShop's help icons are <a class="help-icon-link"><svg><title>help text</title></svg></a>.
  // (Not [class*=tooltip]: vendor links carry class "htmlTooltip" and must be kept.)
  const TOOLTIP_SEL = 'a.help-icon-link, svg, [role="tooltip"], .tooltiptext';
  function cellText(c) {
    if (!c) return "";
    if (c.querySelector?.(TOOLTIP_SEL)) {
      const clone = c.cloneNode(true);
      clone.querySelectorAll(TOOLTIP_SEL).forEach((t) => t.remove());
      return norm(clone.textContent);
    }
    return norm(c.innerText ?? c.textContent);
  }
  // "Safety Stock:" matches "Safety Stock"; so does "Safety Stock: <leftover help text>".
  const labelMatches = (text, want) => { const k = labelKey(text); return k === want || k.startsWith(want + ":"); };

  function fieldValue(root, label) {
    const want = labelKey(label);
    for (const r of root.querySelectorAll("tr")) {
      if (r.closest("thead")) continue; // header rows are column titles, not label/value pairs
      const cells = [...r.children];
      const i = cells.findIndex((c) => labelMatches(cellText(c), want));
      if (i === -1 || cells[i].tagName === "TH") continue;
      const v = cellText(cells[i + 1]);
      if (!looksLikeLabel(v)) return v;
    }
    // Non-table layout: a short label element followed by its value element (e.g. the Description
    // panel title + text box). Never uses table header cells — those are column titles.
    for (const el of root.querySelectorAll("h1,h2,h3,h4,h5,h6,label,dt,span,div,b,strong,p")) {
      if (el.closest("thead") || el.children.length > 3) continue;
      if ((el.textContent || "").length > 200) continue;
      if (!labelMatches(cellText(el), want)) continue;
      const v = cellText(el.nextElementSibling);
      if (v && !looksLikeLabel(v)) return v;
    }
    return null;
  }
  // ProShop's internal field names (data-att-name="..." / row class "ots-...") — stable no matter
  // how the label is worded or decorated. Checked before the visible labels.
  const ATTRS = Object.assign({
    id: ["otsid"], type: ["otsType"], aka: ["aka"], qty: ["qtyInShop"], min: ["minimumquantityonhand"]
  }, kcfg.proshopAttrs || {});
  function attrValue(root, names) {
    for (const n of names || []) {
      let tr = null;
      try { tr = root.querySelector(`[data-att-name="${n}"]`)?.closest("tr") || root.querySelector(`tr.ots-${n}`); } catch { continue; }
      if (!tr || tr.closest("thead")) continue;
      return cellText(tr.querySelector("td.plainvalue") || tr.children[1]);
    }
    return null;
  }

  function pick(root, labels, key) {
    const a = key ? attrValue(root, ATTRS[key]) : null;
    if (a != null) return a;
    for (const l of labels) {
      const v = fieldValue(root, l);
      if (v != null) return v;
    }
    return "";
  }
  // Fallback for values shown as a table column (e.g. an inventory table with a "Location" header):
  // first non-blank cell under the matching header.
  function columnValue(root, labels) {
    const want = labels.map(labelKey);
    for (const t of root.querySelectorAll("table")) {
      const headRow = t.querySelector("thead tr") || t.querySelector("tr");
      if (!headRow) continue;
      const idx = [...headRow.children].findIndex((h) => want.some((w) => labelMatches(cellText(h), w)));
      if (idx === -1) continue;
      for (const r of t.querySelectorAll("tbody tr")) {
        if (r === headRow) continue;
        const v = cellText(r.children[idx]);
        if (v && !looksLikeLabel(v)) return v;
      }
    }
    return "";
  }

  // Storage location from the Rack / Shelf / Position table → "Rack 3 · Shelf B · Pos 2" (first filled row).
  function locationFromTable(root) {
    for (const t of root.querySelectorAll("table")) {
      const headRow = t.querySelector("thead tr") || t.querySelector("tr");
      if (!headRow) continue;
      const heads = [...headRow.children].map((h) => labelKey(cellText(h)));
      const cols = LOCATION_COLUMNS.map(([h, short]) => [heads.indexOf(labelKey(h)), short]).filter(([i]) => i !== -1);
      if (!cols.length) continue;
      for (const r of t.querySelectorAll("tbody tr")) {
        if (r === headRow) continue;
        const parts = cols.map(([i, short]) => { const v = cellText(r.children[i]); return v ? `${short} ${v}` : ""; }).filter(Boolean);
        if (parts.length) return parts.join(" · ");
      }
    }
    return "";
  }

  // Item picture: configured selector first, else the first real content image on the page
  // (skips logos/icons, anything in the nav/header, and tiny images).
  const BAD_IMG = /logo|icon|sprite|avatar|spacer|blank|loading|spinner|flag/i;
  function findImage(doc, baseUrl, live) {
    const abs = (src) => { try { return new URL(src, baseUrl).href; } catch { return ""; } };
    const sels = String(kcfg.imageSelector || cfg.selectors?.image || "").split(",").map((s) => s.trim()).filter(Boolean);
    for (const sel of sels) {
      let el = null;
      try { el = doc.querySelector(sel); } catch { continue; }
      const img = el && (el.tagName === "IMG" ? el : el.querySelector("img"));
      if (img?.getAttribute("src")) return abs(img.getAttribute("src"));
    }
    // ProShop keeps item photos in "Resources": an <h2>Resources</h2> followed by a card of
    // .attachment-item pictures. Taken as-is (no size check — it may not have loaded yet).
    const okSrc = (i) => i.getAttribute("src") && !BAD_IMG.test(i.getAttribute("src"));
    for (const h of doc.querySelectorAll("h1,h2,h3")) {
      if (labelKey(cellText(h)) !== "resources") continue;
      const box = h.nextElementSibling;
      const img = box && [...box.querySelectorAll("img")].find(okSrc);
      if (img) return abs(img.getAttribute("src"));
    }
    const att = [...doc.querySelectorAll(".attachment-item img")].find(okSrc);
    if (att) return abs(att.getAttribute("src"));
    for (const img of doc.querySelectorAll("img")) {
      const src = img.getAttribute("src") || "";
      if (!src || /^data:image\/gif/i.test(src)) continue;
      if (BAD_IMG.test(`${src} ${img.alt || ""} ${img.className || ""} ${img.id || ""}`)) continue;
      if (img.closest("nav, header, .navbar, button, #apw-print-multipage-label-btn")) continue;
      if (live) {
        if ((img.naturalWidth || img.width || 0) < 48 || (img.naturalHeight || img.height || 0) < 48) continue;
      } else {
        const w = +img.getAttribute("width") || 0, h = +img.getAttribute("height") || 0;
        if ((w && w < 48) || (h && h < 48)) continue;
      }
      return abs(src);
    }
    return "";
  }

  // Backup for vendor: first vendor-record link inside the Purchasing panel (e.g. "McMaster-Carr").
  function purchasingVendorLink(root) {
    const panel = findPanelIn(root, "Purchasing");
    if (!panel) return "";
    const a = panel.querySelector('a[href*="vendor" i], a[href*="supplier" i]');
    const v = cellText(a);
    return v && !looksLikeLabel(v) ? v : "";
  }

  function extractFromDoc(doc, url) {
    const body  = doc.body || doc.documentElement;
    const panel = findPanelIn(body, PANEL_TITLE) || body;
    const get = (key) => pick(panel, FIELDS[key], key) || (panel !== body ? pick(body, FIELDS[key], key) : "");
    const id = (get("id") || idFromUrl(url)).toUpperCase();
    return {
      id,
      type:        (get("type") || typeFromId(id)).toUpperCase().split(/\s|-/)[0],
      aka:         get("aka"),
      description: get("description"),
      qty:         num(get("qty")),
      min:         num(get("min")),          // Safety Stock; also the default order qty
      location:    get("location") || columnValue(body, FIELDS.location) || locationFromTable(body),
      // Vendor / EDP# live in the Purchasing table as columns, so read them column-first.
      vendor:      columnValue(body, FIELDS.vendor) || purchasingVendorLink(body) || get("vendor"),
      edp:         columnValue(body, FIELDS.edp) || get("edp"),
      image:       findImage(doc, url, doc === document),
      url:         cleanRecordUrl(url)
    };
  }

  function statusOf(item) {
    if (item.error) return "error";
    if (item.min == null) return "nomin";
    if (item.qty == null) return "nomin";
    if (item.qty <= item.min) return "reorder";
    if (item.qty <= item.min * LOW_FACTOR) return "low";
    return "ok";
  }

  // ----------------- QR -----------------
  function qrSvg(text) {
    if (!text || typeof qrcode !== "function") return "";
    try {
      const q = qrcode(0, "M");
      q.addData(text);
      q.make();
      return q.createSvgTag({ cellSize: 1, margin: 2, scalable: true });
    } catch (e) {
      console.warn("[APW kanban] QR generation failed:", e);
      return "";
    }
  }

  // ----------------- label markup -----------------
  function badge(item) {
    const t = item.type || typeFromId(item.id);
    if (!t) return "";
    return `<span class="badge ${t === "KAN" ? "kan" : ""}">${esc(t)}</span>`;
  }
  function names(item) {
    const name = item.aka || item.description || "";
    const desc = item.description && item.description !== name ? item.description : "";
    return { name, desc };
  }

  const pic = (item) => (item.image ? `<div class="pic"><img src="${esc(item.image)}" alt=""></div>` : "");

  function shelfMarkup(item, i = 0) {
    const { name, desc } = names(item);
    const meta = [
      `<b>LOC</b> <span id="loc-${i}">${esc(item.location || "—")}</span>`,
      `<b>MIN</b> ${esc(item.min != null ? fmt(item.min) : "—")}`
    ].join(" &nbsp;·&nbsp; ");
    return `
      <div class="label shelf ${item.image ? "" : "noimg"}">
        ${pic(item)}
        <div class="body">
          <div class="top">${badge(item)}<span class="id" data-fit="0.27,0.15">${esc(item.id)}</span></div>
          <div class="name" data-fit="0.14,0.09">${esc(name)}</div>
          ${desc ? `<div class="desc">${esc(desc)}</div>` : ""}
          <div class="meta" data-fit="0.115,0.075">${meta}</div>
        </div>
        <div class="qr">${qrSvg(item.url)}</div>
      </div>`;
  }

  function orderMarkup(item, i = 0) {
    const { name } = names(item);
    const q = item.orderQty ?? item.min; // defaults to Safety Stock; adjustable in the print window
    const qty = q != null && q !== "" ? esc(fmt(+q)) : "—";
    return `
      <div class="label order ${item.image ? "" : "noimg"}">
        <div class="band"><span>REORDER</span></div>
        ${pic(item)}
        <div class="body">
          <div class="top">${badge(item)}<span class="id" data-fit="0.22,0.13">${esc(item.id)}</span></div>
          <div class="name" data-fit="0.12,0.08">${esc(name)}</div>
          <div class="loc" data-fit="0.12,0.075"><b>LOC</b> <span id="loc-${i}">${esc(item.location || "—")}</span></div>
          <div class="vend" data-fit="0.12,0.075"><b>VENDOR</b> ${esc(item.vendor || "—")}</div>
          <div class="qtyrow" data-fit="0.17,0.1"><span class="ql">ORDER QTY</span> <span class="qv" id="qv-${i}">${qty}</span>${
            item.edp ? ` <span class="edp"><b>EDP#</b> ${esc(item.edp)}</span>` : ""}</div>
        </div>
        <div class="qr">${qrSvg(item.url)}</div>
      </div>`;
  }

  function labelCSS() {
    return `
      @page { size: ${LABEL_W}in ${LABEL_H}in; margin: 0; }
      html, body { margin: 0; padding: 0; }
      * { font-family: ${FONT}; box-sizing: border-box; }
      .label { width: ${LABEL_W}in; height: ${LABEL_H}in; overflow: hidden;
        page-break-inside: avoid; page-break-after: always; display: grid; color: #000; }
      .label:last-child { page-break-after: auto; }
      .qr { display: flex; align-items: center; justify-content: center; overflow: hidden; }
      .qr svg { width: 100%; height: 100%; display: block; }
      .body { display: flex; flex-direction: column; justify-content: center; gap: 0.025in; min-width: 0; overflow: hidden; }
      .top { display: flex; align-items: center; gap: 0.05in; min-width: 0; }
      .badge { flex-shrink: 0; font-weight: 900; font-size: 0.1in; line-height: 1; padding: 0.025in 0.045in;
        border: 0.012in solid #000; border-radius: 0.03in; letter-spacing: 0.005in; }
      .badge.kan { background: #000; color: #fff; }
      /* Clip sideways only, so heavy glyphs and the qty box border are never cut off top/bottom. */
      [data-fit] { display: block; white-space: nowrap; overflow-x: clip; overflow-y: visible; min-width: 0; line-height: 1.2; }
      .id { flex: 1; font-weight: 900; }
      .name { font-weight: 700; }
      .desc { font-weight: 400; color: #222; font-size: 0.09in; line-height: 1.15; overflow-wrap: anywhere;
        display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
      .meta { font-weight: 400; }
      .vend { font-weight: 700; }
      .qtyrow .edp { font-size: 0.62em; font-weight: 700; margin-left: 0.05in; vertical-align: middle; }
      .meta b, .vend b { font-weight: 800; font-size: 0.85em; }

      .pic { display: flex; align-items: center; justify-content: center; overflow: hidden; min-width: 0; }
      .pic img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }

      /* Shelf label: picture | body | QR  (no picture: body | QR) */
      .shelf { grid-template-columns: 0.85in 1fr 0.74in; gap: 0.07in; padding: 0.07in 0.08in; }
      .shelf.noimg { grid-template-columns: 1fr 0.85in; padding-left: 0.12in; }

      /* Order card: black REORDER band | picture | body | QR  (no picture: band | body | QR) */
      .order { grid-template-columns: 0.26in 0.62in 1fr 0.7in; gap: 0.06in; padding: 0.06in 0.07in 0.06in 0.06in; }
      .order.noimg { grid-template-columns: 0.28in 1fr 0.78in; gap: 0.07in; }
      .order .body { gap: 0.015in; }
      .band { background: #000; color: #fff; border-radius: 0.04in; display: flex; align-items: center; justify-content: center; }
      .band span { writing-mode: vertical-rl; transform: rotate(180deg); font-weight: 900; font-size: 0.13in; letter-spacing: 0.02in; }
      .qtyrow { font-weight: 900; line-height: 1.35; }
      .qtyrow .ql { font-size: 0.7em; font-weight: 700; }
      .qtyrow .qv { border: 0.015in solid #000; border-radius: 0.03in; padding: 0 0.05in; }
      .loc { font-weight: 700; }
      .loc b { font-weight: 800; font-size: 0.8em; }

      .toolbar { max-width: 6.5in; margin: 0 auto 0.2in; background: #111; color: #fff; border-radius: 8px;
        padding: 10px 14px; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; font-size: 14px; }
      .tb-title { font-weight: 700; }
      .tb-title span { font-weight: 400; opacity: .7; font-size: 12px; }
      .tb-rows { display: flex; flex-direction: column; gap: 6px; flex: 1; min-width: 3in; }
      .tb-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; }
      .tb-id { font-weight: 800; min-width: 70px; }
      .tb-row label { display: flex; align-items: center; gap: 6px; font-size: 13px; }
      .tb-row input { font-size: 15px; font-weight: 700; padding: 4px 6px; border-radius: 5px; border: 0; }
      .tb-row input[data-f="loc"] { width: 190px; }
      .tb-row input[data-f="qty"] { width: 70px; }
      #apw-print { background: #fff; color: #111; border: 0; border-radius: 6px; padding: 8px 16px; font-weight: 700; font-size: 14px; cursor: pointer; }

      @media screen {
        body { background: #e9e9e9; padding: 0.25in; }
        .label { background: #fff; margin: 0 auto 0.2in; box-shadow: 0 1px 6px rgba(0,0,0,.25); }
      }
      @media print { body { background: none; padding: 0; } .label { box-shadow: none; margin: 0; } .toolbar { display: none !important; } }
    `;
  }

  function autoFit(doc) {
    doc.querySelectorAll("[data-fit]").forEach((el) => {
      const [hi, lo] = el.dataset.fit.split(",").map(Number);
      let s = hi;
      el.style.fontSize = s + "in";
      for (let i = 0; i < 200 && el.scrollWidth > el.clientWidth + 0.5 && s > lo; i++) {
        s = Math.max(lo, s - 0.005);
        el.style.fontSize = s + "in";
      }
    });
  }

  function openWin(hostWin, w, h) {
    const sw = screen.availWidth || 1600, sh = screen.availHeight || 1000;
    const W = Math.min(w, sw - 40), H = Math.min(h, sh - 80);
    const L = Math.max(0, Math.floor((sw - W) / 2)), T = Math.max(0, Math.floor((sh - H) / 2));
    // No noopener: it would make open() return null and we need the document handle.
    const win = (hostWin || window).open("about:blank", "_blank", `scrollbars=yes,resizable=yes,width=${W},height=${H},left=${L},top=${T}`);
    if (!win) alert("Pop-up blocked — please allow pop-ups for this site and try again.");
    return win;
  }

  // Locations typed in the print window, remembered per COTS Id in this browser (ProShop often has none).
  const LOC_KEY = (id) => "apw-kanban-loc:" + String(id || "").toUpperCase();
  const savedLoc = (id) => { try { return localStorage.getItem(LOC_KEY(id)) || ""; } catch { return ""; } };
  const saveLoc = (id, v) => {
    try { v ? localStorage.setItem(LOC_KEY(id), v) : localStorage.removeItem(LOC_KEY(id)); } catch { /* storage blocked */ }
  };

  // kind: "shelf" | "order". hostWin: window that received the click (so pop-up blockers allow it).
  // The window has an on-screen (never printed) box per label: Location, plus Order qty on order cards.
  function renderLabels(items, kind, { hostWin } = {}) {
    if (!items.length) return;
    const win = openWin(hostWin, 900, 700);
    if (!win) return;
    const doc = win.document;
    const isOrder = kind === "order";
    const many = items.length > 1;
    const title = (isOrder ? "Order Card" : "Shelf Label") + (many ? `s (${items.length})` : ` — ${items[0].id}`);
    // Location: ProShop's value if it has one, else what was typed last time for this item.
    items = items.map((it) => ({ ...it, location: it.location || savedLoc(it.id) }));
    const body = items.map(isOrder ? orderMarkup : shelfMarkup).join("\n");
    const toolbar = `
      <div class="toolbar">
        <div class="tb-title">Check before printing <span>(these boxes don't print)</span></div>
        <div class="tb-rows">${items.map((it, i) => `
          <div class="tb-row">
            ${many ? `<span class="tb-id">${esc(it.id)}</span>` : ""}
            <label>Location <input type="text" data-i="${i}" data-f="loc" value="${esc(it.location)}" placeholder="e.g. Cab 3 / Shelf B"></label>
            ${isOrder ? `<label>Order qty <input type="number" min="0" step="any" data-i="${i}" data-f="qty"
              value="${esc(it.min != null ? fmt(it.min) : "")}" placeholder="qty"></label>` : ""}
          </div>`).join("")}
        </div>
        <button type="button" id="apw-print">Print${many ? ` ${items.length} ${isOrder ? "cards" : "labels"}` : ""}</button>
      </div>`;
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${labelCSS()}</style></head><body>${toolbar}${body}</body></html>`);
    doc.close();

    doc.addEventListener("input", (ev) => {
      const inp = ev.target.closest?.("input[data-i]");
      if (!inp) return;
      const i = inp.dataset.i, v = inp.value.trim();
      if (inp.dataset.f === "loc") {
        const el = doc.getElementById("loc-" + i);
        if (el) el.textContent = v || "—";
        saveLoc(items[i].id, v);
      } else {
        const el = doc.getElementById("qv-" + i);
        if (el) el.textContent = v === "" ? "—" : fmt(+v);
      }
      autoFit(doc);
    });
    doc.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && ev.target.matches?.("input[data-i]")) { ev.preventDefault(); win.print(); }
    });
    doc.getElementById("apw-print")?.addEventListener("click", () => win.print());

    const onReady = () => {
      autoFit(doc);
      // Jump to the first box that still needs filling (blank location, else the order qty).
      const inputs = [...doc.querySelectorAll("input[data-i]")];
      const target = inputs.find((x) => x.dataset.f === "loc" && !x.value) || inputs.find((x) => x.dataset.f === "qty") || inputs[0];
      target?.focus(); target?.select?.();
    };
    // rAF after layout; timer fallback because hidden/background windows pause rAF.
    let ran = false;
    const once = () => { if (!ran) { ran = true; onReady(); } };
    win.requestAnimationFrame(() => win.requestAnimationFrame(once));
    setTimeout(once, 150);
  }

  // ----------------- record page -----------------
  function currentRecordItem() {
    const item = extractFromDoc(document, location.href);
    if (!item.id) item.id = idFromUrl(location.href);
    return item;
  }

  // ----------------- list page / board -----------------
  function headerIndex(headers, labels) {
    const want = labels.map((l) => norm(l).replace(/:$/, "").toLowerCase());
    return headers.findIndex((h) => want.includes(h));
  }
  function findListTable(root = document) {
    for (const t of root.querySelectorAll("table")) {
      const head = t.querySelector("thead");
      if (!head) continue;
      const headers = [...head.querySelectorAll("th,td")].map((h) => labelKey(cellText(h)));
      const iId = headerIndex(headers, FIELDS.id);
      const iQty = headerIndex(headers, ["Qty", "Quantity"]);
      if (iId !== -1 && iQty !== -1) return { table: t, headers };
    }
    return null;
  }
  function readListRows(found) {
    const { table, headers } = found;
    const col = (labels) => headerIndex(headers, labels);
    const iId = col(FIELDS.id), iType = col(FIELDS.type), iAka = col(FIELDS.aka), iDesc = col(FIELDS.description),
          iQty = col(["Qty", "Quantity"]), iVend = col(FIELDS.vendor), iEdp = col(FIELDS.edp);
    const items = [];
    for (const r of table.querySelectorAll("tbody tr")) {
      const cells = [...r.children];
      const cell = (i) => (i === -1 ? null : cells[i]);
      const read = (i) => norm(cell(i)?.innerText ?? cell(i)?.textContent ?? "");
      const link = cell(iId)?.querySelector("a[href]");
      const id = read(iId).toUpperCase();
      if (!id || !link) continue;
      items.push({
        id, url: cleanRecordUrl(link.href), rawUrl: link.href,
        type: (read(iType) || typeFromId(id)).toUpperCase(),
        aka: read(iAka), description: read(iDesc), qty: num(read(iQty)),
        vendor: read(iVend), edp: read(iEdp),
        min: null, location: "", image: "", loaded: false, error: ""
      });
    }
    return items;
  }

  async function fetchRecordDoc(url) {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new DOMParser().parseFromString(await res.text(), "text/html");
  }
  // Fallback for client-rendered pages: load in a hidden iframe and read the live DOM.
  async function iframeRecordDoc(url) {
    const iframe = document.createElement("iframe");
    iframe.src = url;
    iframe.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1200px;height:900px;opacity:0;pointer-events:none;";
    document.body.appendChild(iframe);
    try {
      await new Promise((resolve, reject) => {
        const to = setTimeout(() => reject(new Error("iframe timeout")), 20000);
        iframe.addEventListener("load", () => { clearTimeout(to); resolve(); }, { once: true });
      });
      await new Promise((r) => setTimeout(r, 600));
      const doc = iframe.contentDocument;
      if (!doc) throw new Error("iframe not readable");
      return { doc, cleanup: () => iframe.remove() };
    } catch (e) { iframe.remove(); throw e; }
  }

  async function loadItemDetails(item) {
    const merge = (rec) => {
      item.min        = rec.min;
      item.location   = rec.location || item.location;
      item.image      = rec.image || item.image;
      item.qty        = rec.qty ?? item.qty;
      item.aka        = item.aka || rec.aka;
      item.description= item.description || rec.description;
      item.vendor     = item.vendor || rec.vendor;
      item.edp        = item.edp || rec.edp;
      item.loaded     = true;
    };
    try {
      const doc = await fetchRecordDoc(item.rawUrl || item.url);
      const text = doc.body?.textContent || "";
      if (text.toUpperCase().includes(item.id)) { merge(extractFromDoc(doc, item.url)); return; }
      const { doc: live, cleanup } = await iframeRecordDoc(item.rawUrl || item.url);
      try { merge(extractFromDoc(live, item.url)); } finally { cleanup(); }
    } catch (e) {
      console.warn("[APW kanban] could not load", item.id, e);
      item.error = String(e.message || e);
      item.loaded = true;
    }
  }

  async function runPool(items, n, fn) {
    let next = 0;
    const worker = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  }

  const COLUMNS = [
    { key: "reorder", title: "Reorder now", hint: "Qty in shop at or below Safety Stock" },
    { key: "low",     title: "Low",         hint: `Within ${Math.round((LOW_FACTOR - 1) * 100)}% above Safety Stock` },
    { key: "ok",      title: "OK",          hint: "Above Safety Stock" },
    { key: "nomin",   title: "No min set",  hint: "Set Safety Stock on the COTS record in ProShop" }
  ];

  function sortItems(a, b) {
    const ka = isKan(a) ? 0 : 1, kb = isKan(b) ? 0 : 1;
    if (ka !== kb) return ka - kb;
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  }

  function cardHTML(item, idx) {
    const st = statusOf(item);
    const { name, desc } = names(item);
    const qtyLine = item.loaded
      ? `<span class="q">Qty <b>${esc(item.qty != null ? fmt(item.qty) : "?")}</b></span>
         <span class="q">Safety <b>${esc(item.min != null ? fmt(item.min) : "—")}</b></span>`
      : `<span class="q muted">Loading…</span>`;
    const loc = item.location || savedLoc(item.id);
    const extra = [loc && `Loc ${esc(loc)}`, item.vendor && esc(item.vendor), item.edp && `EDP# ${esc(item.edp)}`]
      .filter(Boolean).join(" · ");
    return `
      <div class="card st-${st} ${isKan(item) ? "is-kan" : ""}">
        ${item.image ? `<img class="c-img" src="${esc(item.image)}" alt="">` : ""}
        <div class="c-top">
          <span class="chip ${isKan(item) ? "kan" : ""}">${esc(item.type || typeFromId(item.id) || "?")}</span>
          <a class="c-id" href="${esc(item.url)}" target="_blank" rel="noopener">${esc(item.id)}</a>
        </div>
        <div class="c-name">${esc(name)}</div>
        ${desc ? `<div class="c-desc">${esc(desc)}</div>` : ""}
        <div class="c-qty">${qtyLine}</div>
        ${extra ? `<div class="c-extra">${extra}</div>` : ""}
        ${item.error ? `<div class="c-err">Couldn't load record: ${esc(item.error)}</div>` : ""}
        <div class="c-act">
          <button data-act="shelf" data-idx="${idx}">Shelf label</button>
          <button data-act="order" data-idx="${idx}">Order card</button>
        </div>
      </div>`;
  }

  function boardCSS() {
    return `
      * { box-sizing: border-box; }
      body { margin: 0; font-family: Segoe UI, ${FONT}; background: #f3f4f6; color: #111; }
      header { position: sticky; top: 0; z-index: 2; background: #111; color: #fff; padding: 12px 18px;
        display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
      header h1 { font-size: 18px; margin: 0; font-weight: 700; }
      header .sub { font-size: 12px; opacity: .75; }
      header .spacer { flex: 1; }
      header button { background: #fff; color: #111; border: 0; border-radius: 6px; padding: 7px 12px; font-size: 13px; font-weight: 600; cursor: pointer; }
      header button:disabled { opacity: .45; cursor: default; }
      .progress { font-size: 12px; opacity: .85; }
      .cols { display: grid; grid-template-columns: repeat(4, minmax(220px, 1fr)); gap: 14px; padding: 16px; align-items: start; }
      .col { background: #e5e7eb; border-radius: 10px; padding: 10px; min-height: 120px; }
      .col h2 { font-size: 14px; margin: 2px 4px 2px; display: flex; justify-content: space-between; }
      .col .hint { font-size: 11px; color: #555; margin: 0 4px 10px; }
      .col-reorder { background: #fde2e2; } .col-low { background: #fdf0d5; } .col-ok { background: #dcfce7; }
      .card { background: #fff; border-radius: 8px; padding: 9px 10px; margin-bottom: 9px; border-left: 5px solid #9ca3af;
        box-shadow: 0 1px 2px rgba(0,0,0,.12); font-size: 12px; }
      .card.st-reorder { border-left-color: #c62828; } .card.st-low { border-left-color: #e08a00; }
      .card.st-ok { border-left-color: #2e7d32; } .card.st-error { border-left-color: #6b7280; }
      .card.is-kan { outline: 2px solid #111; outline-offset: -1px; }
      .c-img { float: right; width: 54px; height: 54px; object-fit: contain; margin: 0 0 4px 8px; }
      .c-top { display: flex; align-items: center; gap: 6px; }
      .c-act { clear: both; }
      .chip { font-size: 10px; font-weight: 800; border: 1px solid #111; border-radius: 4px; padding: 1px 5px; }
      .chip.kan { background: #111; color: #fff; }
      .c-id { font-weight: 800; font-size: 15px; color: #0b57d0; text-decoration: none; }
      .c-id:hover { text-decoration: underline; }
      .c-name { font-weight: 600; margin-top: 3px; }
      .c-desc { color: #444; margin-top: 1px; }
      .c-qty { display: flex; gap: 10px; margin-top: 6px; }
      .c-qty .muted { color: #777; font-style: italic; }
      .c-extra { color: #555; margin-top: 4px; font-size: 11px; }
      .c-err { color: #b91c1c; margin-top: 4px; font-size: 11px; }
      .c-act { display: flex; gap: 6px; margin-top: 8px; }
      .c-act button { flex: 1; font-size: 11px; padding: 4px 6px; border: 1px solid #bbb; background: #f9fafb; border-radius: 5px; cursor: pointer; }
      .c-act button:hover { background: #eef2ff; }
      .empty { font-size: 12px; color: #666; padding: 4px; }
    `;
  }

  async function openBoard() {
    const found = findListTable();
    if (!found) { alert("Couldn't find the COTS list table on this page."); return; }
    const items = readListRows(found).sort(sortItems);
    if (!items.length) { alert("No COTS rows found in the current list."); return; }

    const win = openWin(window, 1400, 950);
    if (!win) return;
    const doc = win.document;
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>COTS Kanban Board</title><style>${boardCSS()}</style></head><body>
      <header>
        <div><h1>COTS Kanban Board</h1><div class="sub">${items.length} item(s) from the current ProShop list · KAN items outlined and listed first</div></div>
        <span class="progress" id="prog"></span>
        <span class="spacer"></span>
        <button data-act="print-reorder-orders" disabled>Print order cards: Reorder now</button>
        <button data-act="print-all-shelf" disabled>Print shelf labels: all</button>
      </header>
      <div class="cols" id="cols"></div>
    </body></html>`);
    doc.close();

    const colsEl = doc.getElementById("cols");
    const progEl = doc.getElementById("prog");
    let pending = false;
    const render = () => {
      pending = false;
      colsEl.innerHTML = COLUMNS.map((c) => {
        const inCol = items.map((it, i) => [it, i]).filter(([it]) => {
          const st = statusOf(it);
          return c.key === "nomin" ? (st === "nomin" || st === "error") && it.loaded : st === c.key && it.loaded;
        });
        return `<div class="col col-${c.key}"><h2><span>${c.title}</span><span>${inCol.length}</span></h2>
          <div class="hint">${esc(c.hint)}</div>
          ${inCol.length ? inCol.map(([it, i]) => cardHTML(it, i)).join("") : `<div class="empty">—</div>`}</div>`;
      }).join("");
      const done = items.filter((i) => i.loaded).length;
      progEl.textContent = done < items.length ? `Loading ${done}/${items.length}…` : `Loaded ${items.length} item(s)`;
    };
    const schedule = () => { if (!pending) { pending = true; setTimeout(render, 100); } };

    doc.addEventListener("click", (ev) => {
      const b = ev.target.closest?.("button[data-act]");
      if (!b) return;
      const act = b.dataset.act;
      if (act === "shelf" || act === "order") {
        const it = items[+b.dataset.idx];
        if (it) renderLabels([it], act, { hostWin: win });
      } else if (act === "print-reorder-orders") {
        const list = items.filter((it) => statusOf(it) === "reorder");
        if (!list.length) { win.alert("Nothing is at or below its reorder point."); return; }
        renderLabels(list, "order", { hostWin: win });
      } else if (act === "print-all-shelf") {
        renderLabels(items, "shelf", { hostWin: win });
      }
    });

    render();
    await runPool(items, CONCURRENCY, async (it) => { await loadItemDetails(it); schedule(); });
    render();
    doc.querySelectorAll("header button").forEach((b) => (b.disabled = false));
  }

  // ----------------- buttons + visibility -----------------
  const isCotsPath = () => /\/procnc\/ots(\/|$)/i.test(location.pathname);
  const isRecordPage = () => /\/procnc\/ots\/[^\/?#]+/i.test(location.pathname) && !findListTable();
  const isListPage = () => isCotsPath() && !!findListTable();

  const pos = kcfg.buttons || {};
  const right = pos.right || cfg.button?.position?.right || "150px";
  function makeBtn(id, text, bottom, onClick) {
    const b = document.createElement("button");
    b.id = id;
    b.textContent = text;
    Object.assign(b.style, {
      position: "fixed", zIndex: 2147483647, padding: "10px 14px", fontSize: "14px", fontFamily: FONT,
      background: "#111", color: "#fff", border: "1px solid #444", borderRadius: "10px",
      boxShadow: "0 2px 10px rgba(0,0,0,0.25)", cursor: "pointer", right, bottom, display: "none"
    });
    b.addEventListener("mouseenter", () => (b.style.background = "#222"));
    b.addEventListener("mouseleave", () => (b.style.background = "#111"));
    b.addEventListener("click", async () => {
      try { await onClick(b); }
      catch (err) { console.error("[APW kanban]", err); alert("Sorry — something went wrong building the Kanban output."); }
    });
    document.documentElement.appendChild(b);
    return b;
  }

  const shelfBtn = makeBtn("apw-kanban-shelf-btn", "Print Shelf Label", pos.shelfBottom || "62px",
    () => renderLabels([currentRecordItem()], "shelf"));
  const orderBtn = makeBtn("apw-kanban-order-btn", "Print Order Card", pos.orderBottom || "106px",
    () => renderLabels([currentRecordItem()], "order"));
  const boardBtn = makeBtn("apw-kanban-board-btn", "Kanban Board", pos.boardBottom || "18px", async (b) => {
    const orig = b.textContent;
    b.disabled = true; b.textContent = "Opening board…";
    try { await openBoard(); } finally { b.disabled = false; b.textContent = orig; }
  });

  const printHide = document.createElement("style");
  printHide.textContent = `@media print { #apw-kanban-shelf-btn, #apw-kanban-order-btn, #apw-kanban-board-btn { display: none !important; } }`;
  (document.head || document.documentElement).appendChild(printHide);

  function updateVisibility() {
    const rec = isRecordPage(), list = !rec && isListPage();
    shelfBtn.style.display = rec ? "inline-block" : "none";
    orderBtn.style.display = rec ? "inline-block" : "none";
    boardBtn.style.display = list ? "inline-block" : "none";
  }
  updateVisibility();

  // ProShop swaps content without full reloads: re-check (throttled) on DOM changes and history moves.
  let visTimer = null;
  const queueVisibility = () => {
    if (visTimer) return; // throttle: at most one check per 300 ms
    visTimer = setTimeout(() => { visTimer = null; updateVisibility(); }, 300);
  };
  new MutationObserver(queueVisibility).observe(document, { childList: true, subtree: true });
  window.addEventListener("popstate", queueVisibility);

  // Exposed for testing / console use.
  window.__APW_KANBAN = { extractFromDoc, statusOf, readListRows, findListTable, shelfMarkup, orderMarkup, cleanRecordUrl, idFromUrl, num };
})();
