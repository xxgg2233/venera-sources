/** @type {import('./_venera_.js')} */

/**
 * 阅读页的 params 是「JS 字符串字面量」，源站把 base64 里的 + / = 转义成
 * \u002b \/ \u003d，直接 base64 解码会错位（长度不是 16 的倍数 → AES 报
 * wrong final block length）。先按 JS 转义规则还原再解码。
 */
function unescapeJsString(s) {
    return String(s).replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (m0, e) => {
        if (e[0] === 'u' || e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
        switch (e) {
            case 'n': return '\n';
            case 'r': return '\r';
            case 't': return '\t';
            case 'b': return '\b';
            case 'f': return '\f';
            case 'v': return '\v';
            case '0': return '\0';
            default: return e;
        }
    });
}

class LabiManHua extends ComicSource {
    // name of the source
    name = "蜡笔漫画"

    // unique id of the source
    key = "labimanhua"

    version = "1.0.1"

    minAppVersion = "1.4.0"

    // update url
    url = ""

    settings = {
        domains: {
            title: "域名",
            type: "input",
            default: "www.labimanhua.com"
        }
    }

    get baseUrl() {
        return `https://${this.loadSetting('domains')}`;
    }

    get defaultHeaders() {
        return {
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
            "referer": `${this.baseUrl}/`
        }
    }

    async getHtml(url) {
        const res = await Network.get(url, this.defaultHeaders);
        if (res.status !== 200) {
            throw `Invalid status code: ${res.status}`;
        }
        return res.body;
    }

    /// comic card parsing related
    // 卡片结构（首页 / 分类 / 搜索 / 更新 / 排行 / 详情推荐通用）:
    //   <li><a href="/id" title="标题"><img src="封面"><h3>标题</h3><p>更新至: 第xx话 / 待更新</p></a></li>
    // 首页"上升最快"与"排行榜"使用 <article> 包裹, 排行榜首名另带 <img> + <h3> + <p>
    // 排行榜 aside ol 中的条目只有 <a href="/id">标题</a>（无 title 属性/img/h3/p）
    parseComicCard(card) {
        const a = card.querySelector("a");
        if (!a) {
            return null;
        }
        const href = a.attributes["href"] || "";
        if (!href.startsWith("/") || href === "/") {
            return null;
        }
        const h3 = card.querySelector("h3");
        const img = card.querySelector("img");
        const p = card.querySelector("p");
        return new Comic({
            id: href.replace(/^\//, "").replace(/\/$/, ""),
            title: (a.attributes["title"] || h3?.text || a.text || "").trim(),
            cover: img?.attributes["src"] || "",
            subTitle: p ? p.text.trim() : ""
        });
    }

    parseComicGrid(element, selector) {
        const comics = [];
        for (let card of element.querySelectorAll(selector || "ul li")) {
            const comic = this.parseComicCard(card);
            if (comic) {
                comics.push(comic);
            }
        }
        return comics;
    }

    getMaxPage(doc) {
        let max = 1;
        // 分页在 main 内第二个 ul（.flex 那个）的 <a href="/category/page/N">，漫画列表 ul 没有 page 链接
        for (let a of doc.querySelectorAll("main ul a")) {
            const href = a.attributes["href"] || "";
            const m = href.match(/\/page\/(\d+)/);
            if (m) {
                max = Math.max(max, parseInt(m[1]));
            }
        }
        return max;
    }

    /// explore related
    explore = [
        {
            title: "蜡笔漫画",
            type: "multiPartPage",
            load: async () => {
                const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/`));
                const parts = [];

                // 轮播推荐（无 h2, 位于首个 section.flex）
                const banner = this.parseComicGrid(doc, "main section.flex article");
                if (banner.length > 0) {
                    parts.push({ title: "轮播推荐", comics: banner, viewMore: null });
                }

                // 人气推荐（section.flex-1 内 ul li）
                const hot = this.parseComicGrid(doc, "main section.flex-1 ul li");
                if (hot.length > 0) {
                    parts.push({ title: "人气推荐", comics: hot, viewMore: null });
                }

                // 排行榜（aside 内 article 首名 + ol li 其余）
                const rank = this.parseComicGrid(doc, "main aside article, main aside ol li");
                if (rank.length > 0) {
                    parts.push({ title: "排行榜", comics: rank, viewMore: null });
                }

                // 编辑推荐 / 上升最快(article 卡) / 最近更新
                for (let block of doc.querySelectorAll("main section.mb-8")) {
                    const title = block.querySelector("h2")?.text?.trim();
                    if (!title || parts.some((p) => p.title === title)) {
                        continue;
                    }
                    const comics = this.parseComicGrid(block, "ul li, article");
                    if (comics.length > 0) {
                        parts.push({ title, comics, viewMore: null });
                    }
                }
                return parts;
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
                    "全部", "热血", "都市", "恋爱", "古风", "复仇", "科幻", "奇幻", "修仙", "逆袭",
                    "异能", "剧情", "悬疑", "战斗", "穿越", "系统", "重生", "冒险", "灵异", "搞笑",
                    "总裁", "大女主", "玄幻", "女神", "魔幻", "推理", "猎奇", "治愈", "异形", "青春",
                    "末日", "后宫", "宅向", "纯爱", "职场", "甜宠", "唯美", "无敌流", "金手指", "克苏鲁",
                    "爱情", "历史‧古装", "反套路", "励志", "脑洞", "机甲", "历史", "生活", "格斗", "现代",
                    "浪漫"
                ],
                itemType: "category",
                categoryParams: [
                    "", "rexue", "dushi", "lianai", "gufeng", "fuchou", "kehuan", "qihuan", "xiuxian", "nixi",
                    "yineng", "juqing", "xuanyi", "zhandou", "chuanyue", "xitong", "zhongsheng", "maoxian", "lingyi", "gaoxiao",
                    "zongcai", "danvzhu", "xuanhuan", "nvshen", "mohuan", "tuili", "lieqi", "zhiyu", "yixing", "qingchun",
                    "mori", "hougong", "zhaixiang", "chunai", "zhichang", "tianchong", "weimei", "wudiliu", "jinshouzhi", "kesulu",
                    "aiqing", "lishiguzhuang", "fantaolu", "lizhi", "naodong", "jijia", "lishi", "shenghuo", "gedou", "xiandai",
                    "langman"
                ]
            }
        ],
        enableRankingPage: false,
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const opt = (i, fallback) => (options[i] || "").split("-")[0] || fallback;
            const area = opt(0, "");
            const segments = [];
            if (area) {
                segments.push(`area/${area}`);
            }
            if (param) {
                segments.push(`theme/${param}`);
            }
            let url = `${this.baseUrl}/category${segments.length > 0 ? "/" + segments.join("/") : ""}`;
            if (page > 1) {
                url += `/page/${page}`;
            }
            const doc = new HtmlDocument(await this.getHtml(url));
            return {
                comics: this.parseComicGrid(doc, "ul.grid li"),
                maxPage: this.getMaxPage(doc)
            };
        },
        optionList: [
            {
                options: [
                    "-全部",
                    "guonei-国内",
                    "riben-日本",
                    "hanguo-韩国",
                ],
                label: "地区"
            }
        ]
    }

    /// search related
    search = {
        load: async (keyword, options, page) => {
            // 站点改版：搜索是 GET /search?q=…（旧版 POST 表单带 __searchtoken__ 已废弃）
            const url = `${this.baseUrl}/search?q=${encodeURIComponent(keyword)}${page > 1 ? `&page=${page}` : ""}`;
            const doc = new HtmlDocument(await this.getHtml(url));
            return {
                comics: this.parseComicGrid(doc, "ul.grid li"),
                maxPage: this.getMaxPage(doc)
            };
        }
    }

    /// single comic related
    comic = {
        loadInfo: async (id) => {
            const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/${id}`));
            const cover = doc.querySelector("main figure img")?.attributes["src"];
            const title = (doc.querySelector("main h1")?.text || "").trim();
            const descEl = doc.querySelector("main article p.line-clamp-4");
            const description = descEl ? descEl.text.trim() : "";

            const tags = {};
            for (let row of doc.querySelectorAll("main article .grid p")) {
                const strong = row.querySelector("strong");
                if (!strong) {
                    continue;
                }
                const label = strong.text.replace(/[:：]/g, "").trim();
                if (label === "题材") {
                    tags["题材"] = [];
                    for (let a of row.querySelectorAll("a")) {
                        tags["题材"].push((a.text || "").trim());
                    }
                } else {
                    const value = row.text.replace(strong.text, "").replace(/[:：]/g, "").trim();
                    if (value.length > 0) {
                        tags[label] = [value];
                    }
                }
            }

            const chapters = new Map();
            for (let a of doc.querySelectorAll("#chapter-grid a")) {
                const href = a.attributes["href"] || "";
                if (href) {
                    chapters.set(href.replace(/^\//, ""), (a.text || "").trim());
                }
            }

            let recommend = [];
            for (let block of doc.querySelectorAll("main section")) {
                if (block.querySelector("h2")?.text?.trim() === "猜你喜欢") {
                    recommend = this.parseComicGrid(block, "ul li");
                    break;
                }
            }

            return new ComicDetails({
                title: title,
                cover: cover || "",
                description: description,
                tags: tags,
                chapters: chapters,
                recommend: recommend,
                updateTime: tags["更新时间"]?.[0] || ""
            });
        },

        loadEp: async (comicId, epId) => {
            const html = await this.getHtml(`${this.baseUrl}/${epId}`);
            const m = html.match(/params\s*=\s*'([^']+)'/);
            if (!m) {
                throw "Params not found";
            }
            const data = Convert.decodeBase64(unescapeJsString(m[1]));
            const iv = data.slice(0, 16);
            const ciphertext = data.slice(16);
            const key = Convert.encodeUtf8("5V&RoR%Jf@pJPydF");
            const plain = Convert.decodeUtf8(Convert.decryptAesCbc(ciphertext, key, iv));
            // the decrypted plaintext keeps PKCS7 padding at the end, strip it before parsing
            let json = null;
            const lastByte = plain.charCodeAt(plain.length - 1);
            if (lastByte >= 1 && lastByte <= 16) {
                let ok = true;
                for (let i = plain.length - lastByte; i < plain.length; i++) {
                    if (plain.charCodeAt(i) !== lastByte) {
                        ok = false;
                        break;
                    }
                }
                if (ok) {
                    json = JSON.parse(plain.slice(0, plain.length - lastByte));
                }
            }
            if (json == null) {
                json = JSON.parse(plain);
            }
            let images = (json.chapter_images && json.chapter_images.length > 0)
                ? json.chapter_images
                : (json.chapter_local_images || []);
            const host = (json.images_hosts && json.images_hosts.length > 0)
                ? json.images_hosts[0]
                : (json.host ? `https://${json.host}` : "");
            images = images.map((img) => {
                if (/^https?:\/\//.test(img) || img.startsWith("//")) {
                    return img;
                }
                return host + img;
            });
            return { images: images };
        },

        onImageLoad: (url, comicId, epId) => {
            return {
                headers: {
                    "referer": `${this.baseUrl}/`,
                    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                }
            };
        },

        // 漫画 id 形如 b193MEA3Yj（大写字母 + 数字）
        idMatch: "^(?:https?://[^/]+/)?([A-Za-z0-9]+)(?:[/?#].*)?$",

        // enable tags translate
        enableTagsTranslate: false,
    }
}
