/*
 * Ricci's Catering modal.
 *
 * Collects the tray cart, pickup details, and contact info, then posts a
 * structured order (item ids + quantities only — no prices) to the CRM's
 * /api/catering, which prices it server-side and returns a Square-hosted
 * checkout page. Catering orders are PREPAID — the shop only sees a real
 * order once Square reports the charge, same as the pepperoni pre-order.
 *
 * Prices shown here are for the customer's benefit only; the real charge is
 * computed on the server from src/catering-catalog.ts, so a stale price here
 * can never under- or over-charge anyone.
 */
(function () {
  var ITEMS = [
    { id: 'rolls',     name: "Lil's Sausage Rolls",       unit: 'each',             price: 16.99 },
    { id: 'pepperoni_roll', name: 'Pepperoni Roll',       unit: 'each',             price: 16.99 },
    { id: 'pep_sm',    name: 'Stuffed Banana Peppers',    unit: 'Small Tray (6 pc)',  price: 23.99 },
    { id: 'pep_lg',    name: 'Stuffed Banana Peppers',    unit: 'Large Tray (12 pc)', price: 44.99 },
    { id: 'hot_sm',    name: 'Hot Italian Sausage',       unit: 'Small Tray (12 pc)', price: 47.99 },
    { id: 'hot_lg',    name: 'Hot Italian Sausage',       unit: 'Large Tray (24 pc)', price: 89.99 },
    { id: 'sweet_sm',  name: 'Sweet Italian Sausage',     unit: 'Small Tray (12 pc)', price: 47.99, askSauce: true },
    { id: 'sweet_lg',  name: 'Sweet Italian Sausage',     unit: 'Large Tray (24 pc)', price: 89.99, askSauce: true },
    { id: 'mb_sm',     name: 'Meatballs (2 oz)',          unit: 'Small Tray (12 pc)', price: 29.99 },
    { id: 'mb_lg',     name: 'Meatballs (2 oz)',          unit: 'Large Tray (24 pc)', price: 53.99 },
    { id: 'mac',       name: "Mac N' Cheese w/ Hot Sausage", unit: 'Small Tray',      price: 39.99 },
    { id: 'lasagna',   name: 'Sausage Lasagna',           unit: 'Small Tray (12 servings)', price: 71.99, chooseLasagna: true },
    { id: 'buns',      name: "Mancini's Sausage Buns",    unit: 'per dozen',          price: 6.00 }
  ];

  var TAX_RATE = 0.07;
  var reviewing = false;
  var previousFocus;
  var sectionVisibility = [];

  function money(n) {
    return '$' + n.toFixed(2);
  }

  // $99 flat courtesy fee on Dec 23–24 pickups (server adds the same; untaxed).
  var XMAS_EVE_FEE = 99;
  function feeNow(subtotal) {
    var d = document.getElementById('c-date');
    return subtotal > 0 && d && /-12-2[34]$/.test(d.value) ? XMAS_EVE_FEE : 0;
  }
  function withTax(subtotal) {
    return subtotal * (1 + TAX_RATE);
  }

  function itemRow(item) {
    var extra = '';
    if (item.askSauce) {
      extra = '<div class="cater-item-extra">' +
        '<label><input type="checkbox" data-sauce="' + item.id + '"> Add Ricci\'s homemade tomato sauce</label>' +
      '</div>';
    }
    if (item.chooseLasagna) {
      extra = '<div class="cater-item-extra">' +
        '<label><input type="radio" name="lasagna_kind" value="Hot" checked> Hot sausage</label>' +
        '<label><input type="radio" name="lasagna_kind" value="Sweet"> Sweet sausage</label>' +
      '</div>';
    }
    return '<div class="cater-item-row" data-item="' + item.id + '">' +
      '<div class="cater-item-name">' + item.name +
        '<small>' + item.unit + '</small>' +
      '</div>' +
      '<div class="cater-quantity-wrap"><div class="cater-qty">' +
        '<button type="button" data-qty-step="-1" aria-label="Decrease">−</button>' +
        '<input type="number" min="0" step="1" value="0" aria-label="Quantity: ' + item.name + ' ' + item.unit + '" data-qty="' + item.id + '" inputmode="numeric">' +
        '<button type="button" data-qty-step="1" aria-label="Increase">+</button>' +
      '</div>' + (item.id === 'buns' ? '<small class="cater-bun-count" id="cater-bun-count" aria-live="polite">0 buns · 12 per dozen</small>' : '') + '</div>' +
      '<div class="cater-item-price">' + money(item.price) + '</div>' +
      extra +
    '</div>';
  }

  function buildModal() {
    var html = '' +
      '<div class="cater-modal" id="cater-modal" role="dialog" aria-modal="true" aria-labelledby="cater-title">' +
      '  <div class="cater-dialog">' +
      '    <div class="cater-header">' +
      '      <span class="eyebrow">Catering Order</span>' +
      '      <h2 id="cater-title">Order Catering Now</h2>' +
      '      <p>24-hour notice on all trays and bread. In-store pickup only. Paid online at checkout.</p>' +
      '      <button type="button" class="cater-close" id="cater-close" aria-label="Close">×</button>' +
      '    </div>' +
      '    <form class="cater-body" id="cater-form" novalidate>' +
      '      <input type="text" name="_hp" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px">' +
      '      <div class="cater-section">' +
      '        <div class="cater-section-head"><span class="eyebrow">Step 01</span><h3>Your Information</h3></div>' +
      '        <div class="cater-grid-2">' +
      '          <div class="cater-field" style="grid-column:1/-1;"><label for="c-name">Name</label><input id="c-name" name="name" type="text" autocomplete="name" required></div>' +
      '          <div class="cater-field"><label for="c-email">Email</label><input id="c-email" name="email" type="email" autocomplete="email" required></div>' +
      '          <div class="cater-field"><label for="c-phone">Phone</label><input id="c-phone" name="phone" type="tel" autocomplete="tel" required></div>' +
      '        </div>' +
      '      </div>' +
      '      <div class="cater-section">' +
      '        <div class="cater-section-head"><span class="eyebrow">Step 02</span><h3>Pickup Details</h3></div>' +
      '        <div class="cater-grid-2">' +
      '          <div class="cater-field"><label for="c-date">Day / Date</label><input id="c-date" name="date" type="date" required></div>' +
      '          <div class="cater-field"><label for="c-time">Time of Pickup</label><input id="c-time" name="time" type="time" required></div>' +
      '        </div>' +
      '        <div class="cater-field" style="margin-top:14px;">' +
      '          <label>Tray Preparation</label>' +
      '          <div class="cater-switch">' +
      '            <div class="cater-switch-label">How would you like the trays?<small>Prepared hot = ready to serve. Cool down = chilled for reheating at home.</small></div>' +
      '            <div class="cater-toggle" id="c-prep-toggle" data-active="hot">' +
      '              <button type="button" class="cater-toggle-opt" data-prep="hot" aria-pressed="true">Hot</button>' +
      '              <button type="button" class="cater-toggle-opt" data-prep="cool" aria-pressed="false">Cool Down</button>' +
      '            </div>' +
      '          </div>' +
      '        </div>' +
      '      </div>' +
      '      <div class="cater-section">' +
      '        <div class="cater-section-head"><span class="eyebrow">Step 03</span><h3>Trays &amp; Items</h3></div>' +
      '        <div class="cater-items">' + ITEMS.map(itemRow).join('') + '</div>' +
      '      </div>' +
      '      <div class="cater-section cater-gratuity">' +
      '        <label class="cater-switch cater-grat-card" for="c-grat">' +
      '          <div class="cater-switch-label">Thank the ladies in the shop<small>Add a tip that goes fully to the ladies who make your order.</small></div>' +
      '          <input type="checkbox" id="c-grat" class="cater-grat-input"><span class="cater-grat-box" aria-hidden="true"></span>' +
      '        </label>' +
      '        <div class="cater-grat-opts" id="c-grat-opts" hidden>' +
      '          <div class="cater-toggle cater-grat-toggle" role="radiogroup" aria-label="Tip amount">' +
      '            <label class="cater-toggle-opt"><input type="radio" name="grat_mode" value="pct" checked>20% <span id="c-grat-pct-amt"></span></label>' +
      '            <label class="cater-toggle-opt"><input type="radio" name="grat_mode" value="custom">Custom</label>' +
      '          </div>' +
      '          <div class="cater-grat-custom-wrap"><span>$</span><input type="number" id="c-grat-custom" min="0" step="1" inputmode="decimal" placeholder="0" aria-label="Custom tip amount"></div>' +
      '        </div>' +
      '      </div>' +
      '      <div class="cater-section">' +
      '        <div class="cater-section-head"><span class="eyebrow">Step 04</span><h3>Notes</h3></div>' +
      '        <div class="cater-field"><label for="c-notes">Anything else we should know?</label><textarea id="c-notes" name="notes" placeholder="Headcount, allergies, special requests..."></textarea></div>' +
      '      </div>' +
      '      <section class="cater-review" id="cater-review" hidden aria-labelledby="cater-review-title">' +
      '        <h3 id="cater-review-title" tabindex="-1">Review your order</h3>' +
      '        <div id="cater-review-lines"></div>' +
      '        <dl class="cater-review-totals" id="cater-review-totals"></dl>' +
      '        <div class="cater-review-details">' +
      '          <div><h4>Pickup</h4><p id="cater-review-pickup"></p></div>' +
      '          <div><h4>Contact</h4><p id="cater-review-contact"></p></div>' +
      '          <div id="cater-review-notes-block"><h4>Notes</h4><p id="cater-review-notes"></p></div>' +
      '        </div>' +
      '        <p class="cater-review-note">Your order is confirmed after payment. Final pricing is shown at checkout.</p>' +
      '        <button type="button" class="btn btn-outline-dark" id="cater-edit">Edit order</button>' +
      '      </section>' +
      '      <span class="crm-status cater-status" role="status"></span>' +
      '    </form>' +
      '    <div class="cater-footer">' +
      '      <div class="cater-total">Estimated Total <small>(incl. 7% tax)</small><span id="cater-total">$0.00</span></div>' +
      '      <div class="cater-actions">' +
      '        <button type="button" class="btn btn-primary" id="cater-submit">Review Order</button>' +
      '      </div>' +
      '    </div>' +
      '  </div>' +
      '</div>';
    var wrap = document.createElement('div');
    wrap.innerHTML = html;
    document.body.appendChild(wrap.firstChild);
  }

  function getQty(id) {
    var el = document.querySelector('[data-qty="' + id + '"]');
    return el ? Math.max(0, parseInt(el.value, 10) || 0) : 0;
  }

  function subtotalNow() {
    return ITEMS.reduce(function (t, it) { return t + getQty(it.id) * it.price; }, 0);
  }

  // Gratuity is on the pre-tax subtotal and is not taxed.
  function gratuityFor(subtotal) {
    var box = document.getElementById('c-grat');
    if (!box || !box.checked) return 0;
    var mode = document.querySelector('input[name="grat_mode"]:checked');
    if (mode && mode.value === 'custom') {
      var v = parseFloat(document.getElementById('c-grat-custom').value);
      return v > 0 ? Math.round(v * 100) / 100 : 0;
    }
    return Math.round(subtotal * 20) / 100;
  }

  function recalcTotal() {
    var total = 0;
    ITEMS.forEach(function (it) {
      var q = getQty(it.id);
      total += q * it.price;
      var row = document.querySelector('.cater-item-row[data-item="' + it.id + '"]');
      if (row) row.classList.toggle('has-qty', q > 0);
    });
    var el = document.getElementById('cater-total');
    if (el) el.textContent = money(withTax(total) + gratuityFor(total) + feeNow(total));
    var pctAmt = document.getElementById('c-grat-pct-amt');
    if (pctAmt) pctAmt.textContent = total > 0 ? '(' + money(Math.round(total * 20) / 100) + ')' : '';
    var buns = document.getElementById('cater-bun-count');
    if (buns) buns.textContent = (getQty('buns') * 12) + ' buns · 12 per dozen';
  }

  function editOrder() {
    reviewing = false;
    document.querySelectorAll('#cater-form > .cater-section').forEach(function (section, i) {
      section.hidden = sectionVisibility[i] || false;
    });
    document.getElementById('cater-review').hidden = true;
    document.getElementById('cater-submit').textContent = 'Review Order';
    var first = document.querySelector('#cater-form .cater-section:not([hidden]) input');
    if (first) first.focus();
  }

  function reviewOrder(lines) {
    var container = document.getElementById('cater-review-lines');
    container.replaceChildren();
    var subtotal = 0;
    lines.forEach(function (line) {
      var item = ITEMS.find(function (it) { return it.id === line.id; });
      subtotal += item.price * line.qty;
      var row = document.createElement('div');
      row.className = 'cater-review-line';
      var label = document.createElement('span');
      var name = document.createElement('strong');
      name.className = 'cater-review-name';
      name.textContent = item.name;
      var detail = document.createElement('small');
      detail.className = 'cater-review-description';
      detail.textContent = 'Qty ' + line.qty + ' · ' + item.unit +
        (line.id === 'buns' ? ' (' + line.qty * 12 + ' buns)' : '') +
        (line.sauce ? ' · With tomato sauce' : '') +
        (line.lasagnaKind ? ' · ' + line.lasagnaKind + ' sausage' : '');
      label.append(name, detail);
      var price = document.createElement('strong');
      price.className = 'cater-review-price';
      price.textContent = money(item.price * line.qty);
      row.append(label, price);
      container.appendChild(row);
    });
    var grat = gratuityFor(subtotal);
    document.getElementById('cater-review-totals').innerHTML =
      '<dt>Subtotal</dt><dd>' + money(subtotal) + '</dd>' +
      '<dt>Estimated tax (7%)</dt><dd>' + money(subtotal * TAX_RATE) + '</dd>' +
      (feeNow(subtotal) ? '<dt>Holiday courtesy fee</dt><dd>' + money(feeNow(subtotal)) + '</dd>' : '') +
      (grat ? '<dt>Tip for the ladies in the shop</dt><dd>' + money(grat) + '</dd>' : '') +
      '<dt class="cater-review-grand-total">Estimated total</dt><dd class="cater-review-grand-total">' + money(withTax(subtotal) + grat + feeNow(subtotal)) + '</dd>';
    var fields = document.getElementById('cater-form').elements;
    var pickup = new Date(fields.date.value + 'T' + fields.time.value);
    document.getElementById('cater-review-pickup').textContent = pickup.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) + ' at ' + pickup.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '\nIn-store pickup · ' +
      (document.getElementById('c-prep-toggle').dataset.active === 'cool' ? 'Chilled for reheating' : 'Prepared hot');
    document.getElementById('cater-review-contact').textContent = fields.name.value + '\n' + fields.email.value + '\n' + fields.phone.value;
    document.getElementById('cater-review-notes').textContent = fields.notes.value;
    document.getElementById('cater-review-notes-block').hidden = !fields.notes.value.trim();
    sectionVisibility = [];
    document.querySelectorAll('#cater-form > .cater-section').forEach(function (section) {
      sectionVisibility.push(section.hidden);
      section.hidden = true;
    });
    reviewing = true;
    document.getElementById('cater-review').hidden = false;
    document.getElementById('cater-submit').textContent = 'Continue to Payment';
    document.getElementById('cater-review-title').focus();
  }

  /** Read the cart into {id, qty, sauce?, lasagnaKind?} lines — no prices, no names. */
  function buildCartLines() {
    var lines = [];
    ITEMS.forEach(function (it) {
      var q = getQty(it.id);
      if (q <= 0) return;
      var line = { id: it.id, qty: q };
      if (it.askSauce) {
        var sauce = document.querySelector('[data-sauce="' + it.id + '"]');
        line.sauce = !!(sauce && sauce.checked);
      }
      if (it.chooseLasagna) {
        var kind = document.querySelector('input[name="lasagna_kind"]:checked');
        line.lasagnaKind = kind ? kind.value : 'Hot';
      }
      lines.push(line);
    });
    return lines;
  }

  function markFieldInvalid(el) {
    if (!el || el.classList.contains('field-invalid')) return;
    el.classList.add('field-invalid');
    var clear = function () {
      el.classList.remove('field-invalid');
      el.removeEventListener('input', clear);
    };
    el.addEventListener('input', clear);
  }

  function showStatus(status, text, invalidFields) {
    invalidFields = invalidFields || [];
    invalidFields.forEach(markFieldInvalid);
    status.textContent = text;
    var target = invalidFields[0] || status;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (invalidFields[0]) invalidFields[0].focus();
  }

  function errorMessage(code) {
    if (code === 'payments_unavailable' || code === 'checkout_unavailable') {
      return 'Online catering orders are temporarily unavailable — please call the shop at 412-331-9531.';
    }
    if (code === 'invalid_email') return 'Please enter a valid email address.';
    if (code === 'missing_contact') return 'Please add your name and phone number.';
    if (code === 'invalid_pickup') return 'Please choose a pickup date and time.';
    if (code === 'empty_order') return 'Please add at least one item to your order.';
    if (code === 'rate_limited') return 'Too many attempts — wait a moment and try again.';
    return "Couldn't reach checkout just now — please try again, or call 412-331-9531.";
  }

  function submitOrder() {
    var form = document.getElementById('cater-form');
    var status = form.querySelector('.crm-status');

    // Honeypot: silently "succeed" for bots without creating an order or a charge.
    if (form.elements._hp && form.elements._hp.value) return;

    var name = form.name.value.trim();
    var email = form.email.value.trim();
    var phone = form.phone.value.trim();
    var date = form.date.value;
    var time = form.time.value;
    var toggle = document.getElementById('c-prep-toggle');
    var prep = toggle.getAttribute('data-active') === 'cool' || /-12-24$/.test(date) ? 'cool' : 'hot';
    var notes = form.notes.value.trim();

    if (!name || !email || !phone || !date || !time) {
      showStatus(status, 'Please fill in your name, email, phone, pickup date, and pickup time.', [
        !name && form.name, !email && form.email, !phone && form.phone,
        !date && form.date, !time && form.time
      ].filter(Boolean));
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showStatus(status, 'Please enter a valid email address so we can send your receipt.', [form.email]);
      return;
    }
    var lines = buildCartLines();
    if (lines.length === 0) {
      showStatus(status, 'Please add at least one item to your order.', []);
      return;
    }

    var btn = document.getElementById('cater-submit');
    if (btn.disabled) return;
    if (!reviewing) {
      status.textContent = '';
      reviewOrder(lines);
      return;
    }
    var prevLabel = btn.textContent;
    btn.disabled = true;
    document.getElementById('cater-edit').disabled = true;
    btn.textContent = 'Opening checkout…';
    status.textContent = '';

    fetch(window.CRM_BASE + '/api/catering', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: email,
        name: name,
        phone: phone,
        event_date: date,
        pickup_time: time,
        prep: prep,
        notes: notes,
        source: 'catering-modal',
        gratuity: gratuityFor(subtotalNow()),
        lines: lines
      })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        return { ok: res.ok && j.ok, url: j.checkout_url, error: j.error };
      });
    }).catch(function () {
      return { ok: false };
    }).then(function (r) {
      if (r.ok && r.url) {
        // Leave the page — the order isn't real until Square takes payment.
        window.location.href = r.url;
        return;
      }
      btn.disabled = false;
      document.getElementById('cater-edit').disabled = false;
      btn.textContent = prevLabel;
      status.textContent = errorMessage(r.error);
    });
  }

  function tomorrowISO() {
    var d = new Date();
    d.setDate(d.getDate() + 1);
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function openModal() {
    var modal = document.getElementById('cater-modal');
    if (!modal) return;
    previousFocus = document.activeElement;
    modal.classList.add('is-open');
    document.body.classList.add('cater-open');
    var dateInput = document.getElementById('c-date');
    if (dateInput && !dateInput.value) dateInput.value = tomorrowISO();
    syncCoolOnly();
    var timeInput = document.getElementById('c-time');
    if (timeInput && !timeInput.value) timeInput.value = '13:00';
    var first = modal.querySelector('input, textarea, button');
    if (first) setTimeout(function () { first.focus(); }, 50);
  }

  function closeModal() {
    var modal = document.getElementById('cater-modal');
    if (!modal) return;
    modal.classList.remove('is-open');
    document.body.classList.remove('cater-open');
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
  }

  function wire() {
    buildModal();

    document.querySelectorAll('[data-open-catering]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        openModal();
      });
    });

    var modal = document.getElementById('cater-modal');
    document.getElementById('cater-close').addEventListener('click', closeModal);
    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal.classList.contains('is-open')) closeModal();
      if (e.key === 'Tab' && modal.classList.contains('is-open')) {
        var focusable = Array.from(modal.querySelectorAll('button:not(:disabled), input:not([tabindex="-1"]), textarea, [tabindex="0"]')).filter(function (el) { return el.getClientRects().length; });
        var first = focusable[0], last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });

    modal.addEventListener('click', function (e) {
      var step = e.target.getAttribute('data-qty-step');
      if (!step) return;
      var row = e.target.closest('.cater-item-row');
      var input = row && row.querySelector('input[data-qty]');
      if (!input) return;
      var v = Math.max(0, (parseInt(input.value, 10) || 0) + parseInt(step, 10));
      input.value = v;
      recalcTotal();
    });

    modal.addEventListener('change', function (e) {
      if (e.target.id === 'c-grat') document.getElementById('c-grat-opts').hidden = !e.target.checked;
      if (e.target.id === 'c-grat' || e.target.name === 'grat_mode') recalcTotal();
    });
    modal.addEventListener('focusin', function (e) {
      if (e.target.id === 'c-grat-custom') document.querySelector('input[name="grat_mode"][value="custom"]').checked = true;
    });

    modal.addEventListener('input', function (e) {
      if (e.target.id === 'c-grat-custom') recalcTotal();
      if (e.target.matches('input[data-qty]')) {
        e.target.value = Math.max(0, parseInt(e.target.value, 10) || 0);
        recalcTotal();
      }
    });

    var toggle = document.getElementById('c-prep-toggle');
    toggle.addEventListener('click', function (e) {
      var opt = e.target.closest('[data-prep]');
      if (!opt) return;
      if (opt.disabled) return;
      toggle.setAttribute('data-active', opt.getAttribute('data-prep'));
      toggle.querySelectorAll('[data-prep]').forEach(function (button) {
        button.setAttribute('aria-pressed', String(button === opt));
      });
    });

    document.getElementById('cater-submit').addEventListener('click', submitOrder);
    document.getElementById('cater-edit').addEventListener('click', editOrder);
    document.getElementById('cater-form').addEventListener('submit', function (e) { e.preventDefault(); submitOrder(); });

    var dateInput = document.getElementById('c-date');
    dateInput.min = tomorrowISO();
    dateInput.addEventListener('input', syncCoolOnly);
    dateInput.addEventListener('change', syncCoolOnly);
    syncCoolOnly();
  }

  // Christmas Eve (Dec 24): cool-down trays only, no hot pickups.
  function syncCoolOnly() {
    var dateInput = document.getElementById('c-date');
    var toggle = document.getElementById('c-prep-toggle');
    if (!dateInput || !toggle) return;
    var coolOnly = /-12-24$/.test(dateInput.value);
    recalcTotal();
    var hot = toggle.querySelector('[data-prep="hot"]');
    hot.disabled = coolOnly;
    if (coolOnly) {
      toggle.setAttribute('data-active', 'cool');
      toggle.querySelectorAll('[data-prep]').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-prep') === 'cool'));
      });
    }
    var note = document.getElementById('c-prep-note');
    if (!note) {
      note = document.createElement('p');
      note.id = 'c-prep-note';
      note.className = 'cater-prep-note';
      note.style.cssText = 'margin:8px 0 0;font-size:.9em;';
      note.textContent = 'Christmas Eve pickups are cool-down trays only, chilled for reheating at home.';
      toggle.closest('.cater-field').appendChild(note);
    }
    note.hidden = !coolOnly;
    var feeNote = document.getElementById('c-fee-note');
    if (!feeNote) {
      feeNote = document.createElement('p');
      feeNote.id = 'c-fee-note';
      feeNote.style.cssText = 'margin:8px 0 0;font-size:.9em;';
      feeNote.textContent = 'We\'re at capacity for Dec 23 and 24, and our crew is working double time so your family\'s trays are ready. If you need a pickup on one of those days, a $99 holiday fee goes to our staff, and we\'ll do our best to make it work. Thank you for supporting them.';
      dateInput.closest('.cater-field').appendChild(feeNote);
    }
    feeNote.hidden = !/-12-2[34]$/.test(dateInput.value);
  }

  window.RicciCatering = { open: openModal };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }
})();
