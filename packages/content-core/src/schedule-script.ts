// Shows or hides the element just before it by its data-starts-at and
// data-ends-at, with homepageBannerWindow's rule (inclusive start, exclusive
// end; a bad or empty window hides). It runs inline after each scheduled
// element (underwriting bookings, the Home announcement, the election banner),
// so a cached page served after a boundary paints the right state at once and
// nothing below the element moves when a deferred module loads. The HTML parser
// can stop between an element and its script (a network chunk ends there) and
// let the browser paint; each element carries data-schedule-pending, which
// public-site.css hides when scripting is on, and the script removes it once
// the element's state is right. Without scripting the build-time state shows. The first copy
// on a page keeps one list and one timer, so every element changes in the same
// pass at a boundary: a booking that ends hands its place to the next booking
// in the same frame. A page section with a hide time (section-hide.ts) carries
// the script as its last child, marked data-hide-section; a passed section is
// removed, not hidden, so neighbor styles see the page without it. One script
// serves both because each hash takes room in the policy line, which Cloudflare
// limits to 2,000 characters. Both policies allow the script by hash.
export const SCHEDULE_SCRIPT = `(function () {
  var script = document.currentScript;
  var section = script.hasAttribute('data-hide-section') && script.parentElement;
  var element = section || script.previousElementSibling;
  if (section) script.remove();
  var page = window.njpbsSchedule;
  if (!page) {
    var timer;
    var instant = function (value) {
      if (value === undefined) return undefined;
      var parsed = Date.parse(value);
      return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
    };
    page = window.njpbsSchedule = { elements: [] };
    page.update = function () {
      clearTimeout(timer);
      var now = Date.now();
      var next;
      page.elements.forEach(function (node) {
        var start = instant(node.dataset.startsAt);
        var end = instant(node.dataset.hideAfter || node.dataset.endsAt);
        var valid = !Number.isNaN(start) && !Number.isNaN(end) && !(start !== undefined && end !== undefined && start >= end);
        node.hidden = !(valid && (start === undefined || now >= start) && (end === undefined || now < end));
        if (node.hidden && node.dataset.hideAfter) node.remove();
        if (!valid) return;
        [start, end].forEach(function (time) {
          if (time !== undefined && time > now && (next === undefined || time < next)) next = time;
        });
      });
      if (next !== undefined) timer = setTimeout(page.update, Math.min(2147483647, Math.max(1, next - now)));
    };
    addEventListener('pageshow', page.update);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) page.update();
    });
  }
  page.elements.push(element);
  page.update();
  element.removeAttribute('data-schedule-pending');
})();`;

export const SCHEDULE_SCRIPT_HASH = "sha256-vxfP7lnMhKxc8CTP8VnBgOI+o3A2ORJMzp7aBM/SCe0=";
