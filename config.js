window.PROSHOP_LABEL_CONFIG = {
  // Match EVERYTHING under /procnc/ (covers tools, ots, workorders, fixtures, parts/sequence, etc.)
  pageMatch: /\/procnc\//i,

  selectors: {
    toolNumber: '', description: '', edp: '', image: '',
    // optional: dedicated selector for the WO part picture
    workImage: '.part-images img, [alt*="Part"] img, .MuiCardMedia-root img',
    image: ''
  },

  // DK-11201 (3.5" × 1.1")
  label: { widthIn: 3.5, heightIn: 1.1 },

  // Tooling tag layout (2.2" tag area with a 0.25" footer band)
  tag: { widthIn: 2.2, footerIn: 0.25 },

  //Nudge ONLY the tool tag right/down a hair to avoid clipping
  printOffset: { leftIn: 0.04, topIn: 0.02 },

  // native bridge (off by default; you're using manual print)
  bridge: { host: 'com.apw.printbridge', printer: 'Brother QL-1110NWB', template_key: 'tool_storage_29x90', send: false },

  // position only — content.js sets button text dynamically
  button: { position: { right: '150px', bottom: '18px' } },

  // ---------------- Kanban (kanban.js) ----------------
  kanban: {
    // Field labels exactly as they appear on a ProShop COTS record. Each field tries the
    // labels in order and uses the first one found — edit these if a value comes out blank.
    fields: {
      id:          ['COTS Id', 'COTS ID', 'COTS #'],
      type:        ['COTS Type', 'Type'],
      aka:         ['A.K.A.', 'AKA'],
      description: ['Description'],
      qty:         ['Qty In Shop', 'Qty', 'Qty On Hand', 'On Hand', 'Quantity'],
      // Min = ProShop "Safety Stock" (Inventory Highlights). It's the reorder trigger and the
      // default order qty on the order card (adjustable in the print window).
      min:         ['Safety Stock', 'Min Qty', 'Minimum Qty', 'Min', 'Reorder Point'],
      // A "Location: ..." field or Location column if one exists; otherwise built from locationColumns.
      location:    ['Location', 'Bin Location', 'Bin', 'Storage Location'],
      vendor:      ['Vendor', 'Preferred Vendor', 'Supplier'],
      edp:         ['EDP#', 'EDP #', 'EDP', 'Vendor Part #', 'Mfg Part #']
    },
    // Storage table on the COTS record: [column header, short name printed on the label]
    locationColumns: [['Rack', 'Rack'], ['Shelf', 'Shelf'], ['Position', 'Pos']],
    panelTitle: 'COTS Details',   // record panel searched first
    lowFactor: 1.25,              // "Low" column = qty within 25% above min
    concurrency: 4,               // record pages fetched at once when building the board
    // Stacked above the existing "Print COTS Label" button on record pages
    buttons: { shelfBottom: '62px', orderBottom: '106px', boardBottom: '18px' }
  }
};
