/** @type {import('./_venera_.js')} */

/*
 * Asura Scans (https://asurascans.com)  Venera 源
 *
 * 只做漫画（/comics），站点的小说分区（/novels，API 为 /api/novels）完全不做——
 * 本站的漫画接口 /api/series 与小说接口 /api/novels 是两套独立端点，
 * 且 series 的 type 只可能是 manhwa / manga / manhua，不会混入小说。
 *
 * 站点是 Astro SSR 页面 + 独立 API 主机，网页本身对非浏览器客户端有 Cloudflare 挑战，
 * 所以本源全程只走 JSON API，不解析任何 HTML：
 *
 *   - 列表/搜索  GET https://api.asurascans.com/api/series
 *                ?limit=50&offset=N&sort=popular|latest|rating|title
 *                &genre=<slug>&type=manhwa|manga|manhua&status=ongoing|completed|…
 *                &search=<关键词>
 *                返回 {data:[…], meta:{total, per_page, has_more}}
 *                ⚠ 分页参数是 offset/limit，page=N 会被静默忽略；limit 上限 50（超了回落 20）
 *   - 详情      GET /api/series/{slug}            → {series, recommended_series, linked_novel}
 *   - 章节      GET /api/series/{slug}/chapters   → {data:[…]}，顺序为「最新 → 最旧」，阅读要反转
 *   - 图片      GET /api/series/{slug}/chapters/{章节slug或number}
 *                → {data:{chapter:{pages:[{url,width,height}]}, is_locked, unlock_time, access_gate}}
 *   章节既能用 number 查也能用 slug 查；slug 才是唯一键（有的站是 UUID，`number` 可能重复），所以本源用 slug。
 *
 * 几点实测结论：
 *   1. 图床 cdn.asurascans.com 不校验 Referer，带不带都能拿到 image/webp，所以 onImageLoad 不加多余请求头。
 *   2. 抢先看章节返回 is_locked=true、pages=[]、unlock_time=<ISO>，本源会把解锁时间翻译成人话错误。
 *   3. 站点链接形如 /comics/{slug}-{8位构建哈希}，该哈希全站固定；API 两种写法都认，
 *      本源在 linkToId 里统一剥掉哈希，保证 id 与 API 的 slug 一致。
 *   4. 全站 369 部漫画（manhwa 339 / manhua 24 / manga 6），状态含 ongoing/completed/hiatus/axed/dropped。
 */

class AsuraScans extends ComicSource {
    name = "Asura Scans"

    key = "asurascans"

    version = "1.0.0"

    minAppVersion = "1.4.0"

    url = "https://asurascans.com"

    settings = {
        site: {
            title: "站点域名（用来生成漫画链接）",
            type: "input",
            validator: "^[\\w.-]+$",
            default: "asurascans.com"
        },
        api: {
            title: "API 域名（数据都从这里取）",
            type: "input",
            validator: "^[\\w.-]+$",
            default: "api.asurascans.com"
        }
    }

    get siteBase() {
        return `https://${this.loadSetting('site')}`
    }

    get apiBase() {
        return `https://${this.loadSetting('api')}/api`
    }

    get defaultHeaders() {
        return {
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "accept": "application/json, text/plain, */*",
            "accept-language": "en-US,en;q=0.9"
        }
    }

    /// 拼 query 时跳过空值
    qs(params) {
        const parts = []
        for (const k of Object.keys(params || {})) {
            const v = params[k]
            if (v === undefined || v === null || v === "") continue
            parts.push(`${k}=${encodeURIComponent(String(v))}`)
        }
        return parts.length ? `?${parts.join("&")}` : ""
    }

    async getJson(path, params) {
        const url = `${this.apiBase}${path}${this.qs(params)}`
        const res = await Network.get(url, this.defaultHeaders)
        if (res.status !== 200) {
            if (res.status === 404) throw "没有找到这个漫画或章节（可能已下架）"
            throw `接口失败 (${res.status}): ${path}`
        }
        let json = null
        try {
            json = JSON.parse(res.body)
        } catch (e) {
            throw "接口返回的不是 JSON，可能被网关拦截了"
        }
        if (json && json.error) throw `接口报错：${json.error}`
        return json
    }

    /// 接口里的 HTML 简介 → 纯文本
    plain(html) {
        return String(html || "")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/(p|div)>/gi, "\n")
            .replace(/<[^>]+>/g, "")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&amp;/g, "&")
            .replace(/&nbsp;/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
    }

    /// 列表项 → Comic
    card(it) {
        const tags = Array.isArray(it.genres) ? it.genres.map(g => String(g.name || g.slug)) : []
        const bits = []
        if (it.type) bits.push(it.type)
        if (it.status) bits.push(it.status)
        return new Comic({
            id: it.slug,
            title: it.title || it.slug,
            cover: it.cover || it.cover_url || "",
            subTitle: bits.join(" · "),
            description: this.plain(it.description),
            tags: tags
        })
    }

    /// recommended_series 的字段名与列表不同（cover_url）
    recCard(it) {
        return new Comic({
            id: it.slug,
            title: it.title || it.slug,
            cover: it.cover_url || it.cover || "",
            subTitle: [it.type, it.status].filter(Boolean).join(" · "),
            tags: []
        })
    }

    /// 统一取一页，返回 {comics, maxPage}
    async fetchPage(params, page, pageSize) {
        const size = pageSize || 50
        const offset = (page - 1) * size
        const json = await this.getJson("/series", Object.assign({ limit: size, offset: offset }, params || {}))
        const data = Array.isArray(json.data) ? json.data : []
        const total = (json.meta && json.meta.total) || 0
        const maxPage = total > 0 ? Math.max(1, Math.ceil(total / size)) : (data.length >= size ? page + 1 : page)
        return { comics: data.map(it => this.card(it)), maxPage: maxPage }
    }

    async exploreSection(title, loader, viewMore) {
        try {
            const comics = await loader()
            if (!comics || !comics.length) return null
            return { title: title, comics: comics, viewMore: viewMore }
        } catch (e) {
            console.log(`Asura Scans 分区「${title}」加载失败: ${e}`)
            return null
        }
    }

    /// 发现页：一个页面多个分区，每区独立 try/catch
    explore = [
        {
            title: "Asura Scans",
            type: "multiPartPage",
            load: async () => {
                const jump = (param, name) => ({ page: "category", attributes: { category: name, param: param } })
                const top = async (params, n) => {
                    const r = await this.fetchPage(Object.assign({ sort: "popular" }, params), 1, n || 24)
                    return r.comics
                }

                const sections = await Promise.all([
                    this.exploreSection("热门漫画", async () => top({ sort: "popular" }), jump("all", "全部")),
                    this.exploreSection("最新更新", async () => top({ sort: "latest" }), jump("all", "全部")),
                    this.exploreSection("高分佳作", async () => top({ sort: "rating" }), jump("all", "全部")),
                    this.exploreSection("动作 Action", async () => top({ genre: "action" }), jump("genre:action", "Action")),
                    this.exploreSection("玄幻 Fantasy", async () => top({ genre: "fantasy" }), jump("genre:fantasy", "Fantasy")),
                    this.exploreSection("恋爱 Romance", async () => top({ genre: "romance" }), jump("genre:romance", "Romance")),
                    this.exploreSection("韩漫 Manhwa", async () => top({ type: "manhwa" }), jump("type:manhwa", "韩漫 Manhwa")),
                ])
                const ok = sections.filter(s => s !== null)
                if (!ok.length) throw "发现页所有分区都失败了"
                return ok
            }
        }
    ]

    /// 分类：类型 / 题材 / 状态 三段，题材即站点 /api/genres 全表
    category = {
        title: "Asura Scans",
        enableRankingPage: false,
        parts: [
            {
                name: "类型",
                type: "fixed",
                categories: ["全部", "韩漫 Manhwa", "国漫 Manhua", "日漫 Manga"],
                categoryParams: ["all", "type:manhwa", "type:manhua", "type:manga"],
                itemType: "category"
            },
            {
                name: "题材",
                type: "fixed",
                categories: [
                    "Action", "Adventure", "Comedy", "Crazy MC", "Dark Fantasy", "Demon", "Drama",
                    "Dungeons", "Fantasy", "Game", "Genius MC", "Isekai", "Magic", "Martial Arts",
                    "Murim", "Mystery", "Necromancer", "Overpowered", "Psychological", "Regression",
                    "Reincarnation", "Revenge", "Romance", "School Life", "Sci-fi", "Shoujo", "Shounen",
                    "Slice of Life", "Supernatural", "System", "Tower", "Tragedy", "Transmigration",
                    "Villain", "Violence"
                ],
                categoryParams: [
                    "genre:action", "genre:adventure", "genre:comedy", "genre:crazy-mc", "genre:dark-fantasy",
                    "genre:demon", "genre:drama", "genre:dungeons", "genre:fantasy", "genre:game",
                    "genre:genius-mc", "genre:isekai", "genre:magic", "genre:martial-arts", "genre:murim",
                    "genre:mystery", "genre:necromancer", "genre:overpowered", "genre:psychological",
                    "genre:regression", "genre:reincarnation", "genre:revenge", "genre:romance",
                    "genre:school-life", "genre:sci-fi", "genre:shoujo", "genre:shounen", "genre:slice-of-life",
                    "genre:supernatural", "genre:system", "genre:tower", "genre:tragedy", "genre:transmigration",
                    "genre:villain", "genre:violence"
                ],
                itemType: "category"
            },
            {
                name: "状态",
                type: "fixed",
                categories: ["连载中", "已完结", "休刊", "被砍", "弃坑"],
                categoryParams: ["status:ongoing", "status:completed", "status:hiatus", "status:axed", "status:dropped"],
                itemType: "category"
            }
        ]
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const opt = options || []
            const params = { sort: opt[0] || "popular" }
            const p = String(param || "all")
            const idx = p.indexOf(":")
            if (idx > 0) {
                const kind = p.slice(0, idx)
                const value = p.slice(idx + 1)
                if (kind === "type") params.type = value
                else if (kind === "genre") params.genre = value
                else if (kind === "status") params.status = value
            }
            return await this.fetchPage(params, page, 50)
        },
        optionList: [
            {
                options: ["popular-最热", "latest-最近更新", "rating-评分", "title-名称"],
                notShowWhen: null,
                showWhen: null
            }
        ]
    }

    /// 搜索：站点自带 search 参数，一次一页 50 条
    search = {
        load: async (keyword, options, page) => {
            const kw = String(keyword || "").trim()
            if (!kw) return { comics: [], maxPage: 1 }
            return await this.fetchPage({ search: kw, sort: "popular" }, page, 50)
        }
    }

    comic = {
        idMatch: "^(?:https?://(?:www\\.)?asurascans\\.com)?(?:/(?:comics?|series)/)?([A-Za-z0-9][A-Za-z0-9-]*?)(?:-[0-9a-f]{8})?(?:[/?#].*)?$",

        link: {
            domains: ["asurascans.com"],
            linkToId: (url) => {
                const raw = String(url || "").trim()
                const m = raw.match(/asurascans\.com\/(?:comics?|series)\/([^/?#]+)/)
                // 没带域名时也接受直接黏贴的 slug
                const slug = m ? m[1] : (/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(raw) ? raw : "")
                if (!slug) return null
                // 站点的 /comics/{slug}-{8位哈希}，哈希全站固定，剥掉得到 API 用的 slug
                return slug.replace(/-[0-9a-f]{8}$/, "")
            }
        },

        onClickTag: (namespace, tag) => {
            return { action: "search", keyword: tag }
        },

        loadInfo: async (id) => {
            const json = await this.getJson(`/series/${encodeURIComponent(id)}`)
            const s = json.series || {}
            const slug = s.slug || id

            // 章节列表：接口给的是「最新 → 最旧」，反转成阅读顺序
            const chJson = await this.getJson(`/series/${encodeURIComponent(slug)}/chapters`)
            const list = Array.isArray(chJson.data) ? chJson.data.slice().reverse() : []

            const chapters = new Map()
            for (const c of list) {
                const key = c.slug || String(c.number)
                if (!key) continue
                let name = c.title || (c.number !== undefined && c.number !== null ? `Chapter ${c.number}` : key)
                if (c.is_premium) name = `${name} 🔒`
                chapters.set(key, name)
            }
            if (chapters.size === 0) throw "这本漫画还没有章节"

            const tags = new Map()
            const genres = Array.isArray(s.genres) ? s.genres.map(g => String(g.name || g.slug)) : []
            if (genres.length) tags.set("题材", genres)
            if (s.type) tags.set("类型", [String(s.type)])
            if (s.status) tags.set("状态", [String(s.status)])
            if (s.artist) tags.set("作者", [String(s.artist)])
            if (s.release_year) tags.set("年份", [String(s.release_year)])

            const rec = Array.isArray(json.recommended_series) ? json.recommended_series : []

            return new ComicDetails({
                id: slug,
                title: s.title || slug,
                subTitle: (Array.isArray(s.alt_titles) && s.alt_titles.length) ? String(s.alt_titles[0]) : "",
                cover: s.cover || "",
                description: this.plain(s.description),
                tags: tags,
                chapters: chapters,
                recommend: rec.map(it => this.recCard(it)),
                updateTime: s.last_chapter_at ? String(s.last_chapter_at).slice(0, 10) : ""
            })
        },

        loadEp: async (comicId, epId) => {
            const json = await this.getJson(`/series/${encodeURIComponent(comicId)}/chapters/${encodeURIComponent(epId)}`)
            const d = json.data || {}
            const ch = d.chapter || {}

            if (d.is_locked) {
                const when = d.unlock_time ? String(d.unlock_time).replace("T", " ").slice(0, 16) : ""
                throw when
                    ? `本章是抢先看（early access），${when} (UTC) 之后免费，暂不可读`
                    : "本章是抢先看或付费章节，暂不可读"
            }
            if (d.access_gate) {
                throw `本章需要登录才能阅读（${d.access_gate}）`
            }

            const pages = Array.isArray(ch.pages) ? ch.pages : []
            const images = pages
                .map(p => (typeof p === "string" ? p : p && p.url))
                .filter(u => typeof u === "string" && u.length > 0)

            if (!images.length) throw "本章没有取到图片（可能尚未上传，或站点改了结构）"
            return { images: images }
        },

        // 图床不校验 Referer，实测带不带都能拿到 webp，所以只换地址、不加多余请求头
        onImageLoad: (url, comicId, epId) => {
            const u = typeof url === "string" ? url : ((url && (url.url || url.image)) || "")
            return { url: u }
        },

        enableTagsTranslate: false
    }
}