async function soraFetch(url, options = {}) {
    const opts = options || {};
    const headers = opts.headers || {};
    const imp = opts.impersonate;
    try {
        return await fetchv2(url, headers, opts.method || 'GET', opts.body || null, imp ? { impersonate: imp } : {});
    } catch (e) {
        try {
            return await fetchv2(url, { method: opts.method || 'GET', headers: headers, body: opts.body || null, impersonate: imp });
        } catch (e2) {
            try {
                return await fetch(url, { method: opts.method || 'GET', headers: headers, body: opts.body || null });
            } catch (error) {
                return null;
            }
        }
    }
}

const BASE = "https://toonkotsu.com";
const IMG_BASE = "https://img.toonkotsu.com";

// The extension sends a same-origin Referer on every request; the app's default
// User-Agent rides along (don't override it).
const REF_HEADERS = { "Referer": BASE + "/" };

/* The base page URL can 302 to a CDN host some networks can't resolve; the site
 * retries with ?r=1 to force a direct response. Flip to true if pages fail to
 * load on-device with a redirect/host error. */
const DIRECT_PAGES = false;

/* Which content ratings search returns. "safe,suggestive" keeps it SFW (matches
 * the old module's default); add ",erotica,pornographic" to include adult. */
const SEARCH_RATINGS = "safe,suggestive";

/* Colored-first, then official/non-alt uploads. No resolution data exists in the
 * new /api/chapters (the old site's per-upload width/bpp/filesize is gone), so
 * "highest scans" can't be ranked anymore — colored detection is by group name. */
const PREFER_COLORED = true;

function extractMangaId(url) {
    const m = /\/manga\/([^\/?#]+)/.exec(String(url));
    return m ? m[1] : null;
}

/* Build a chapter id Shirox can carry: the API's chapter id is a "~"-joined
 * composite (e.g. wd84ze5xk~x~c1) used verbatim by the image host, so it is
 * percent-encoded into one path segment, with the page count after it. */
function makeChapterRef(chapterId, pages) {
    return BASE + "/read/" + encodeURIComponent(chapterId) + "/" + (pages || 0);
}
function parseChapterRef(url) {
    const m = /\/read\/([^\/?#]+)\/(\d+)/.exec(String(url));
    if (!m) return null;
    return { id: decodeURIComponent(m[1]), pages: parseInt(m[2], 10) || 0 };
}

function coverUrl(mangaId, file) {
    return file ? (IMG_BASE + "/api/cover/" + mangaId + "/" + file + "?s=512") : "";
}

function groupsText(groups) {
    return Array.isArray(groups) ? groups.join(" ") : String(groups || "");
}
function isColored(groups) {
    return /colou?r/i.test(groupsText(groups));
}

/* Next.js RSC "flight" payload -> array of JSON rows (pure JS, JSC-safe).
 * Ported from the extension so extractDetails can read the synopsis/tags. */
function parseFlight(payload) {
    const rows = [];
    let at = 0;
    const s = String(payload || "");
    while (at < s.length) {
        const colon = s.indexOf(":", at);
        if (colon < 0) break;
        if (s.charAt(colon + 1) === "T") {                 // a text blob: skip N bytes
            const comma = s.indexOf(",", colon);
            let left = parseInt(s.slice(colon + 2, comma), 16);
            at = comma + 1;
            while (left > 0 && at < s.length) {
                const code = s.codePointAt(at) || 0;
                left -= code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
                at += code < 0x10000 ? 1 : 2;
            }
            continue;
        }
        const nl = s.indexOf("\n", colon);
        const end = nl < 0 ? s.length : nl;
        try {
            rows.push(JSON.parse(s.slice(colon + 1, end)));
        } catch (e) { /* hint row like :HL[…] */ }
        at = end + 1;
    }
    return rows;
}

async function searchResults(keyword, page = 1) {
    const results = [];
    try {
        let url = BASE + "/api/browse?q=" + encodeURIComponent(keyword) + "&rating=" + SEARCH_RATINGS;
        if (page > 1) url += "&page=" + (page - 1);   // /api/browse pages are 0-indexed
        const response = await soraFetch(url, { headers: REF_HEADERS });
        if (!response) return results;

        const json = JSON.parse(await response.text());
        const list = json && Array.isArray(json.items) ? json.items : [];
        for (let i = 0; i < list.length; i++) {
            const m = list[i];
            if (!m || m.id == null) continue;
            results.push({
                id: BASE + "/manga/" + m.id,
                imageURL: coverUrl(m.id, m.cover),
                title: String(m.title || "Untitled").trim()
            });
        }
        return results;
    } catch (err) {
        return results;
    }
}

async function extractDetails(url) {
    try {
        const id = extractMangaId(url);
        if (!id) return { description: "Error", tags: [] };

        // Title details live in the Next.js RSC payload, not a JSON API. The tkv=1
        // cookie skips the site's "set cookie and reload" interstitial.
        const response = await soraFetch(BASE + "/manga/" + id + "?_rsc=1", {
            headers: { "Referer": BASE + "/", "rsc": "1", "accept": "text/html", "Cookie": "tkv=1" }
        });
        if (!response) return { description: "", tags: [] };

        const rows = parseFlight(await response.text());

        // Synopsis: the row that is exactly { text: "…" }.
        let description = "";
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (r && typeof r === "object" && !Array.isArray(r)) {
                const keys = Object.keys(r);
                if (keys.length === 1 && keys[0] === "text" && typeof r.text === "string") {
                    description = r.text.trim();
                    break;
                }
            }
        }

        // Tags: the title's own card (id matches, has authors[] + title).
        let tags = [];
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (r && r.id === id && Array.isArray(r.authors) && typeof r.title === "string") {
                const t = r.genres || r.tagNames;
                if (Array.isArray(t)) tags = t.map(function (x) { return String(x).trim(); });
                break;
            }
        }

        return { description: description, tags: tags };
    } catch (err) {
        return { description: "", tags: [] };
    }
}

function uploadRank(a, b) {
    if (PREFER_COLORED) {
        const ca = isColored(a.groups) ? 1 : 0, cb = isColored(b.groups) ? 1 : 0;
        if (ca !== cb) return cb - ca;
    }
    const aa = a.alt ? 1 : 0, ab = b.alt ? 1 : 0;   // official / non-alt first
    return aa - ab;
}

async function extractChapters(url) {
    try {
        const id = extractMangaId(url);
        if (!id) return { en: [] };

        const response = await soraFetch(BASE + "/api/chapters/" + id, { headers: REF_HEADERS });
        if (!response) return { en: [] };

        const json = JSON.parse(await response.text());
        const list = (json && Array.isArray(json.chapters)) ? json.chapters : [];

        // Group every upload by chapter number (the list can hold several uploads
        // of one number — one per scanlation group).
        const byNum = {};   // key -> { num, label, uploads: [] }
        const order = [];
        for (let i = 0; i < list.length; i++) {
            const c = list[i];
            if (!c || c.id == null) continue;
            const hasNum = c.number != null && c.number !== "";
            const num = hasNum ? parseFloat(c.number) : NaN;
            const key = hasNum ? String(num) : ("_" + c.id);   // oneshots keyed on their own id
            if (!byNum[key]) { byNum[key] = { num: isNaN(num) ? 0 : num, label: hasNum ? String(c.number) : "", uploads: [] }; byNum[key]._order = order.length; order.push(key); }
            byNum[key].uploads.push({
                id: c.id,
                pages: Number(c.pages) || 0,
                groups: c.groups,
                alt: !!c.alt,
                title: (c.title && String(c.title).trim()) || (hasNum ? "" : "Oneshot")
            });
        }

        // Newest first.
        order.sort(function (a, b) { return byNum[b].num - byNum[a].num; });

        const out = [];
        for (let i = 0; i < order.length; i++) {
            const g = byNum[order[i]];
            g.uploads.sort(uploadRank);
            // One title for the chapter: first upload that carries a real one.
            let title = "";
            for (let u = 0; u < g.uploads.length; u++) { if (g.uploads[u].title) { title = g.uploads[u].title; break; } }
            if (!title) title = g.label ? ("Chapter " + g.label) : "Oneshot";

            const entries = [];
            for (let u = 0; u < g.uploads.length; u++) {
                entries.push({
                    id: makeChapterRef(g.uploads[u].id, g.uploads[u].pages),
                    chapter: g.num,
                    title: title,
                    scanlation_group: groupsText(g.uploads[u].groups).trim()
                });
            }
            out.push([g.label || String(g.num), entries]);
        }

        return { en: out };
    } catch (err) {
        return { en: [] };
    }
}

function pageUrl(chId, index) {
    return IMG_BASE + "/api/page/" + chId + "/data/" + index + (DIRECT_PAGES ? "?r=1" : "");
}

/* Fallback when a chapter carried no page count (e.g. a hidden upload): the image
 * host answers 404 past the last page, so find the count by probing (HEAD). */
async function pageExists(chId, index) {
    const r = await soraFetch(pageUrl(chId, index), { method: "HEAD", headers: REF_HEADERS });
    return !!r && r.status !== 404;
}
async function countPages(chId) {
    if (!(await pageExists(chId, 0))) return 0;
    let hi = 1;
    while (hi < 4096 && (await pageExists(chId, hi))) hi *= 2;
    let low = hi > 1 ? (hi >> 1) : 0, high = hi;
    while (high - low > 1) {
        const mid = (low + high) >> 1;
        if (await pageExists(chId, mid)) low = mid; else high = mid;
    }
    return low + 1;
}

async function extractImages(url) {
    const results = [];
    try {
        const ref = parseChapterRef(url);
        if (!ref || !ref.id) return results;

        let count = ref.pages;
        if (!count) count = await countPages(ref.id);   // fallback: probe the image host

        for (let i = 0; i < count; i++) results.push(pageUrl(ref.id, i));
        return results;
    } catch (err) {
        return results;
    }
}
