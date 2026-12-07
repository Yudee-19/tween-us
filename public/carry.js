// Song Queue became ’Tween Us and moved from sang.yudee.app (and the workers.dev address) to
// tweenus.yudee.app. Browsers keep saved data per address, so the old address hands this browser's
// saved name, browser id, host key and sound settings over in the link's #fragment (which is never
// sent to any server). This takes them in, only when they really came from the old address and only
// for settings this browser doesn't have yet, then removes the fragment from the address bar.
(function () {
  var m = location.hash.match(/^#sqm=([A-Za-z0-9%_.~+/=-]+)$/);
  if (!m) return;
  var from = /^https:\/\/(sang\.yudee\.app|song-queue\.19-yudee\.workers\.dev)\//.test(document.referrer) ||
    // Local testing only (wrangler dev with OLD_HOST_TEST=127.0.0.1): 127.0.0.1 plays the old address.
    (location.hostname === "localhost" && /^http:\/\/127\.0\.0\.1:\d+\//.test(document.referrer));
  try {
    if (from) {
      var data = JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(m[1])))));
      var keep = ["sq-name", "sq-cid", "sq-key", "sq-vol", "sq-listen", "sq-chatsound"];
      for (var i = 0; i < keep.length; i++) {
        var k = keep[i];
        if (typeof data[k] === "string" && localStorage.getItem(k) === null) localStorage.setItem(k, data[k].slice(0, 200));
      }
    }
  } catch (e) {}
  history.replaceState(null, "", location.pathname + location.search);
})();
