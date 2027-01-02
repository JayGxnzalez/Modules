/* NovelArchive — Shirox novel source module
 * Author: Jay
 * Site: https://novelarchive.st   API: /api/novels
 * Ported from the NovelArchive Paperback extension (PoppingMangoSources,
 * AGPL-3.0-or-later).
 */

const SITE = "https://novelarchive.st";
const API = SITE + "/api/novels";

/* Leave adult novels out of search results. */
const HIDE_ADULT = true;

const ADULT_GENRES = [
    "adult", "smut", "mature", "erotica", "ecchi", "hentai", "explicit",
    "sexual content", "nsfw", "r-18", "lewd", "pornographic"
];

const NON_GENRES = [
    "browse", "completed novel", "completed novels", "latest novel",
    "latest novels", "anime & comics", "anime and comics"
];

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

async function getJSON(url) {
    const response = await fetchv2(url, {
        "Accept": "application/json, */*;q=0.8",
        "Referer": SITE + "/"
    });
    const body = await response.text();
    try {
        return JSON.parse(body);
    } catch (e) {
        throw new Error("Not JSON from " + url + ": " + String(body).slice(0, 120));
    }
}

function param(url, name) {
    const match = new RegExp("[?&]" + name + "=([^&#]+)").exec(url);
    return match ? match[1] : "";
}

function absolute(url) {
    if (/^[a-z]+:/i.test(url)) return url;
    if (url.indexOf("//") === 0) return "https:" + url;
    return SITE + (url.charAt(0) === "/" ? "" : "/") + url;
}

function coverOf(novel) {
    return absolute(novel.cover_url || "/api/novels/" + novel.id + "/cover");
}

function genresOf(novel) {
    const seen = {};
    return String(novel.genres || "").split(",")
        .map(function (g) { return g.trim(); })
        .filter(function (g) {
            const key = g.toLowerCase();
            if (!g || NON_GENRES.indexOf(key) !== -1 || seen[key]) return false;
            seen[key] = true;
            return true;
        });
}

/* "Chapter 2 - The Joy", "chapter 2/The Joy", "Chapter 3077 History" */
function parseChapterName(name, position) {
    const text = String(name || "").trim();
    const match =
        /^(?:chapter|chap|ch|episode|ep)\.?\s*(\d+(?:\.\d+)?)\s*[-:–.\/|]?\s*/i.exec(text) ||
        /^(\d+(?:\.\d+)?)\s*[-:–.]\s+/.exec(text) ||
        /^[-:–.\s]+/.exec(text);
    const number = match && match[1] ? Number(match[1]) : position;
    let title = text.slice(match ? match[0].length : 0);
    const repeated = /^(\d+(?:\.\d+)?)\s*[-:–.]\s*/.exec(title);
    if (repeated && Number(repeated[1]) === number) title = title.slice(repeated[0].length);
    if (/^[\d.]*$/.test(title)) title = "";
    return {
        number: number,
        title: "Chapter " + number + (title ? ": " + title : "")
    };
}

function escapeHtml(text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/* Some sources hold UTF-8 text that was read as Latin-1. Runs that are not
 * valid UTF-8 are real accented letters and are kept as they are. */
function repairEncoding(text) {
    return String(text).replace(/[\u0080-\u00ff]+/g, function (run) {
        let encoded = "";
        for (let i = 0; i < run.length; i++) {
            encoded += "%" + run.charCodeAt(i).toString(16);
        }
        try {
            return decodeURIComponent(encoded);
        } catch (e) {
            return run;
        }
    });
}

function textToHtml(content) {
    const lines = String(content || "").split(/\n+/)
        .map(function (l) { return l.trim(); })
        .filter(Boolean);
    /* The reader already shows the chapter title above the text. */
    if (lines.length > 1 && lines[0].length < 150 && /^(chapter|ch\.?)\s*\d+/i.test(lines[0])) {
        lines.shift();
    }
    return lines.map(function (l) { return "<p>" + escapeHtml(l) + "</p>"; }).join("");
}

/* ------------------------------------------------------------------ */
/* module                                                              */
/* ------------------------------------------------------------------ */

async function searchResults(keyword) {
    try {
        const query = String(keyword || "").trim();

        /* A pasted link to a novel or its reader opens that novel. */
        const linked = /novelarchive\.(?:cc|st)\/(?:novel|reader)\?(?:.*&)?(?:id|novel)=([^&#]+)/.exec(query);
        if (linked) {
            const novel = (await getJSON(API + "/" + linked[1])).novel;
            return JSON.stringify([{
                title: novel.title,
                image: coverOf(novel),
                href: SITE + "/novel?id=" + linked[1]
            }]);
        }

        let url = API + "?page=1&per_page=30";
        if (query) url += "&search=" + encodeURIComponent(query) + "&fuzzy=1";
        if (HIDE_ADULT) url += "&genres_exclude=" + encodeURIComponent(ADULT_GENRES.join(","));

        const data = await getJSON(url);
        const results = (data.novels || [])
            .filter(function (n) { return n.id && n.title; })
            .map(function (n) {
                return {
                    title: n.title,
                    image: coverOf(n),
                    href: SITE + "/novel?id=" + n.id
                };
            });
        console.log("NovelArchive search: results=" + results.length);
        return JSON.stringify(results);
    } catch (e) {
        console.log("NovelArchive search failed: " + e.message);
        return JSON.stringify([]);
    }
}

async function extractDetails(url) {
    try {
        const novel = (await getJSON(API + "/" + param(url, "id"))).novel;
        const facts = [];
        if (novel.author && novel.author !== "Unknown") facts.push("Author: " + novel.author);
        const status = novel.release_status || novel.ongoing;
        if (status) facts.push("Status: " + String(status).replace(/_/g, " "));
        if (novel.rating) facts.push("Rating: " + Number(novel.rating).toFixed(1) + "/5");

        let description = novel.description || "";
        if (facts.length) description = (description + "\n\n" + facts.join("\n")).trim();

        return JSON.stringify([{
            description: description,
            aliases: (novel.associated_names || []).join(", "),
            airdate: status || "",
            tags: genresOf(novel)
        }]);
    } catch (e) {
        console.log("NovelArchive details failed: " + e.message);
        return JSON.stringify([{ description: "Could not load details", aliases: "", airdate: "", tags: [] }]);
    }
}

/* The site's own copy of the chapters. */
function ownChapters(id, novel) {
    const names = novel.chapter_names || [];
    const length = Math.max(names.length, Number(novel.total_chapters) || 0);
    const chapters = [];
    for (let i = 0; i < length; i++) {
        const parsed = parseChapterName(names[i], i + 1);
        chapters.push({
            href: SITE + "/reader?id=" + id + "&chapter=" + (i + 1),
            title: parsed.title,
            number: parsed.number
        });
    }
    return chapters;
}

/* Some novels also carry copies from other sources. Returns the longest one. */
async function longestSource(id) {
    const base = API + "/" + id + "/sources";
    const sources = (await getJSON(base)).sources || [];
    const lists = await Promise.all(sources.map(async function (source) {
        try {
            const data = await getJSON(base + "/" + encodeURIComponent(source.id) + "/chapters");
            return (data.chapters || []).map(function (c) {
                const parsed = parseChapterName(c.title, Number(c.number));
                return {
                    href: SITE + "/reader?id=" + id + "&chapter=" + c.number +
                        "&source=" + encodeURIComponent(source.id),
                    title: parsed.title,
                    number: parsed.number
                };
            });
        } catch (e) {
            console.log("NovelArchive source " + source.id + " failed: " + e.message);
            return [];
        }
    }));
    return lists.reduce(function (best, list) {
        return list.length > best.length ? list : best;
    }, []);
}

async function extractChapters(url) {
    try {
        const id = param(url, "id");
        const own = ownChapters(id, (await getJSON(API + "/" + id)).novel);
        let other = [];
        try {
            other = await longestSource(id);
        } catch (e) {
            console.log("NovelArchive sources failed: " + e.message);
        }
        const chapters = other.length > own.length ? other : own;
        console.log("NovelArchive chapters: own=" + own.length + " source=" + other.length);
        return JSON.stringify(chapters);
    } catch (e) {
        console.log("NovelArchive chapters failed: " + e.message);
        return JSON.stringify([]);
    }
}

async function extractText(url) {
    try {
        const id = param(url, "id");
        const number = param(url, "chapter");
        const source = param(url, "source");
        let html;

        if (source) {
            const data = await getJSON(API + "/" + id + "/sources/" + source + "/chapters/" + number);
            html = repairEncoding(data.content_html || "")
                .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
        } else {
            const data = await getJSON(API + "/" + id + "/chapters/" + number + "?prefetch=1");
            html = textToHtml(data.chapter && data.chapter.content);
        }

        const plain = html.replace(/<[^>]+>/g, "").trim();
        const missing = !plain || (plain.length < 60 && /not\s+found|does\s+not\s+exist/i.test(plain));
        const blocked = /Security Check Required\s*Please complete the security check/i.test(plain);
        if (missing || blocked) {
            console.log("NovelArchive text: " + (blocked ? "saved security check page" : "empty chapter") + " " + url);
            return "Error extracting text";
        }
        console.log("NovelArchive text: chars=" + plain.length);
        return html;
    } catch (e) {
        console.log("NovelArchive text failed: " + e.message);
        return "Error extracting text";
    }
}
