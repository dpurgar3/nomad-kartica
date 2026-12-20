'use strict';
// Određuje lokal iz adrese (/v/<oznaka>/…) i svim pozivima prema /api/ dodaje zaglavlje X-Venue.
// Na korijenu stranice (bez /v/…) radi zadani lokal (NOMAd).
(function () {
  var m = location.pathname.match(/^\/v\/([a-z0-9-]{1,40})(?:\/|$)/);
  var slug = m ? m[1] : '';
  window.NMD_VENUE = slug;
  window.NMD_BASE = slug ? '/v/' + slug : '';
  if (!slug) return;
  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var u = typeof input === 'string' ? input : (input && input.url) || '', p = '';
    try { p = new URL(u, location.href).pathname; } catch (e) {}
    if (/^\/api\//.test(p)) {
      var h = new Headers((init && init.headers) || (typeof input !== 'string' && input && input.headers) || {});
      if (!h.has('X-Venue')) h.set('X-Venue', slug);
      init = Object.assign({}, init || {}, { headers: h });
    }
    return realFetch(input, init);
  };
})();
