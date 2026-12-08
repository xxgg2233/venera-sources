/** @type {import('./_venera_.js')} */

/*
 * 爱国漫 (https://www.aiguoman.com/) —— Venera 漫画源
 *
 * 站点结构（2026-11 实测）：
 *  - MCCMS 系 CMS，模板 /template/pc/guoman/，移动站 m.aiguoman.com 同构。
 *  - 列表卡片（/category、/category/tags/{id}、/custom/update 通用）：
 *      <div class="mh-item">
 *        <a href="/comic/{slug}"><img src="{cover}" class="mh-cover"></a>
 *        <h2 class="title"><a href="/comic/{slug}" title="{title}">{title}</a></h2>
 *        <p class="chapter"><span>最新</span><a href="/chapter/{cid}-{chid}.html">第X话</a></p>
 *      </div>
 *  - 首页区块：<p class="list-con-title">人气推荐 / 人气月榜 / 精品推荐 / 上升最快 / 热门分类 / 友情链接</p>
 *      普通区 .index-manga-list > .index-manga-item（a[href=/comic/..] + img + 标题 + 副标题 span）
 *      榜单区 .rank-con > .rank-list > .rank-item-{1,2}.list（a[href=/comic/..] + img.rank-item-cover + 标题）
 *  - 分类：/category/page/N（N=1..20，每页 60 部，共 1140 部）；/category/tags/{id}[/page/N]（80 个题材标签）
 *      注意 /category/list/{1..4} 只有筛选栏、没有作品列表，不可用。
 *      站点自带搜索 /search?key= 长期失效（恒返回「搜索结果（0）」），故用全站目录扫描 + 标题过滤自建搜索。
 *  - 详情：.detail-info-cover / .detail-info-title / .detail-info-content
 *      .detail-info-tip 内三段 <span>：作者、状态、题材（题材内多个 <a href="/category/tags/..">）
 *      章节 #chapterlistload 服务端直出全量（正序，第1话在最前），#chapterlistload1 只放最近 8 话
 *  - 阅读：章节页无 <img>，内联 `params = '<base64>'`；
 *      base64 解码后前 16 字节为 IV，其余为密文，AES-128-CBC 解密（密钥见 decryptKey）。
 *      明文 JSON：{host, source_id, comic_id, comic_down, chapter_id, images:[绝对URL], lazy}
 *  - 图片：dmw.546457.xyz 图床，必须带 Referer: https://www.aiguoman.com/ ，否则 403。
 */

class Aiguoman extends ComicSource {
    name = "爱国漫"
    key = "aiguoman"
    version = "1.0.0"
    minAppVersion = "1.4.0"
    url = "https://www.aiguoman.com"

    settings = {
        domains: {
            title: "域名",
            type: "input",
            default: "www.aiguoman.com"
        }
    }

    get baseUrl() {
        const d = String(this.loadSetting("domains") || "www.aiguoman.com").trim().replace(/\/+$/, "");
        if (/^https?:\/\//i.test(d)) return d;
        return `https://${d}`;
    }

    /// 图床只认官网 Referer，与页面域名分开
    get imageReferer() {
        return "https://www.aiguoman.com/";
    }

    get defaultHeaders() {
        return {
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
            "referer": `${this.baseUrl}/`
        };
    }

    /// 取页面（403/429 多为 WAF 限流，重试一次）
    async getHtml(url, retry) {
        const times = retry === undefined ? 1 : retry;
        let lastErr = "";
        for (let i = 0; i <= times; i++) {
            try {
                const res = await Network.get(url, this.defaultHeaders);
                if (res.status === 200) return res.body;
                lastErr = `Invalid status code: ${res.status}`;
                if (res.status !== 403 && res.status !== 429 && res.status !== 503) break;
            } catch (e) {
                lastErr = String((e && e.message) || e);
            }
        }
        throw lastErr || "request failed";
    }

    decodeEntities(s) {
        // 实体串运行时构造，避免源文件里出现字面量实体
        const E = (n) => String.fromCharCode(38) + n + String.fromCharCode(59);
        return String(s || "")
            .split(E("lt")).join(String.fromCharCode(60))
            .split(E("gt")).join(String.fromCharCode(62))
            .split(E("quot")).join(String.fromCharCode(34))
            .split(E("#039")).join(String.fromCharCode(39))
            .split(E("nbsp")).join(" ")
            .split(E("amp")).join(String.fromCharCode(38))
            .trim();
    }

    escapeRe(s) {
        return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    /// 通用卡片解析（.mh-item）
    parseCards(html) {
        const comics = [];
        const seen = {};
        const blocks = String(html || "").split('<div class="mh-item">');
        for (let i = 1; i < blocks.length; i++) {
            const b = blocks[i];
            const href = b.match(/<a\s+href="\/comic\/([^"\/?#]+)/);
            if (!href) continue;
            const id = href[1];
            if (seen[id]) continue;
            seen[id] = true;
            const img = b.match(/<img[^>]*?\ssrc="([^"]+)"/);
            let title = "";
            const h2 = b.match(/<h2 class="title">\s*<a href="[^"]*"(?:\s+title="([^"]*)")?[^>]*>([\s\S]*?)<\/a>/);
            if (h2) {
                const raw = (h2[1] !== undefined && h2[1] !== "") ? h2[1] : String(h2[2] || "").replace(/<[^>]+>/g, "");
                title = this.decodeEntities(raw);
            }
            let subTitle = "";
            const ch = b.match(/<p class="chapter">([\s\S]*?)<\/p>/);
            if (ch) {
                subTitle = this.decodeEntities(ch[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " "))
                    .replace(/^最新\s*/, "");
            }
            comics.push(new Comic({
                id: id,
                title: title || id,
                cover: img ? img[1] : "",
                subTitle: subTitle
            }));
        }
        return comics;
    }

    /// 首页单个区块内的卡片（普通区 + 榜单区通用）
    parseHomeCards(chunk) {
        const comics = [];
        const seen = {};
        const re = /<a href="\/comic\/([^"\/?#]+)">\s*<img[^>]*?\ssrc="([^"]+)"/g;
        let m;
        while ((m = re.exec(chunk)) !== null) {
            const id = m[1];
            if (seen[id]) continue;
            seen[id] = true;
            const t = chunk.match(new RegExp('<a href="/comic/' + this.escapeRe(id) + '">([^<]+)</a>'));
            comics.push(new Comic({
                id: id,
                title: t ? this.decodeEntities(t[1]) : id,
                cover: m[2],
                subTitle: ""
            }));
        }
        return comics;
    }

    /// 详情页章节：#chapterlistload 全量正序，#chapterlistload1 仅最近几话
    parseChapters(html) {
        const chapters = new Map();
        const pick = (marker) => {
            const i = html.indexOf(marker);
            if (i < 0) return "";
            const rest = html.slice(i);
            const end = rest.search(/<div class="footer"|<\/body>/);
            return end > 0 ? rest.slice(0, end) : rest;
        };
        let seg = pick('id="chapterlistload"');
        if (!/class="detail-list-form-item"/.test(seg)) seg = pick('id="chapterlistload1"');
        const re = /<a\s+href="\/chapter\/(\d+-\d+)\.html"[^>]*>([\s\S]*?)<\/a>/g;
        let m;
        while ((m = re.exec(seg)) !== null) {
            const name = this.decodeEntities(m[2].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
            if (!chapters.has(m[1])) chapters.set(m[1], name || m[1]);
        }
        return chapters;
    }

    /// 全站目录（用于自建搜索）：/category/page/1..20，60 部/页，共约 1140 部
    async getCatalog() {
        const TTL = 6 * 60 * 60 * 1000;
        if (this._catalog && this._catalogAt && Date.now() - this._catalogAt < TTL) {
            return this._catalog;
        }
        // 本地缓存（loadData 在真机是 Promise，在桩里是同步值，统一 await）
        try {
            let raw = this.loadData("catalog");
            if (raw && typeof raw.then === "function") raw = await raw;
            if (typeof raw === "string" && raw.length > 0) {
                const obj = JSON.parse(raw);
                if (obj && obj.list && obj.list.length > 0 && Date.now() - (obj.at || 0) < TTL) {
                    this._catalog = obj.list;
                    this._catalogAt = obj.at;
                    return this._catalog;
                }
            }
        } catch (e) { /* 缓存损坏则重建 */ }

        // 分批 4 并发，避免触发站点的采集限流
        const pages = [];
        for (let start = 1; start <= 20; start += 4) {
            const batch = [];
            for (let p = start; p < start + 4 && p <= 20; p++) {
                batch.push(this.getHtml(`${this.baseUrl}/category/page/${p}`).catch(() => ""));
            }
            pages.push(...(await Promise.all(batch)));
        }
        const seen = {};
        const list = [];
        for (const html of pages) {
            if (!html) continue;
            for (const c of this.parseCards(html)) {
                if (seen[c.id]) continue;
                seen[c.id] = true;
                list.push({ id: c.id, title: c.title, cover: c.cover, subTitle: c.subTitle });
            }
        }
        if (list.length > 0) {
            this._catalog = list;
            this._catalogAt = Date.now();
            try {
                this.saveData("catalog", JSON.stringify({ at: this._catalogAt, list: list }));
            } catch (e) { /* 存不下不影响使用 */ }
        }
        return list;
    }

    /// explore related
    explore = [
        {
            title: "首页",
            type: "multiPartPage",
            load: async () => {
                const html = await this.getHtml(`${this.baseUrl}/`);
                const parts = [];
                const chunks = html.split('<p class="list-con-title">');
                for (let i = 1; i < chunks.length; i++) {
                    try {
                        const chunk = chunks[i];
                        const end = chunk.indexOf("</p>");
                        if (end < 0) continue;
                        const rawTitle = chunk.slice(0, end).split(/\r?\n/)[0];
                        const title = this.decodeEntities(rawTitle.replace(/<[^>]+>/g, "")).trim();
                        if (!title) continue;
                        const comics = this.parseHomeCards(chunk);
                        if (comics.length > 0) parts.push({ title: title, comics: comics });
                    } catch (e) { /* 单个区块失败不影响其它 */ }
                }
                if (parts.length === 0) throw "首页解析失败";
                return parts;
            }
        },
        {
            title: "最新更新",
            type: "multiPageComicList",
            load: async (page) => {
                try {
                    const html = await this.getHtml(`${this.baseUrl}/custom/update`);
                    return {
                        comics: this.parseCards(html),
                        maxPage: 1
                    };
                } catch (e) {
                    return { comics: [], maxPage: 1 }; // 动态页易被 WAF 拦，空列表不阻断其它分区
                }
            }
        },
        {
            title: "全部漫画",
            type: "multiPageComicList",
            load: async (page) => {
                const p = page > 0 ? page : 1;
                let comics = [];
                try {
                    const html = await this.getHtml(`${this.baseUrl}/category/page/${p}`);
                    comics = this.parseCards(html);
                } catch (e) {
                    return { comics: [], maxPage: p };
                }
                return {
                    comics: comics,
                    maxPage: comics.length >= 60 ? 20 : p
                };
            }
        }
    ]

    /// category related
    category = {
        title: this.name,
        parts: [
            {
                name: "题材",
                type: "fixed",
                categories: [
                    "全部", "奇幻", "搞笑", "都市", "热血", "穿越", "纯爱", "机甲", "竞技", "病娇",
                    "腹黑", "疯批", "颜控", "反差萌", "反派", "编剧", "双女主", "玄幻", "修仙", "校园",
                    "治愈", "科幻", "美少女", "冒险", "战斗", "古风", "复仇", "修真", "少年", "系统",
                    "大女主", "动作", "悬疑", "武侠", "宫斗", "励志", "撒糖", "秀吉", "狗血", "娱乐圈",
                    "影帝", "占有欲", "古灵精怪", "大小姐", "少女", "爱情", "欢乐向", "重生", "异能", "恋爱",
                    "同人", "生活", "恐怖", "非人类", "日常", "其它", "泛爱", "格斗", "日漫", "异世界",
                    "历史", "江湖", "古代", "魔幻", "萌系", "耽美", "剧情", "学生", "龙傲天", "姐姐",
                    "打工人", "装逼", "爽", "欧风", "宫廷", "长条", "轻小说", "无节操", "扮猪吃虎", "纨绔",
                    "架空"
                ],
                itemType: "category",
                categoryParams: [
                    "", "2569", "2570", "2571", "2572", "2573", "2574", "2575", "2576", "2577",
                    "2578", "2579", "2580", "2581", "2582", "2583", "2584", "2585", "2586", "2587",
                    "2588", "2589", "2590", "2591", "2592", "2593", "2594", "2595", "2596", "2597",
                    "2598", "2599", "2600", "2601", "2602", "2603", "2604", "2605", "2606", "2607",
                    "2608", "2609", "2610", "2611", "2612", "2613", "2614", "2615", "2616", "2617",
                    "2618", "2619", "2620", "2621", "2622", "2623", "2624", "2625", "2626", "2627",
                    "2628", "2629", "2630", "2631", "2632", "2633", "2634", "2635", "2636", "2637",
                    "2638", "2639", "2640", "2641", "2642", "2643", "2644", "2645", "2646", "2647",
                    "2648"
                ]
            }
        ],
        enableRankingPage: false
    }

    /// category comic loading related
    categoryComics = {
        load: async (category, param, options, page) => {
            const p = page > 0 ? page : 1;
            let url;
            if (param) {
                url = `${this.baseUrl}/category/tags/${param}`;
                if (p > 1) url += `/page/${p}`;
            } else {
                url = `${this.baseUrl}/category/page/${p}`;
            }
            let html;
            try {
                html = await this.getHtml(url);
            } catch (e) {
                return { comics: [], maxPage: p };
            }
            const comics = this.parseCards(html);
            // 站点没有分页导航，用「满页则还有下一页」推断
            const maxPage = param ? (comics.length >= 60 ? p + 1 : p) : (comics.length >= 60 && p < 20 ? 20 : p);
            return { comics: comics, maxPage: maxPage };
        },
        optionList: []
    }

    /// search related
    search = {
        load: async (keyword, options, page) => {
            const kw = String(keyword || "").trim();
            if (!kw) return { comics: [], maxPage: 1 };
            if (page > 1) return { comics: [], maxPage: 1 };

            // 1) 站点自带搜索（长期失效，万一恢复就优先用）
            try {
                const html = await this.getHtml(`${this.baseUrl}/index.php/search?key=${encodeURIComponent(kw)}`);
                const cards = this.parseCards(html);
                if (cards.length > 0) return { comics: cards, maxPage: 1 };
            } catch (e) { /* 忽略，走本地目录 */ }

            // 2) 全站目录扫描 + 标题/别名子串过滤
            const list = await this.getCatalog();
            const lower = kw.toLowerCase();
            const comics = [];
            for (const c of list) {
                const t = String(c.title || "").toLowerCase();
                const id = String(c.id || "").toLowerCase();
                if (t.indexOf(lower) >= 0 || id.indexOf(lower) >= 0) {
                    comics.push(new Comic({
                        id: c.id,
                        title: c.title,
                        cover: c.cover,
                        subTitle: c.subTitle || ""
                    }));
                }
            }
            return { comics: comics, maxPage: 1 };
        },
        enableTagsSuggestions: false
    }

    /// single comic related
    comic = {
        loadInfo: async (id) => {
            const html = await this.getHtml(`${this.baseUrl}/comic/${id}`);

            let title = "";
            const t = html.match(/<p class="detail-info-title">([\s\S]*?)<\/p>/);
            if (t) title = this.decodeEntities(t[1].replace(/<[^>]+>/g, ""));
            if (!title) throw "Comic not found";

            let cover = "";
            const c = html.match(/<img[^>]*class="detail-info-cover"[^>]*>/);
            if (c) {
                const s = c[0].match(/\ssrc="([^"]+)"/);
                if (s) cover = s[1];
            }

            let description = "";
            const d = html.match(/<p class="detail-info-content">([\s\S]*?)<\/p>/);
            if (d) {
                description = this.decodeEntities(
                    d[1].replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div)>/gi, "\n").replace(/<[^>]+>/g, "")
                ).split(/\r?\n/)
                    .map((s) => s.replace(/[ \t\u3000]+/g, " ").trim())
                    .filter((s) => s.length > 0)
                    .join("\n");
            }

            // 作者 / 状态 / 题材（值里可能嵌套 <span>，按「标签：」切分到下一个标签为止）
            const tags = new Map();
            const tip = html.match(/<p class="detail-info-tip">([\s\S]*?)<\/p>/);
            if (tip) {
                const re = /([^<>：\s]{1,10})：([\s\S]*?)(?=<span>\s*[^<>：\s]{1,10}：|$)/g;
                let m;
                while ((m = re.exec(tip[1])) !== null) {
                    try {
                        const label = this.decodeEntities(m[1]).trim();
                        if (!label) continue;
                        const valHtml = m[2];
                        let values = [...valHtml.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)]
                            .map((a) => this.decodeEntities(a[1].replace(/<[^>]+>/g, "")))
                            .filter((s) => s.length > 0);
                        if (values.length === 0) {
                            const text = this.decodeEntities(valHtml.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
                            if (text) values = [text];
                        }
                        if (values.length > 0) tags.set(label, values);
                    } catch (e) { /* 单个字段失败跳过 */ }
                }
            }

            const chapters = this.parseChapters(html);

            return new ComicDetails({
                title: title,
                cover: cover,
                description: description,
                tags: tags,
                chapters: chapters,
                recommend: [],
                updateTime: ""
            });
        },

        loadEp: async (comicId, epId) => {
            let ep = String(epId || "").trim();
            if (ep === "") throw "Invalid epId";
            if (!ep.endsWith(".html")) ep += ".html";
            let html;
            try {
                html = await this.getHtml(`${this.baseUrl}/chapter/${ep}`);
            } catch (e) {
                const msg = String((e && e.message) || e);
                if (msg.indexOf("403") >= 0) throw "章节页被站点拦截（403），请稍后重试";
                throw msg;
            }

            const m = html.match(/params\s*=\s*'([^']+)'/);
            if (!m) throw "Params not found";

            const bin = Convert.decodeBase64(m[1]);
            if (!bin || bin.byteLength <= 16) throw "Invalid params";
            const iv = bin.slice(0, 16);
            const ciphertext = bin.slice(16);
            // 密钥来自 /template/pc/guoman/js/pic-v2.js（jsjiami 混淆串内提取）
            const key = Convert.encodeUtf8("9S8$vJnU2ANeSRoF");
            const plain = Convert.decodeUtf8(Convert.decryptAesCbc(ciphertext, key, iv));

            // 解密结果带 PKCS7 填充（宿主解密不开 padding），先剥再 parse
            let json = null;
            const lastByte = plain.charCodeAt(plain.length - 1);
            if (lastByte >= 1 && lastByte <= 16) {
                let ok = true;
                for (let i = plain.length - lastByte; i < plain.length; i++) {
                    if (plain.charCodeAt(i) !== lastByte) { ok = false; break; }
                }
                if (ok) {
                    try { json = JSON.parse(plain.slice(0, plain.length - lastByte)); } catch (e) { json = null; }
                }
            }
            if (json == null) json = JSON.parse(plain);

            if (json.comic_down && String(json.comic_down) !== "0") throw "漫画已下架";

            const images = [];
            for (const raw of (json.images || [])) {
                let s = String(raw || "").trim();
                if (!s) continue;
                if (s.startsWith("//")) s = "https:" + s;
                else if (!/^https?:\/\//.test(s)) {
                    if (s.startsWith("/")) s = `https://${json.host || this.loadSetting('domains')}${s}`;
                    else s = `https://${json.host || this.loadSetting('domains')}/${s}`;
                }
                images.push(s);
            }
            if (images.length === 0) throw "Images not found";
            return { images: images };
        },

        // 图床有 Referer 校验，不带就 403
        onImageLoad: (url, comicId, epId) => {
            let u = url;
            if (u && typeof u === "object") u = u.url;
            return {
                url: u,
                headers: {
                    "Referer": this.imageReferer,
                    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
                }
            };
        },

        idMatch: "^https?://(www\\.|m\\.)?aiguoman\\.com/comic/([^/?#]+)",

        link: {
            domains: ["aiguoman.com", "www.aiguoman.com", "m.aiguoman.com"],
            linkToId: (url) => {
                const m = String(url || "").match(/^https?:\/\/(www\.|m\.)?aiguoman\.com\/comic\/([^/?#]+)/);
                return m ? m[2] : null;
            }
        },

        enableTagsTranslate: false
    }

    translation = {
        "zh_CN": {
            "域名": "域名",
            "题材": "题材",
            "全部": "全部",
            "首页": "首页",
            "最新更新": "最新更新",
            "全部漫画": "全部漫画"
        },
        "zh_TW": {
            "域名": "網域",
            "题材": "題材",
            "全部": "全部",
            "首页": "首頁",
            "最新更新": "最新更新",
            "全部漫画": "全部漫畫"
        },
        "en": {
            "域名": "Domain",
            "题材": "Genre",
            "全部": "All",
            "首页": "Home",
            "最新更新": "Latest",
            "全部漫画": "All Comics"
        }
    }
}
