/** @type {import('./_venera_.js')} */

/*
 * 如漫画 (http://m.rumanhua2.com)  Venera 源
 *
 * 站点结构（移动站与桌面站 www.rumanhua2.com 共用同一套 7~8 位 slug 漫画 id）：
 *   - 首页          GET  /                                 → div.mults 分区（精选漫画/今日推荐/人气漫画/黑马新漫/完结·一次爽翻天）
 *   - 详情          GET  /{id}/                            → h1.name / .comic-tags span / .cartoon-introduction
 *   - 阅读          GET  /{id}/{chapterid}.html             → 图片由 all2.js 解出，见 decryptImages()
 *   - 分类列表      POST /data/sort   s=1..16&p=N          → JSON，每页 20 条
 *   - 排行榜        POST /data/rank   s=1|2|3|6&p=N        → JSON，结构同 sort
 *   - 全量章节      POST /morechapter id={id}              → JSON，顺序为「最新 → 最旧」，阅读顺序要反转
 *   - 搜索          POST /s           k={关键词}&p=N        → JSON，一次返回全部（p 参数无效），关键词需 ≥2 字
 *
 * 全站接口都是 form-encoded POST，发 JSON body 会被告知「没有更多数据了」。
 * 站点的 https 证书链不完整，统一走 http。
 *
 * 图片解密（前端 /static/js/all2.js?v=2.3）：
 *   1. 阅读页 <head> 里有一段 Dean Edwards packer：eval(function(p,a,c,k,e,d){…}('…',a,c,'dict'.split('|'),0,{}))
 *      解包后得到 `var __c0rst96="<base64>"`。
 *   2. 页面某元素带 data-id="N"，用它去 KEYS 表取 base64 密钥（KEYS[N] → 8 位 ASCII）。
 *   3. secret[i] ^ key[i % key.length] → 再 base64 解码 → JSON 数组 = 图片直链（阿里云签名 URL，约 1 天有效）。
 */
class Rumanhua2 extends ComicSource {
    name = "如漫画"

    key = "rumanhua2"

    version = "1.0.0"

    minAppVersion = "1.4.0"

    url = ""

    settings = {
        domains: {
            title: "移动站域名（勿填 www）",
            type: "input",
            validator: "^[\\w.-]+$",
            default: "m.rumanhua2.com"
        }
    }

    get baseUrl() {
        return `http://${this.loadSetting('domains')}`;
    }

    get defaultHeaders() {
        return {
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
            "referer": `${this.baseUrl}/`
        }
    }

    async getHtml(url) {
        const res = await Network.get(url, this.defaultHeaders);
        if (res.status !== 200 || !res.body) {
            throw `请求失败 (${res.status}): ${url}`;
        }
        return res.body;
    }

    /// 站点所有接口都是 form-encoded POST，返回 JSON 文本
    async postJson(path, body) {
        const res = await Network.post(`${this.baseUrl}${path}`, Object.assign({}, this.defaultHeaders, {
            "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
            "x-requested-with": "XMLHttpRequest",
            "accept": "application/json, text/javascript, */*; q=0.01",
        }), body);
        if (res.status !== 200 || !res.body) {
            throw `接口失败 (${res.status}): ${path}`;
        }
        let json;
        try {
            json = JSON.parse(res.body);
        } catch (e) {
            throw `接口返回的不是 JSON: ${path}`;
        }
        return json;
    }

    /* ---------------------- 图片解密（纯 JS，不依赖 Convert） ---------------------- */

    /// data-id 对应的密钥表（base64，解码后是 8 位 ASCII）
    static KEYS = [
        "c21raHkyNTg=", "c21rZDk1ZnY=", "bWQ0OTY5NTI=", "Y2Rjc2R3cQ==", "dmJmc2EyNTY=",
        "Y2F3ZjE1MWM=", "Y2Q1NmN2ZGE=", "OGtpaG50OQ==", "ZHNvMTV0bG8=", "NWtvNnBsaHk="
    ]

    static B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

    /// base64 → 字节串（每字符一字节，latin1 语义）
    b64ToStr(input) {
        const b64 = String(input || "").replace(/[^A-Za-z0-9+/=]/g, "");
        const chars = Rumanhua2.B64;
        let out = "";
        for (let i = 0; i < b64.length; i += 4) {
            const c0 = chars.indexOf(b64[i]);
            const c1 = chars.indexOf(b64[i + 1]);
            if (c0 < 0 || c1 < 0) break;
            out += String.fromCharCode((c0 << 2) | (c1 >> 4));
            if (i + 2 >= b64.length || b64[i + 2] === "=") break;
            const c2 = chars.indexOf(b64[i + 2]);
            if (c2 < 0) break;
            out += String.fromCharCode(((c1 & 15) << 4) | (c2 >> 2));
            if (i + 3 >= b64.length || b64[i + 3] === "=") break;
            const c3 = chars.indexOf(b64[i + 3]);
            if (c3 < 0) break;
            out += String.fromCharCode(((c2 & 3) << 6) | c3);
        }
        return out;
    }

    /// 解 Dean Edwards packer，返回解出的脚本（形如 `var __c0rst96="…"`）
    unpackPacker(html) {
        const start = html.indexOf("eval(function(p,a,c,k,e,d)");
        if (start < 0) return "";
        const close = html.indexOf("</script>", start);
        let script = html.slice(start, close < 0 ? html.length : close).trim();
        if (script.startsWith("eval(")) script = script.slice(5, script.length - 1).trim();

        const mark = script.lastIndexOf("}('");
        if (mark < 0) return "";
        const args = script.slice(mark + 2, script.length - 1);
        const m = args.match(/^'([\s\S]*)',(\d+),(\d+),'([\s\S]*)'\.split\('\|'\),0,\{\}$/);
        if (!m) return "";

        let p = m[1];
        const a = parseInt(m[2]);
        let c = parseInt(m[3]);
        const dict = m[4].split("|");

        const encode = (n) => (n < a ? "" : encode(Math.floor(n / a))) +
            ((n = n % a) > 35 ? String.fromCharCode(n + 29) : n.toString(36));

        while (c--) {
            const word = encode(c);
            if (dict[c] && word) {
                p = p.replace(new RegExp("\\b" + word + "\\b", "g"), () => dict[c]);
            }
        }
        return p;
    }

    /// 阅读页 HTML → 图片直链数组
    decryptImages(html) {
        const secretB64 = (() => {
            const unpacked = this.unpackPacker(html);
            const m1 = unpacked.match(/__c0rst96\s*=\s*"([^"]+)"/);
            if (m1) return m1[1];
            const m2 = html.match(/__c0rst96\s*=\s*"([^"]+)"/);
            return m2 ? m2[1] : "";
        })();
        if (!secretB64) return [];

        const idm = html.match(/data-id="(\d+)"/);
        const index = idm ? parseInt(idm[1]) : 0;
        const key = this.b64ToStr(Rumanhua2.KEYS[index] || Rumanhua2.KEYS[0]);
        const secret = this.b64ToStr(secretB64);

        let mixed = "";
        for (let i = 0; i < secret.length; i++) {
            mixed += String.fromCharCode(secret.charCodeAt(i) ^ key.charCodeAt(i % key.length));
        }

        const json = this.b64ToStr(mixed);
        let list;
        try {
            list = JSON.parse(json);
        } catch (e) {
            return [];
        }
        if (!Array.isArray(list)) return [];
        return list.filter(x => typeof x === "string" && x.length > 0);
    }

    /* ------------------------------- 列表解析 ------------------------------- */

    /// 接口返回的封面是对象存储 key，需要拼图床前缀
    coverUrl(pic) {
        const p = String(pic || "");
        if (!p) return "";
        if (/^https?:\/\//.test(p)) return p;
        return `https://p6.ecombdimg.com/${p}~tplv-scl3phc04j-image.jpeg`;
    }

    /// /data/sort 与 /data/rank 的公共字段
    parseApiList(data) {
        return (data || []).map(it => new Comic({
            id: it.id,
            title: it.bookName || "",
            cover: this.coverUrl(it.coverPic),
            subTitle: it.latestChapterName || "",
            description: (it.intro || "").replace(/<[^>]+>/g, "").trim(),
        }));
    }

    /// 首页分区卡片
    parseHomeCards(block) {
        const comics = [];
        for (const a of block.querySelectorAll(".mult-body ul li a")) {
            const href = a.attributes["href"] || "";
            const m = href.match(/^\/([A-Za-z0-9]+)\/?$/);
            if (!m) continue;
            const img = a.querySelector("img");
            const ps = a.querySelectorAll("p");
            const title = (a.attributes["title"] || (ps[0] && ps[0].text) || "").trim();
            comics.push(new Comic({
                id: m[1],
                title: title,
                cover: (img && img.attributes["data-src"]) || "",
                subTitle: (ps[1] && ps[1].text || "").trim(),
            }));
        }
        return comics;
    }

    /* -------------------------------- explore -------------------------------- */

    /// 每个分区独立 try/catch，一区挂掉不让整页白屏
    async exploreSection(title, loader) {
        try {
            const comics = await loader();
            return comics && comics.length ? { title: title, comics: comics } : null;
        } catch (e) {
            console.log(`如漫画 分区「${title}」加载失败: ${e}`);
            return null;
        }
    }

    explore = [
        {
            title: "如漫画",
            type: "multiPartPage",
            load: async () => {
                const html = await this.getHtml(`${this.baseUrl}/`);
                const doc = new HtmlDocument(html);
                const blocks = doc.querySelectorAll(".mults");
                if (blocks.length === 0) throw "首页结构变了：没有 .mults 分区";

                const jobs = [];
                const titles = [];
                for (const block of blocks) {
                    const head = (block.querySelector(".mult-head")?.text || "").trim() || "推荐";
                    titles.push(head);
                    jobs.push(this.exploreSection(head, async () => this.parseHomeCards(block)));
                }
                const sections = (await Promise.all(jobs)).filter(s => s !== null);
                if (sections.length === 0) throw "首页所有分区都解析失败";
                return sections;
            }
        }
    ]

    /* -------------------------------- category -------------------------------- */

    category = {
        title: this.name,
        parts: [
            {
                name: "分类",
                type: "fixed",
                categories: [
                    "冒险", "热血", "都市", "玄幻", "悬疑", "耽美", "恋爱", "生活",
                    "搞笑", "穿越", "修真", "后宫", "女主", "古风", "连载", "完结"
                ],
                itemType: "category",
                categoryParams: [
                    "sort:1", "sort:2", "sort:3", "sort:4", "sort:5", "sort:6", "sort:7", "sort:8",
                    "sort:9", "sort:10", "sort:11", "sort:12", "sort:13", "sort:14", "sort:15", "sort:16"
                ]
            },
            {
                name: "排行",
                type: "fixed",
                categories: ["精品榜", "人气榜", "推荐榜", "新漫画"],
                itemType: "category",
                categoryParams: ["rank:1", "rank:2", "rank:3", "rank:6"]
            }
        ],
        enableRankingPage: false,
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const raw = String(param || "sort:1");
            const idx = raw.indexOf(":");
            const kind = idx > 0 ? raw.slice(0, idx) : "sort";
            const s = idx > 0 ? raw.slice(idx + 1) : raw;
            const path = kind === "rank" ? "/data/rank" : "/data/sort";

            const json = await this.postJson(path, `s=${encodeURIComponent(s)}&p=${page}`);
            if (json.code !== "200" || !Array.isArray(json.data)) {
                // 超出末页时服务端返回 code=-1「没有更多了」
                return { comics: [], maxPage: page };
            }
            const comics = this.parseApiList(json.data);
            return { comics: comics, maxPage: comics.length >= 20 ? page + 1 : page };
        }
    }

    /* --------------------------------- search --------------------------------- */

    search = {
        load: async (keyword, options, page) => {
            const kw = String(keyword || "").trim();
            // 空关键词不浪费请求；1 个字站点会直接返回「搜索漫画不能小于2个字哦」，翻译成人话抛出去
            if (kw.length === 0) return { comics: [], maxPage: 1 };
            if (kw.length < 2) throw "关键词至少 2 个字（站点限制）";

            const json = await this.postJson("/s", `k=${encodeURIComponent(kw)}&p=${page}`);
            if (json.code !== "200" || !Array.isArray(json.data)) {
                return { comics: [], maxPage: 1 };
            }
            const comics = json.data.map(it => new Comic({
                id: it.id,
                title: it.name || "",
                cover: this.coverUrl(it.imgurl),
                subTitle: (it.remarks || "").trim(),
            }));
            return { comics: comics, maxPage: 1 };
        }
    }

    /* ------------------------------ 详情 / 章节 ------------------------------ */

    /// 详情页上的 <p>更新：11月03日</p> / <p>作者：</p> / <p>最新：</p>
    parseInfoLines(doc) {
        const out = { author: "", update: "", latest: "" };
        for (const p of doc.querySelectorAll(".comic-info-detail p")) {
            const t = (p.text || "").trim();
            let m;
            if ((m = t.match(/^作者[:：]\s*(.+)$/))) out.author = m[1].trim();
            else if ((m = t.match(/^更新[:：]\s*(.+)$/))) out.update = m[1].trim();
            else if ((m = t.match(/^最新[:：]\s*(.+)$/))) out.latest = m[1].trim();
        }
        return out;
    }

    /// 全量章节来自 /morechapter（顺序为最新→最旧），失败时退回详情页里的前若干章
    async loadChapters(id, doc) {
        let list = [];
        try {
            const json = await this.postJson("/morechapter", `id=${encodeURIComponent(id)}`);
            if (json.code === "200" && Array.isArray(json.data)) list = json.data;
        } catch (e) {
            list = [];
        }

        // Venera 的章节形态是 Map<epId, 标题>。epId 前加「序号_」前缀，
        // 避免纯数字 id 被 JS 引擎按数值重排导致章节乱序；loadEp 里再剥掉。
        const chapters = new Map();
        const push = (index, cid, name) => {
            const id = String(cid || "");
            if (!id) return;
            chapters.set(`${index}_${id}`, String(name || "").trim() || `第${index}话`);
        };

        if (list.length > 0) {
            const ordered = list.slice().reverse();   // 变成「第一章 → 最新」
            ordered.forEach((it, i) => push(i + 1, it.chapterid, it.chaptername));
            return chapters;
        }

        let i = 0;
        for (const a of doc.querySelectorAll(".chaplist-box ul li a")) {
            const href = a.attributes["href"] || "";
            const m = href.match(/\/([A-Za-z0-9]+)\.html?$/);
            if (!m) continue;
            push(++i, m[1], (a.text || "").trim());
        }
        return chapters;
    }

    comic = {
        idMatch: "^(?:https?://(?:m\\.|www\\.)?rumanhua2\\.com/)?(?!(?:comic|user|static|sort|rank|data|s)(?:[/?#]|$))([A-Za-z0-9]{5,12})(?:[/?#].*)?$",

        onClickTag: (namespace, tag) => {
            return {
                action: "search",
                keyword: tag,
            };
        },

        link: {
            domains: ["m.rumanhua2.com", "www.rumanhua2.com"],
            // 站点链接形如 http://m.rumanhua2.com/{slug}/ 或 /{slug}/{chapterid}.html
            linkToId: (url) => {
                const m = String(url || "").match(/rumanhua2\.com\/([A-Za-z0-9]{5,12})\/?(?:[?#].*)?$/);
                return m ? m[1] : null;
            },
        },

        loadInfo: async (id) => {
            const html = await this.getHtml(`${this.baseUrl}/${id}/`);
            const doc = new HtmlDocument(html);

            const title = (doc.querySelector("h1.name")?.text || "").trim();
            const info = this.parseInfoLines(doc);

            // 封面：div.comic-detail 的 style background-image，退路是缩略图 data-src
            let cover = "";
            const styleAttr = (doc.querySelector(".comic-detail")?.attributes || {})["style"] || "";
            const sm = styleAttr.match(/url\(['"]?([^'")]+)['"]?\)/);
            if (sm) cover = sm[1];
            if (!cover) {
                const thumb = doc.querySelector(".thumbnail img");
                cover = (thumb && thumb.attributes["data-src"]) || (thumb && thumb.attributes["src"]) || "";
            }

            const description = (doc.querySelector(".cartoon-introduction p")?.text || "").trim();

            const tags = {};
            const labels = [];
            for (const span of doc.querySelectorAll(".comic-tags span")) {
                const t = (span.text || "").trim();
                if (t) labels.push(t);
            }
            if (labels.length > 0) tags["标签"] = labels;
            if (info.author) tags["作者"] = [info.author];

            const chapters = await this.loadChapters(id, doc);

            return new ComicDetails({
                id: id,
                title: title || id,
                cover: cover,
                description: description,
                tags: tags,
                subTitle: info.latest,
                updateTime: info.update,
                chapters: chapters,
                recommend: [],
            });
        },

        loadEp: async (comicId, epId) => {
            // 章节 key 里带「序号_」前缀（见 loadChapters），这里剥掉
            const cid = String(epId || "").replace(/^\d+_/, "");
            if (!cid) throw "章节 id 为空";
            const url = `${this.baseUrl}/${comicId}/${cid}.html`;
            const html = await this.getHtml(url);
            const images = this.decryptImages(html);
            if (images.length === 0) {
                throw "本话没有取到图片（章节可能失效，或站点解密逻辑变了）";
            }
            return { images: images };
        },

        onImageLoad: (url, comicId, epId) => {
            let u = typeof url === "string" ? url : ((url && (url.url || url.image)) || "");
            return {
                url: u,
                headers: {
                    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                    "referer": `${this.baseUrl}/`,
                }
            };
        },

        enableTagsTranslate: false,
    }
}