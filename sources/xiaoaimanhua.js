/** @type {import('./_venera_.js')} */

/*
 * 小爱漫画 (https://www.xiaoaimanhua.com)  Venera 源
 *
 * 站点与 manhuahao 同族 (cms-2.0.1)：
 *   - 分类 /category/{area|theme|state|order}/.../page/N
 *   - 搜索 /search?keyword=<kw>
 *   - 漫画卡统一为 <li class="cute-card">
 *   - 阅读页内联 var params = '...' (base64 AES-CBC, 单引号)
 *     key = UTF8("5V&RoR%Jf@pJPydF"), iv = base64 前 16 字节, 余下为密文
 *     解密 JSON 含 images_hosts / chapter_images; 图片地址 = images_hosts[0] + "/" + img
 *   - 图片 CDN (s1.gimg.top) 带防盗链, 必须配带 referer (xiaoaimanhua.com) 的请求头
 */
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

class XiaoAiManHua extends ComicSource {
    name = "小爱漫画"

    key = "xiaoaimanhua"

    version = "1.0.1"

    minAppVersion = "1.4.0"

    url = ""

    settings = {
        domains: {
            title: "域名",
            type: "input",
            default: "www.xiaoaimanhua.com"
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

    /// comic card (<li class="cute-card">) parsing related
    parseComicCard(card) {
        const link = card.querySelector("a");
        const id = link.attributes["href"].replace(/^\//, "").replace(/\/$/, "");
        return new Comic({
            id: id,
            title: card.querySelector("h3")?.text,
            cover: card.querySelector(".cute-cover img")?.attributes["src"],
            subTitle: card.querySelector("p")?.text?.replace(/\s+/g, " ").trim()
        });
    }

    parseComicGrid(element, selector) {
        const comics = [];
        for (let card of element.querySelectorAll(selector || "li.cute-card")) {
            comics.push(this.parseComicCard(card));
        }
        return comics;
    }

    getMaxPage(doc) {
        // 分类页无 .pagination class; 分页链接形如 /category/theme/xxx/page/N
        let max = 1;
        for (let a of doc.querySelectorAll("a")) {
            const href = a.attributes["href"] || "";
            const m = href.match(/\/page\/(\d+)/);
            if (m) {
                max = Math.max(max, parseInt(m[1]));
            }
        }
        return max;
    }
/// explore (首页)
    explore = [
        {
            title: "首页",
            type: "singlePageWithMultiPart",
            load: async () => {
                const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/`));
                const result = {};

                // 轮播推荐: section.cute-focus-swiper 内 swiper-slide 的焦点卡
                const hero = [];
                for (let card of doc.querySelectorAll("section.cute-focus-swiper a")) {
                    const img = card.querySelector("img");
                    if (!img) {
                        continue;
                    }
                    hero.push(new Comic({
                        id: card.attributes["href"].replace(/^\//, "").replace(/\/$/, ""),
                        title: card.querySelector("strong")?.text,
                        cover: img.attributes["src"],
                        subTitle: card.querySelector("small")?.text
                    }));
                }
                if (hero.length > 0) {
                    result["轮播推荐"] = hero;
                }

                // 编辑精选: section.storybook-board 的可爱卡片网格
                const board = doc.querySelector("section.storybook-board");
                if (board) {
                    const comics = this.parseComicGrid(board, "li.cute-card");
                    if (comics.length > 0) {
                        result["编辑精选"] = comics;
                    }
                }

                // 本周热门: section.shelf-section .story-list article > a[href]>img+div(h3+p+span)
                const shelf = doc.querySelector("section.shelf-section");
                if (shelf) {
                    const comics = [];
                    for (let a of shelf.querySelectorAll(".story-list article a")) {
                        const img = a.querySelector("img");
                        if (!img) {
                            continue;
                        }
                        comics.push(new Comic({
                            id: a.attributes["href"].replace(/^\//, "").replace(/\/$/, ""),
                            title: a.querySelector("h3")?.text,
                            cover: img.attributes["src"],
                            subTitle: a.querySelector("span")?.text
                        }));
                    }
                    if (comics.length > 0) {
                        result["本周热门"] = comics;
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
                    "全部", "玄幻", "搞笑", "格斗", "热血", "古风", "冒险", "悬疑", "都市", "恋爱",
                    "复仇", "科幻", "魔幻", "穿越", "奇幻", "战斗", "生活", "少女", "百合", "全彩",
                    "校园", "爱情", "橘味", "剧情", "推理", "大女主", "腹黑", "惊悚", "治愈", "逆袭",
                    "总裁", "日常", "动作", "恐怖", "重生", "后宫", "女仆", "纯情", "霸总", "非现代",
                    "纯爱", "少男", "新作", "萌系", "游戏", "偶像", "青春", "浪漫"
                ],
                itemType: "category",
                categoryParams: [
                    "", "xuanhuan", "gaoxiao", "gedou", "rexue", "gufeng", "maoxian", "xuanyi", "dushi", "lianai",
                    "fuchou", "kehuan", "mohuan", "chuanyue", "qihuan", "zhandou", "shenghuo", "shaonv", "baihe", "quancai",
                    "xiaoyuan", "aiqing", "juwei", "juqing", "tuili", "danvzhu", "fuhei", "jingsong", "zhiyu", "nixi",
                    "zongcai", "richang", "dongzuo", "kongbu", "zhongsheng", "hougong", "nvpu", "chunqing", "bazong", "feixiandai",
                    "chunai", "shaonan", "xinzuo", "mengxi", "youxi", "ouxiang", "qingchun", "langman"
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
                comics: this.parseComicGrid(doc, "li.cute-card"),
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

    /// search related (站点实际使用 q 参数; keyword 参数会忽略关键词, 恒返回猜你喜欢列表)
    search = {
        load: async (keyword, options, page) => {
            const url = `${this.baseUrl}/search?q=${encodeURIComponent(keyword)}${page > 1 ? `&page=${page}` : ""}`;
            const doc = new HtmlDocument(await this.getHtml(url));
            let maxPage = 1;
            for (let a of doc.querySelectorAll("a")) {
                const href = a.attributes["href"] || "";
                const m = href.match(/[?&]page=(\d+)/);
                if (m) {
                    maxPage = Math.max(maxPage, parseInt(m[1]));
                }
            }
            return {
                comics: this.parseComicGrid(doc, "li.cute-card"),
                maxPage: maxPage
            };
        }
    }


    /// single comic related
    comic = {
        loadInfo: async (id) => {
            const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/${id}`));
            const cover = doc.querySelector("figure.comic-cover-panel img")?.attributes["src"];
            const title = doc.querySelector("article h1")?.text?.trim();
            const description = doc.querySelector("p.line-clamp-4")?.text?.trim();

            const tags = {};
            for (let row of doc.querySelectorAll(".flex-grow .grid p")) {
                const strong = row.querySelector("strong");
                if (!strong) {
                    continue;
                }
                const dt = strong.text.replace(/[：:\s]+/g, "");
                const tagsAs = row.querySelectorAll("a");
                if (tagsAs.length > 0) {
                    tags[dt] = tagsAs.map((a) => a.text);
                } else {
                    const value = row.text.replace(strong.text, "").replace(/\s+/g, "").trim();
                    if (value.length > 0) {
                        tags[dt] = [value];
                    }
                }
            }

            // 章节列表: 多数漫画在 <ul id="chapter-grid"> 内有完整章节, 个别漫画(如成人向/登录可见)
            // 只在「最新章节」区块列出. 优先解析 chapter-grid, 否则退化到全部章节链接.
            const chapters = new Map();
            for (let u of doc.querySelectorAll("ul")) {
                if (u.attributes["id"] !== "chapter-grid") {
                    continue;
                }
                for (let a of u.querySelectorAll("a")) {
                    const href = a.attributes["href"] || "";
                    if (href.length > 0) {
                        chapters.set(href.replace(/^\//, ""), a.text?.trim());
                    }
                }
            }
            if (chapters.size === 0) {
                for (let a of doc.querySelectorAll("a.comic-chapter-link")) {
                    const href = a.attributes["href"] || "";
                    if (href.length > 0) {
                        chapters.set(href.replace(/^\//, ""), a.text?.trim());
                    }
                }
            }

            const recommend = this.parseComicGrid(doc, "li.cute-card");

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
            let host = (json.images_hosts && json.images_hosts.length > 0)
                ? json.images_hosts[0].replace(/\/+$/, "")
                : (json.host ? `https://${json.host}` : "");
            images = images.map((img) => {
                if (/^https?:\/\//.test(img)) {
                    return img;
                }
                return `${host}/${img}`;
            });
            return { images: images };
        },

        // 图片 CDN 防盗链: 请求必须带 referer, 否则 403
        onImageLoad: (url, comicId, epId) => {
            return {
                headers: {
                    "referer": `${this.baseUrl}/`,
                    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                }
            };
        },

        // 漫画 id 为纯数字
        idMatch: "^(?:https?://(?:www\\.)?xiaoaimanhua\\.com/)?(\\d+)(?:[/?#].*)?$",

        // enable tags translate
        enableTagsTranslate: false,
    }
}