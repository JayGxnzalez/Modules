// LNORI (lnori.com) novel module for Shirox
// Author: Jay
// Site selectors ported from the LNori Paperback extension by Catta1997 / The Inkdex maintainers
// https://github.com/Catta1997/general-extensions
// Selectors cross-checked with the LNReader and Manatan Community LNORI sources
// SPDX-License-Identifier: AGPL-3.0-or-later

var BASE_URL = "https://lnori.com";

async function getHtml(url) {
    try {
        var res = await soraFetch(url, { headers: { "Referer": BASE_URL + "/" } });
        var html = res ? await res.text() : "";
        console.log("[lnori] GET " + url + " status=" + (res && res.status) + " len=" + html.length);
        return html;
    } catch (e) {
        console.log("[lnori] fetch failed " + url + ": " + e);
        return "";
    }
}

async function soraFetch(url, options) {
    var o = options || {};
    try {
        return await fetchv2(url, o.headers || {}, o.method || "GET", o.body || null);
    } catch (e) {
        return await fetch(url, o);
    }
}

// ---------- HTML helpers ----------

function decode(s) {
    return String(s || "")
        .replace(/&#x([0-9a-f]+);/gi, function (m, h) { return String.fromCodePoint(parseInt(h, 16)); })
        .replace(/&#(\d+);/g, function (m, d) { return String.fromCodePoint(parseInt(d, 10)); })
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function clean(s) {
    return decode(String(s || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function absolute(href) {
    if (!href) return "";
    if (/^https?:\/\//i.test(href)) return href;
    if (href.indexOf("//") === 0) return "https:" + href;
    return BASE_URL + (href.charAt(0) === "/" ? "" : "/") + href;
}

function attr(tag, name) {
    var m = String(tag || "").match(new RegExp("\\s" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)')", "i"));
    return m ? decode(m[2] !== undefined ? m[2] : m[3]) : "";
}

function hasClass(tag, cls) {
    return (" " + attr(tag, "class") + " ").replace(/\s+/g, " ").indexOf(" " + cls + " ") !== -1;
}

// Every <name> element (optionally with a class), nesting-aware.
function elements(html, name, cls) {
    var re = new RegExp("<(/?)" + name + "(?=[\\s/>])[^>]*>", "gi");
    var stack = [], found = [], m;
    while ((m = re.exec(html)) !== null) {
        if (m[1]) {
            var open = stack.pop();
            if (open && open.match) {
                found.push({ at: open.at, tag: open.tag, inner: html.slice(open.end, m.index) });
            }
        } else if (!/\/>$/.test(m[0])) {
            stack.push({ at: m.index, end: re.lastIndex, tag: m[0], match: !cls || hasClass(m[0], cls) });
        }
    }
    return found.sort(function (a, b) { return a.at - b.at; });
}

function firstTag(html, name) {
    var m = String(html || "").match(new RegExp("<" + name + "(?=[\\s/>])[^>]*>", "i"));
    return m ? m[0] : "";
}

// First element of any tag carrying the class.
function byClass(html, cls) {
    var re = /<([a-z][a-z0-9]*)(?=[\s>])[^>]*>/gi, m;
    while ((m = re.exec(html)) !== null) {
        if (hasClass(m[0], cls)) {
            var el = elements(html.slice(m.index), m[1], null)[0];
            return el ? el.inner : "";
        }
    }
    return "";
}

function stretchedHref(html) {
    var found = (html.match(/<a\b[^>]*>/gi) || []).filter(function (tag) { return hasClass(tag, "stretched-link"); })[0];
    return found ? attr(found, "href") : "";
}

// The series page's full summary, falling back to its meta tags.
function summary(html) {
    var parts = [];
    elements(html, "section", "desc-box").forEach(function (box) {
        elements(box.inner, "p", "description").forEach(function (p) {
            var text = clean(p.inner);
            if (text) parts.push(text);
        });
    });
    if (parts.length) return parts.join("\n\n");
    var meta = "";
    (html.match(/<meta\b[^>]*>/gi) || []).some(function (tag) {
        var key = (attr(tag, "name") || attr(tag, "property")).toLowerCase();
        if (key !== "description" && key !== "og:description") return false;
        meta = attr(tag, "content");
        return true;
    });
    return meta;
}

function genres(html) {
    var names = [];
    function add(name) { if (name && names.indexOf(name) === -1) names.push(name); }
    elements(html, "nav", "tags-box").forEach(function (nav) {
        try {
            JSON.parse(attr(nav.tag, "data-tags")).forEach(function (t) { add(t.name); });
        } catch (e) {
            elements(nav.inner, "a", null).forEach(function (a) { add(clean(a.inner)); });
        }
    });
    if (!names.length) {
        elements(html, "a", null).forEach(function (a) {
            if (attr(a.tag, "href").indexOf("/genre/") === 0) add(clean(a.inner));
        });
    }
    return names;
}

// Volume list from the page's /book/ links, for when there is no volume grid.
function bookLinks(html) {
    var list = [], seen = {};
    elements(html, "a", null).forEach(function (a) {
        var href = attr(a.tag, "href");
        if (href.indexOf("/book/") !== 0) return;
        href = href.split("#")[0];
        var label = clean(a.inner).replace(/Start Reading/gi, "").trim();
        if (seen[href] === undefined) {
            seen[href] = list.length;
            list.push({ href: absolute(href), title: label });
        } else if (label.length > list[seen[href]].title.length) {
            list[seen[href]].title = label;
        }
    });
    return list.map(function (v, i) {
        return { href: v.href, number: i + 1, title: v.title || "Volume " + (i + 1) };
    });
}

// ---------- Module functions ----------

async function searchResults(keyword) {
    var html = await getHtml(BASE_URL + "/library");
    var q = String(keyword || "").toLowerCase().trim();
    var cards = elements(html, "article", "card");
    var results = [];
    cards.forEach(function (card) {
        if (/display\s*:\s*none/i.test(attr(card.tag, "style"))) return;
        var title = attr(card.tag, "data-t").trim();
        var author = attr(card.tag, "data-a").trim();
        var tagList = attr(card.tag, "data-tags").toLowerCase();
        var href = stretchedHref(card.inner) || attr(firstTag(card.inner, "a"), "href");
        if (!title || !href) return;
        if (title.toLowerCase().indexOf(q) === -1 && author.toLowerCase().indexOf(q) === -1 &&
            tagList.indexOf(q) === -1) return;
        results.push({
            title: title,
            image: absolute(attr(firstTag(card.inner, "img"), "src")),
            href: absolute(href)
        });
    });
    console.log("[lnori] search '" + q + "' cards=" + cards.length + " results=" + results.length);
    return JSON.stringify(results);
}

async function extractDetails(url) {
    var html = await getHtml(url);
    var description = summary(html);
    var tags = genres(html);
    var author = clean(byClass(html, "author"));
    console.log("[lnori] details desc=" + description.length + " tags=" + tags.length);
    return JSON.stringify([{
        description: description || "No description available",
        aliases: author ? "Author: " + author : "",
        airdate: "",
        tags: tags
    }]);
}

async function extractChapters(url) {
    var html = await getHtml(url);
    var chapters = [];
    var number = 0;
    elements(html, "section", "vol-grid").forEach(function (section) {
        elements(section.inner, "article", "card").forEach(function (card) {
            var figure = elements(card.inner, "figure", "card-cover")[0];
            var link = figure ? firstTag(figure.inner, "a") : "";
            var href = attr(link, "href");
            if (!href) return;
            var half = elements(card.inner, "p", "popup-author").some(function (p) {
                return clean(p.inner) === ".5";
            });
            if (half) number += 0.5;
            else number += (number % 1 === 0) ? 1 : 0.5;
            var heading = elements(card.inner, "h3", "card-title")[0];
            var title = heading ? clean(heading.inner) : "";
            chapters.push({
                href: absolute(href),
                number: number,
                title: title || attr(link, "aria-label") || "Volume " + number
            });
        });
    });
    var grid = chapters.length;
    if (!grid) chapters = bookLinks(html);
    console.log("[lnori] chapters=" + chapters.length + " fromGrid=" + grid);
    return JSON.stringify(chapters);
}

async function extractText(url) {
    var html = await getHtml(url);
    // A volume page is split into several section.chapter blocks, so join them all.
    var sections = elements(html, "section", "chapter");
    var body = sections.map(function (s) { return s.inner; }).join("\n");
    if (!body) body = byClass(html, "content-body");
    console.log("[lnori] text sections=" + sections.length + " len=" + body.length);
    return body;
}
