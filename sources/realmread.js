/** @type {import('./_venera_.js')} */

/*
 * RealmRead (https://www.realmread.com)  Venera 源
 *
 * 只做「漫画 / comics」分区，站点的小说（/novel/…）一律不碰：
 *   - 目录页      GET /comics/browse          → RSC 里带 initialComics（全站 550 本漫画，服务端渲染）
 *   - 排行榜      GET /comics/rankings        → RSC 里带 initialRankings（未做，排行榜内容与目录重复）
 *   - 详情        GET /comic/{slug}           → <script type="application/ld+json"> Book + RSC 里的 chapters[]
 *   - 阅读        GET /comic/{slug}/chapter/{chapterId}
 *                                            → RSC 里的 initialPanels.pageUrls[]（图片直链，图床 cdn.asurascans.com）
 *   - 搜索        GET /api/comics?query=…&limit=30 → {"comics":[…]}，经常被风控成 {"error":"Forbidden"}，
 *                                              故失败时退回本地目录过滤
 *
 * 站点是 Next.js App Router，页面数据不在 HTML 标签里，而是在 <script>self.__next_f.push([1,"…"])</script>
 * 的 RSC flight 流里，所以本源用 flight() 把每段 JSON 串拼回来，再用 sliceJson() 按括号配平取对象/数组。
 *
 * 注意（重要）：
 *   1. 站点有反爬「RealmRead-Reader-Shield」：详情/阅读页被判定为脚本访问时返回 403 纯文本 "Forbidden"
 *      （响应头 x-blocked-by: RealmRead-Reader-Shield，且会被 Cloudflare 边缘缓存）。
 *      表现是连续快速请求后一批 dynamic 页面开始 403，稍等或降低频率即可恢复。
 *   2. 图床对 Referer 极敏感：带 https://www.realmread.com/ 的 Referer 会返回 text/html（拦截），
 *      不带任何头则正常返回 image/webp。所以 onImageLoad 绝不加 Referer。
 *   3. 目录页是全站一次性 SSR 的（550 本），分类/筛选/排序都在本地做，所以 categoryComics 是内存分页。
 */

class RealmRead extends ComicSource {
    name = "RealmRead"

    key = "realmread"

    version = "1.0.0"

    minAppVersion = "1.4.0"

    url = "https://www.realmread.com"

    settings = {
        domains: {
            title: "站点域名（不要带 https://）",
            type: "input",
            validator: "^[\\w.-]+$",
            default: "www.realmread.com"
        }
    }

    get baseUrl() {
        return `https://${this.loadSetting('domains')}`
    }

    get defaultHeaders() {
        return {
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "accept-language": "en-US,en;q=0.9"
        }
    }

    async getHtml(url) {
        const res = await Network.get(url, this.defaultHeaders)
        if (res.status !== 200) {
            const body = String(res.body || "")
            if (res.status === 403 || body.indexOf("Forbidden") === 0) {
                throw "站点风控（RealmRead-Reader-Shield）暂时拦截了请求，请稍后重试"
            }
            throw `HTTP ${res.status}: ${url}`
        }
        return res.body
    }

    /// ---------- RSC flight 解析 ----------

    /** 把页面里所有 self.__next_f.push([1,"…"]) 的字符串拼成一份文本 */
    flight(html) {
        const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g
        let m = null
        let out = ""
        while ((m = re.exec(html))) {
            try {
                out += JSON.parse(m[1])
            } catch (e) {
                // 个别分片不是合法 JSON 串，跳过
            }
        }
        return out || html
    }

    /** 从 text 里找 marker 后的第一个 [ 或 {，按括号配平取出并 JSON.parse */
    sliceJson(text, marker, open) {
        const i = text.indexOf(marker)
        if (i < 0) return null
        const s = text.indexOf(open, i + marker.length - 1)
        if (s < 0) return null
        const close = open === "[" ? "]" : "}"
        let depth = 0
        let inStr = false
        let esc = false
        for (let k = s; k < text.length; k++) {
            const c = text[k]
            if (inStr) {
                if (esc) esc = false
                else if (c === "\\") esc = true
                else if (c === '"') inStr = false
                continue
            }
            if (c === '"') { inStr = true; continue }
            if (c === open) depth++
            else if (c === close) {
                depth--
                if (depth === 0) {
                    try {
                        return JSON.parse(text.slice(s, k + 1))
                    } catch (e) {
                        return null
                    }
                }
            }
        }
        return null
    }

    unesc(s) {
        return String(s || "")
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&nbsp;/g, " ")
    }

    /** 读 <meta name/property="key" content="…">，不依赖属性顺序 */
    meta(html, key) {
        const re = /<meta\b[^>]*>/gi
        let m = null
        while ((m = re.exec(html))) {
            const tag = m[0]
            if (tag.indexOf(`"${key}"`) >= 0 || tag.indexOf(`'${key}'`) >= 0) {
                const c = tag.match(/content=(?:"([^"]*)"|'([^']*)')/i)
                if (c) return this.unesc(c[1] !== undefined ? c[1] : c[2])
            }
        }
        return ""
    }

    /** 取 <script type="application/ld+json"> 里 @type 匹配的对象 */
    jsonld(html, type) {
        const re = /<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi
        let m = null
        while ((m = re.exec(html))) {
            try {
                const j = JSON.parse(m[1])
                const arr = Array.isArray(j) ? j : [j]
                for (const o of arr) {
                    if (o && o["@type"] === type) return o
                }
            } catch (e) {
                // 有的分片被 HTML 转义过，忽略
            }
        }
        return null
    }

    /// ---------- 漫画卡 ----------

    card(c) {
        const alt = c.altTitle && c.altTitle !== "$undefined" ? c.altTitle : ""
        const tags = Array.isArray(c.tags) ? c.tags.map(x => String(x)) : []
        return new Comic({
            id: c.id,
            title: c.title || c.id,
            subTitle: alt || tags.slice(0, 2).join(" · "),
            cover: c.coverUrl || "",
            description: c.description || "",
            tags: tags
        })
    }

    /// ---------- 目录（全站漫画清单，SSR 一次性返回，缓存 30 分钟）----------

    async catalog() {
        const C = this.constructor
        if (!C._catalog) C._catalog = { data: null, at: 0 }
        const cache = C._catalog
        if (cache.data && Date.now() - cache.at < 30 * 60 * 1000) return cache.data

        const html = await this.getHtml(`${this.baseUrl}/comics/browse`)
        const all = this.flight(html)
        let list = this.sliceJson(all, '"initialComics":', "[")
        if (!list) list = this.sliceJson(html.replace(/\\"/g, '"'), '"initialComics":', "[")
        if (!list || !list.length) throw "没解析到漫画目录，站点结构可能变了"

        const arr = list.filter(c => c && c.id)
        arr.sort((a, b) => (a.rank || 0) - (b.rank || 0))
        cache.data = arr
        cache.at = Date.now()
        return arr
    }

    /** 站点的主题匹配规则（照抄 /comics/browse 前端） */
    matchTheme(c, theme) {
        const t = String(theme || "").toLowerCase()
        const tags = (c.tags || []).map(x => String(x).toLowerCase())
        const inc = (...ks) => tags.some(x => ks.some(k => x.indexOf(k) >= 0))
        switch (t) {
            case "bl":
                return tags.some(x => x === "bl" || x === "danmei" || x.indexOf("boys") >= 0 ||
                    x.indexOf("yaoi") >= 0 || x.indexOf("shounen ai") >= 0)
            case "gl":
            case "girls-love":
            case "baihe":
            case "yuri":
                return tags.some(x => x === "gl" || x === "baihe" || x.indexOf("girls") >= 0 ||
                    x.indexOf("yuri") >= 0 || x.indexOf("shoujo ai") >= 0)
            case "martial-arts":
            case "murim":
                return inc("martial", "murim", "wuxia")
            case "cultivation":
                return inc("cultivat", "xianxia", "immortal")
            case "dungeon":
                return inc("dungeon", "hunter", "tower")
            case "villainess":
                return inc("villain", "otome", "royal")
            case "isekai":
            case "reincarnation":
                return inc("isekai", "reincarnat", "transmigrat", "regression")
            case "slice-of-life":
                return inc("slice", "daily")
            case "school-life":
                return inc("school", "academy")
            default:
                return inc(t)
        }
    }

    sortList(arr, sort) {
        const a = arr.slice()
        if (sort === "rating") a.sort((x, y) => (y.bayesianScore || 0) - (x.bayesianScore || 0))
        else if (sort === "title") a.sort((x, y) => String(x.title || "").localeCompare(String(y.title || "")))
        else if (sort === "newest") a.sort((x, y) => (x.rank || 0) - (y.rank || 0))
        else a.sort((x, y) => (y.followersCount || 0) - (x.followersCount || 0))
        return a
    }

    /// ---------- 发现页 ----------

    async exploreSection(title, loader, viewMore) {
        try {
            const comics = await loader()
            if (!comics || !comics.length) return null
            return { title: title, comics: comics, viewMore: viewMore }
        } catch (e) {
            return null
        }
    }

    explore = [
        {
            title: "RealmRead",
            type: "multiPartPage",
            load: async () => {
                const all = await this.catalog()
                const pick = (arr, n) => this.sortList(arr, "popular").slice(0, n).map(c => this.card(c))
                const jump = (param, name) => ({ page: "category", attributes: { category: name, param: param } })
                const lang = (l) => all.filter(c => (c.originalLanguage || "") === l)
                const themed = (t) => all.filter(c => this.matchTheme(c, t))

                const sections = await Promise.all([
                    this.exploreSection("热门漫画", async () => pick(all, 20), jump("all", "全部")),
                    this.exploreSection("高分佳作", async () => this.sortList(all, "rating").slice(0, 20).map(c => this.card(c)), jump("all", "全部")),
                    this.exploreSection("韩漫 Manhwa", async () => pick(lang("ko"), 20), jump("ko", "韩漫 Manhwa")),
                    this.exploreSection("日漫 Manga", async () => pick(lang("ja"), 20), jump("ja", "日漫 Manga")),
                    this.exploreSection("国漫 Manhua", async () => pick(lang("zh"), 20), jump("zh", "国漫 Manhua")),
                    this.exploreSection("BL 精选", async () => pick(themed("bl"), 20), jump("bl", "BL")),
                    this.exploreSection("GL 精选", async () => pick(themed("gl"), 20), jump("gl", "GL")),
                ])
                return sections.filter(s => s !== null)
            }
        }
    ]

    /// ---------- 分类 ----------

    category = {
        title: "RealmRead",
        enableRankingPage: false,
        parts: [
            {
                name: "分类",
                type: "fixed",
                categories: [
                    "全部", "韩漫 Manhwa", "日漫 Manga", "国漫 Manhua",
                    "BL", "GL",
                    "Action", "Fantasy", "Murim", "Cultivation", "Reincarnation", "Dungeon",
                    "System", "Villainess", "Comedy", "Romance", "Isekai", "Adventure",
                    "Supernatural", "Sci-Fi", "Historical", "Drama", "Psychological",
                    "Slice of Life", "School Life", "Horror", "Mystery", "Sports", "Martial Arts"
                ],
                categoryParams: [
                    "all", "ko", "ja", "zh",
                    "bl", "gl",
                    "action", "fantasy", "martial-arts", "cultivation", "reincarnation", "dungeon",
                    "system", "villainess", "comedy", "romance", "isekai", "adventure",
                    "supernatural", "sci-fi", "historical", "drama", "psychological",
                    "slice-of-life", "school-life", "horror", "mystery", "sports", "martial-arts"
                ],
                itemType: "category"
            }
        ]
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const all = await this.catalog()
            const opt = options || []
            const sort = opt[0] || "popular"
            const status = opt[1] || ""
            const p = String(param || "all")

            let arr = all.filter(c => {
                if (status && String(c.status || "") !== status) return false
                if (p === "all") return true
                if (p === "ko" || p === "ja" || p === "zh" || p === "en" || p === "vi" || p === "th") {
                    return String(c.originalLanguage || "") === p
                }
                return this.matchTheme(c, p)
            })
            arr = this.sortList(arr, sort)

            const pageSize = 24
            const maxPage = Math.max(1, Math.ceil(arr.length / pageSize))
            if (page > maxPage) return { comics: [], maxPage: maxPage }
            const from = (page - 1) * pageSize
            return {
                comics: arr.slice(from, from + pageSize).map(c => this.card(c)),
                maxPage: maxPage
            }
        },
        optionList: [
            {
                options: ["popular-人气", "rating-评分", "title-标题", "newest-收录顺序"],
                notShowWhen: null,
                showWhen: null
            },
            {
                options: ["-全部", "ongoing-连载中", "completed-已完结"],
                notShowWhen: null,
                showWhen: null
            }
        ]
    }

    /// ---------- 搜索 ----------

    search = {
        load: async (keyword, options, page) => {
            const kw = String(keyword || "").trim()
            if (!kw) return { comics: [], maxPage: 1 }

            let list = null
            // 站点自带的 JSON 搜索；被风控时安静退回本地目录过滤
            try {
                const url = `${this.baseUrl}/api/comics?query=${encodeURIComponent(kw)}&limit=50`
                const res = await Network.get(url, { ...this.defaultHeaders, "accept": "application/json" })
                if (res.status === 200) {
                    const j = JSON.parse(res.body)
                    if (j && Array.isArray(j.comics) && j.comics.length) list = j.comics
                }
            } catch (e) {
                list = null
            }
            if (!list) {
                const all = await this.catalog()
                const k = kw.toLowerCase()
                list = all.filter(c =>
                    String(c.title || "").toLowerCase().indexOf(k) >= 0 ||
                    String(c.altTitle || "").toLowerCase().indexOf(k) >= 0 ||
                    String(c.id || "").toLowerCase().indexOf(k) >= 0 ||
                    (c.tags || []).some(t => String(t).toLowerCase().indexOf(k) >= 0)
                )
            }

            const pageSize = 30
            const maxPage = Math.max(1, Math.ceil(list.length / pageSize))
            if (page > maxPage) return { comics: [], maxPage: maxPage }
            const from = (page - 1) * pageSize
            return {
                comics: list.slice(from, from + pageSize).map(c => this.card(c)),
                maxPage: maxPage
            }
        }
    }

    /// ---------- 详情 ----------

    comic = {
        loadInfo: async (id) => {
            const url = `${this.baseUrl}/comic/${id}`
            const html = await this.getHtml(url)
            const all = this.flight(html)

            const book = this.jsonld(html, "Book") || {}
            const chapters = this.sliceJson(all, `"comicId":"${id}","chapters":`, "[") ||
                this.sliceJson(all, '"chapters":', "[")

            const map = new Map()
            let latest = ""
            for (const ch of chapters || []) {
                const cid = ch && (ch.id || ch.chapterId)
                if (!cid) continue
                const name = ch.title || (ch.chapter ? `Chapter ${ch.chapter}` : String(cid))
                map.set(String(cid), String(name))
                if (ch.publishAt && ch.publishAt > latest) latest = ch.publishAt
            }
            if (map.size === 0) throw "没有拿到章节列表（站点风控或该漫画未上架）"

            const genres = Array.isArray(book.genre) ? book.genre : (book.genre ? [book.genre] : [])
            const tags = new Map()
            if (genres.length) tags.set("标签", genres.map(x => String(x)))

            let title = book.name || ""
            if (!title) {
                const og = this.meta(html, "og:title")
                title = og ? og.split("—")[0].split("|")[0].trim() : id
            }

            let cover = book.image || this.meta(html, "og:image")
            if (!cover) {
                const m = html.match(/<img[^>]+src="(https:\/\/[^"]*\/covers\/[^"]+)"/i)
                if (m) cover = this.unesc(m[1])
            }

            const desc = book.description || this.meta(html, "og:description")

            return new ComicDetails({
                id: id,
                title: title,
                subTitle: book.alternateName && book.alternateName !== "$undefined" ? book.alternateName : "",
                cover: cover || "",
                description: desc || "",
                tags: tags,
                chapters: map,
                updateTime: latest ? String(latest).slice(0, 10) : ""
            })
        },

        loadEp: async (comicId, epId) => {
            const url = `${this.baseUrl}/comic/${comicId}/chapter/${epId}`
            const html = await this.getHtml(url)
            const all = this.flight(html)

            const panels = this.sliceJson(all, '"initialPanels":', "{")
            let images = []
            if (panels) {
                if (Array.isArray(panels.pageUrls) && panels.pageUrls.length) {
                    images = panels.pageUrls.filter(x => typeof x === "string" && x)
                } else if (Array.isArray(panels.pages) && panels.pages.length && panels.baseUrl) {
                    const base = String(panels.baseUrl).replace(/\/+$/, "")
                    images = panels.pages.map(p => `${base}/${p}`)
                }
            }
            if (!images.length) {
                const m = all.match(/"pageUrls":\[([\s\S]*?)\]/)
                if (m) {
                    try {
                        const arr = JSON.parse("[" + m[1] + "]")
                        images = arr.filter(x => typeof x === "string" && x)
                    } catch (e) {
                        // ignore
                    }
                }
            }
            if (!images.length) throw "本章没有取到图片，可能站点风控或章节下架了"

            return { images: images }
        },

        // 图床对 Referer 极敏感：带站点 Referer 会返回 text/html，所以这里只吐地址、不加头
        onImageLoad: (url, comicId, epId) => {
            const u = typeof url === "string" ? url : ((url && (url.url || url.image)) || "")
            return { url: u }
        },

        enableTagsTranslate: false,

        onClickTag: (namespace, tag) => {
            return { action: "search", keyword: tag }
        },

        idMatch: "^(?:https?://(?:www\\.)?realmread\\.com)?(?:/(?:comic|comics)/)?(?!browse|rankings|genre|novel)([A-Za-z0-9][A-Za-z0-9_-]*)/?$",

        link: {
            domains: ["www.realmread.com"],
            linkToId: (url) => {
                const m = String(url || "").match(/realmread\.com\/comic\/([A-Za-z0-9_-]+)/)
                return m ? m[1] : ""
            }
        }
    }
}