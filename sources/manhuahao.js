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

class ManHuaHao extends ComicSource {
    // name of the source
    name = "漫画号"

    // unique id of the source
    key = "manhuahao"

    version = "1.0.1"

    minAppVersion = "1.4.0"

    // update url
    url = ""

    settings = {
        domains: {
            title: "域名",
            type: "input",
            default: "www.manhuahao.com"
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
    parseComicCard(card) {
        const coverLink = card.querySelector(".comic-cover");
        const id = coverLink.attributes["href"].replace(/^\//, "").replace(/\/$/, "");
        return new Comic({
            id: id,
            title: card.querySelector("h3 a").text,
            cover: coverLink.querySelector("img").attributes["src"],
            subTitle: card.querySelector("p")?.text
        });
    }

    parseComicGrid(element, selector) {
        const comics = [];
        for (let card of element.querySelectorAll(selector || "article.comic-card")) {
            comics.push(this.parseComicCard(card));
        }
        return comics;
    }

    getMaxPage(doc) {
        let max = 1;
        for (let a of doc.querySelectorAll(".pagination a")) {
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
            title: "首页",
            type: "singlePageWithMultiPart",
            load: async () => {
                const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/`));
                const result = {};

                // carousel recommendation
                const hero = [];
                for (let slide of doc.querySelectorAll(".home-hero .hero-slide")) {
                    const id = slide.attributes["href"].replace(/^\//, "").replace(/\/$/, "");
                    const img = slide.querySelector("img");
                    hero.push(new Comic({
                        id: id,
                        title: slide.querySelector("strong")?.text,
                        cover: img.attributes["src"],
                        subTitle: slide.querySelector("em")?.text
                    }));
                }
                if (hero.length > 0) {
                    result["轮播推荐"] = hero;
                }

                // section blocks: 最近更新 / 编辑推荐 / 最新上架
                for (let block of doc.querySelectorAll(".section-block")) {
                    const title = block.querySelector(".section-head h2")?.text.trim() || "推荐";
                    if (result[title]) {
                        continue;
                    }
                    const comics = this.parseComicGrid(block, ".comic-card");
                    if (comics.length > 0) {
                        result[title] = comics;
                    }
                }
                return result;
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
                    "全部", "武侠", "穿越", "扮猪吃虎", "战斗", "冒险", "求生", "网游", "搞笑", "热血",
                    "古装", "同人", "奇幻", "傲娇", "病娇", "偏执", "腹黑", "穿书", "相爱相杀", "甜宠",
                    "逗比", "阳光", "温柔", "喜剧", "推理", "剧情", "纯爱", "古风", "灵异", "玄幻",
                    "神话", "恋爱", "都市脑洞", "校园", "轻举", "无敌", "惊悚", "青春", "日常", "投稿",
                    "东方", "道士", "猎奇", "修真", "爱情", "彩虹", "长条", "都市"
                ],
                itemType: "category",
                categoryParams: [
                    "", "wuxia", "chuanyue", "banzhuchihu", "zhandou", "maoxian", "qiusheng", "wangyou", "gaoxiao", "rexue",
                    "guzhuang", "tongren", "qihuan", "aojiao", "bingjiao", "pianzhi", "fuhei", "chuanshu", "xiangaixiangsha", "tianchong",
                    "doubi", "yangguang", "wenrou", "xiju", "tuili", "juqing", "chunai", "gufeng", "lingyi", "xuanhuan",
                    "shenhua", "lianai", "dushinaodong", "xiaoyuan", "qingju", "wudi", "jingsong", "qingchun", "richang", "tougao",
                    "dongfang", "daoshi", "lieqi", "xiuzhen", "aiqing", "caihong", "changtiao", "dushi"
                ]
            }
        ],
        enableRankingPage: false,
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const opt = (i, fallback) => (options[i] || "").split("-")[0] || fallback;
            const area = opt(0, "");
            const state = opt(1, "");
            const order = opt(2, "views");
            const segments = [];
            if (area) {
                segments.push(`area/${area}`);
            }
            if (param) {
                segments.push(`theme/${param}`);
            }
            if (state) {
                segments.push(`state/${state}`);
            }
            segments.push(`order/${order}`);
            let url = `${this.baseUrl}/category/${segments.join("/")}`;
            if (page > 1) {
                url += `/page/${page}`;
            }
            const doc = new HtmlDocument(await this.getHtml(url));
            return {
                comics: this.parseComicGrid(doc, ".comic-card"),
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
            },
            {
                options: [
                    "-全部",
                    "lianzai-连载",
                    "wanjie-完结",
                ],
                label: "进度"
            },
            {
                options: [
                    "views-热门人气",
                    "update-更新时间",
                ],
                label: "排序"
            }
        ]
    }

    /// search related
    search = {
        load: async (keyword, options, page) => {
            const url = `${this.baseUrl}/search?q=${encodeURIComponent(keyword)}${page > 1 ? `&page=${page}` : ""}`;
            const doc = new HtmlDocument(await this.getHtml(url));
            let maxPage = 1;
            for (let a of doc.querySelectorAll(".pagination a")) {
                const href = a.attributes["href"] || "";
                const m = href.match(/page=(\d+)/);
                if (m) {
                    maxPage = Math.max(maxPage, parseInt(m[1]));
                }
            }
            return {
                comics: this.parseComicGrid(doc, ".comic-card"),
                maxPage: maxPage
            };
        }
    }


    /// single comic related
    comic = {
        loadInfo: async (id) => {
            const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/${id}`));
            const cover = doc.querySelector(".detail-cover img")?.attributes["src"];
            const title = doc.querySelector(".detail-info h1")?.text;
            const description = doc.querySelector(".comic-content")?.text.trim();

            const tags = {};
            for (let row of doc.querySelectorAll(".detail-info dl div")) {
                const dt = row.querySelector("dt")?.text;
                const dd = row.querySelector("dd");
                if (!dt || !dd) {
                    continue;
                }
                if (dt === "题材") {
                    tags["题材"] = [];
                    for (let a of dd.querySelectorAll("a")) {
                        tags["题材"].push(a.text);
                    }
                } else {
                    const value = dd.text.trim();
                    if (value.length > 0) {
                        tags[dt] = [value];
                    }
                }
            }

            const chapters = new Map();
            for (let a of doc.querySelectorAll(".chapter-grid a")) {
                chapters.set(a.attributes["href"].replace(/^\//, ""), a.text);
            }

            const recommend = this.parseComicGrid(doc, ".section-block .comic-grid .comic-card");

            return new ComicDetails({
                title: title,
                cover: cover,
                description: description,
                tags: tags,
                chapters: chapters,
                recommend: recommend,
                updateTime: tags["更新时间"]?.[0]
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
            const host = json.host ? `https://${json.host}` : "";
            images = images.map((img) => {
                if (/^https?:\/\//.test(img) || img.startsWith("//")) {
                    return img;
                }
                return host + img;
            });
            return { images: images };
        },

        /// 图床 (shimolife.com 等) 带防盗链，必须带站点 Referer
        onImageLoad: (url, comicId, epId) => {
            return {
                headers: {
                    "referer": `${this.baseUrl}/`,
                    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                }
            };
        },

        // 漫画 id 形如 kunshouzhiran-3MpNl（slug）
        idMatch: "^(?:https?://(?:www\\.)?manhuahao\\.com/)?([A-Za-z0-9]+-[A-Za-z0-9]+)(?:[/?#].*)?$",

        // enable tags translate
        enableTagsTranslate: false,
    }
}
