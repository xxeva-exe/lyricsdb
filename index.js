// LyricsDB Extension for Mornye v1.0.4
// Lyrics provider using the free public LyricsDB API (no key).
// GET {baseUrl}/api/lyrics/fuzzy?title=..&artist=..&format=ttml

var state = {
  baseUrl: "https://lyricsdb.kollod.dev",
  includeRoman: true,
  includeTranslation: false
};

function initialize(config) {
  var s = (config && config.settings) ? config.settings : (config || {});
  if (s.baseUrl) state.baseUrl = String(s.baseUrl).replace(/\/+$/, "");
  state.includeRoman = !(s.includeRoman === false || s.includeRoman === "false");
  state.includeTranslation = (s.includeTranslation === true || s.includeTranslation === "true");
  log.info("LyricsDB extension initialized, base=" + state.baseUrl);
}

function cleanup() {}

function parseTimeMs(t) {
  if (!t) return -1;
  t = String(t).trim();
  var m = t.match(/^(?:(\d+):)?(\d+)(?:\.(\d+))?s?$/);
  if (!m) {
    var f = parseFloat(t);
    return isNaN(f) ? -1 : Math.round(f * 1000);
  }
  var mins = m[1] ? parseInt(m[1], 10) : 0;
  var secs = parseInt(m[2], 10);
  var frac = m[3] ? parseFloat("0." + m[3]) : 0;
  return Math.round((mins * 60 + secs + frac) * 1000);
}

function msToInlineLRC(ms) {
  var totalSec = Math.floor(ms / 1000);
  var mm = Math.floor(totalSec / 60);
  var ss = totalSec % 60;
  var cs = Math.floor((ms % 1000) / 10);
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  return "<" + pad(mm) + ":" + pad(ss) + "." + pad(cs) + ">";
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(parseInt(n, 10)); })
    .replace(/&amp;/g, "&");
}

function attr(tag, name) {
  var m = tag.match(new RegExp(name.replace(":", "\\:") + '="([^"]*)"'));
  return m ? m[1] : "";
}


function extractBackground(inner) {
  var bg = "";
  var start = inner.indexOf('ttm:role="x-bg"');
  while (start !== -1) {
    var tagStart = inner.lastIndexOf("<span", start);
    var depth = 0, pos = tagStart, end = -1;
    while (pos < inner.length) {
      var open = inner.indexOf("<span", pos);
      var close = inner.indexOf("</span>", pos);
      if (close === -1) break;
      if (open !== -1 && open < close) { depth++; pos = open + 5; }
      else { depth--; pos = close + 7; if (depth === 0) { end = pos; break; } }
    }
    if (end === -1) break;
    var block = inner.substring(tagStart, end);
    block = block.substring(block.indexOf(">") + 1);
    var spanRe = /<span\s([^>]*)>([\s\S]*?)<\/span>/g, sm;
    while ((sm = spanRe.exec(block)) !== null) {
      if (attr(sm[1], "ttm:role")) continue;
      var b = parseTimeMs(attr(sm[1], "begin"));
      if (b >= 0) bg += msToInlineLRC(b);
      bg += decodeEntities(sm[2].replace(/<[^>]+>/g, ""));
    }
    inner = inner.substring(0, tagStart) + inner.substring(end);
    start = inner.indexOf('ttm:role="x-bg"');
  }
  return { inner: inner, bg: bg.trim() };
}

// Parse LyricsDB TTML into ExtLyricsResult (same shape Apple Music ext returns).
function ttmlToLyricsResult(ttml) {
  var lines = [], plainParts = [];
  var pRe = /<p\s([^>]*)>([\s\S]*?)<\/p>/g;
  var pm;
  while ((pm = pRe.exec(ttml)) !== null) {
    var startMs = parseTimeMs(attr(pm[1], "begin"));
    var endMs = parseTimeMs(attr(pm[1], "end"));
    if (startMs < 0) continue;
    var extracted = extractBackground(pm[2]);
    var inner = extracted.inner;
    var words = "", plain = "", roman = "", translation = "";
    var spanRe = /<span\s([^>]*)>([\s\S]*?)<\/span>/g;
    var sm, sawSpan = false;
    while ((sm = spanRe.exec(inner)) !== null) {
      sawSpan = true;
      var role = attr(sm[1], "ttm:role");
      var text = decodeEntities(sm[2].replace(/<[^>]+>/g, ""));
      if (role === "x-roman") { roman += text; continue; }
      if (role === "x-translation") { translation += text; continue; }
      if (role && role.indexOf("x-bg") === 0) continue;
      var sBegin = parseTimeMs(attr(sm[1], "begin"));
      if (sBegin >= 0) words += msToInlineLRC(sBegin);
      words += text;
      plain += text;
    }
    if (!sawSpan) {
      plain = decodeEntities(inner.replace(/<[^>]+>/g, "")).trim();
      words = plain;
    }
    if (!plain.trim()) continue;
    if (extracted.bg) words += "\n[bg:" + extracted.bg + "]";
    var line = { startTimeMs: startMs, words: words, endTimeMs: endMs >= 0 ? endMs : startMs };
    if (state.includeRoman && roman.trim()) line.romanization = roman.trim();
    if (state.includeTranslation && translation.trim()) line.translation = translation.trim();
    lines.push(line);
    plainParts.push(plain.trim());
  }
  if (lines.length === 0) return null;
  var hasRealTiming = lines.length === 1 || lines.some(function (l) { return l.startTimeMs !== lines[0].startTimeMs; });
  return {
    lines: lines,
    syncType: hasRealTiming ? "LINE_SYNCED" : "UNSYNCED",
    instrumental: false,
    plainLyrics: plainParts.join("\n"),
    provider: "LyricsDB"
  };
}

function fetchLyrics(trackName, artistName, albumName, durationSec) {
  if (!trackName || !artistName) return null;
  var url = state.baseUrl + "/api/lyrics/fuzzy?title=" + encodeURIComponent(trackName) +
    "&artist=" + encodeURIComponent(artistName) + "&format=ttml";
  var response;
  try {
    response = http.get(url, { "Accept": "application/xml" });
  } catch (e) {
    log.warn("[LyricsDB] request failed: " + String(e));
    return null;
  }
  if (!response || response.error || response.statusCode !== 200 || !response.body) {
    log.debug("[LyricsDB] no lyrics, HTTP " + (response ? response.statusCode : "none"));
    return null;
  }
  if (String(response.body).indexOf("<tt") === -1) return null;
  return ttmlToLyricsResult(String(response.body));
}

registerExtension({
  initialize: initialize,
  cleanup: cleanup,
  fetchLyrics: fetchLyrics
});

log.info("LyricsDB Extension loaded!");
