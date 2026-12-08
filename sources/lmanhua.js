/** @type {import('./_venera_.js')} */

/*
 * 来漫画 (https://lmanhua.com)  Venera 源
 *
 * 站点基于 WordPress (ReadNovel 主题) + 帝国CMS 搜索：
 *   - 分类/榜单: /manga1..5 (地区) /popular 热门 /latest 更新 /release 入库 /completed 完本
 *     列表分页形如 /manga1/pageN.html (N=页码-1, 即第1页=/manga1)
 *   - 搜索: /e/search/index.php?keyboard=<kw>&searchget=1&show=title,writer,byr
 *     返回 302 → /e/search/?... → /e/search/result/?searchid=NN
 *   - 漫画卡统一为 div.home-truyendecu
 *   - 详情页: 完整章节列表在 div.light-off-list ul.list-chapter;
 *     大漫画(如海贼王)章节列表按 ?p=N 分页, 每页约50章, 需合并
 *   - 阅读页: <img class="comic_img lazy" data-original="...">  图床 img.guazicdn.com
 */
class LMHua extends ComicSource {
    name = "来漫画"

    key = "lmanhua"

    version = "1.0.1"

    minAppVersion = "1.4.0"

    url = ""

    settings = {
        domains: {
            title: "域名",
            type: "input",
            default: "lmanhua.com"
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

    /// comic card (<div class="home-truyendecu">) parsing related
    parseComicCard(card) {
        const link = card.querySelector(".each_truyen a") || card.querySelector("a");
        const h3 = card.querySelector(".caption h3");
        const img = card.querySelector(".each_truyen img");
        const statusLink = card.querySelector(".caption .chi-tiet.tt-status");
        return new Comic({
            id: (link.attributes["href"] || "").replace(/^\//, "").replace(/\/$/, ""),
            title: (h3?.text || link.attributes["title"] || "").trim(),
            cover: img ? img.attributes["src"] : "",
            subTitle: (statusLink?.text || "").replace(/\s+/g, "").trim()
        });
    }

    parseComicGrid(element, selector) {
        const comics = [];
        for (let card of element.querySelectorAll(selector || "div.home-truyendecu")) {
            comics.push(this.parseComicCard(card));
        }
        return comics;
    }

    getMaxPage(doc) {
        // 列表分页链接: /manga1/pageN.html (N=页码-1), 共 max+N+1 页
        let max = 0;
        for (let a of doc.querySelectorAll("a")) {
            const href = a.attributes["href"] || "";
            const m = href.match(/\/page(\d+)\.html/);
            if (m) {
                max = Math.max(max, parseInt(m[1]));
            }
        }
        return max + 1;
    }
/// explore (首页)
    explore = [
        {
            title: "首页",
            type: "singlePageWithMultiPart",
            load: async () => {
                const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/`));
                const result = {};

                // 轮播推荐: section.de-cu 中的大图卡
                const hero = [];
                for (let card of doc.querySelectorAll(".de-cu div.normal-image1")) {
                    const link = card.querySelector("a");
                    if (!link) {
                        continue;
                    }
                    const img = card.querySelector("img");
                    hero.push(new Comic({
                        id: (link.attributes["href"] || "").replace(/^\//, "").replace(/\/$/, ""),
                        title: card.querySelector("h3")?.text || link.attributes["title"] || "",
                        cover: img ? img.attributes["src"] : "",
                        subTitle: (card.querySelector(".chuyen-muc")?.text || "").trim()
                    }));
                }
                if (hero.length > 0) {
                    result["推荐"] = hero;
                }

                // 最新漫画更新 (仅标题+最新话, 无封面)
                const updates = [];
                for (let li of doc.querySelectorAll("li.truyenhot_li_customcol")) {
                    const link = li.querySelector("h3 a");
                    if (!link) {
                        continue;
                    }
                    updates.push(new Comic({
                        id: (link.attributes["href"] || "").replace(/^\//, "").replace(/\/$/, ""),
                        title: (li.querySelector("h3")?.text || link.attributes["title"] || "").trim(),
                        subTitle: (li.querySelector(".update_chap a")?.text || "").trim(),
                        cover: ""
                    }));
                }
                if (updates.length > 0) {
                    result["最新漫画更新"] = updates;
                }

                // 最新入库 (标题列表)
                const fresh = [];
                for (let a of doc.querySelectorAll("div.index-cate a")) {
                    const href = a.attributes["href"] || "";
                    if (href.length === 0) {
                        continue;
                    }
                    fresh.push(new Comic({
                        id: href.replace(/^\//, "").replace(/\/$/, ""),
                        title: a.attributes["title"] || a.text,
                        cover: ""
                    }));
                }
                if (fresh.length > 0) {
                    result["最新入库"] = fresh;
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
                name: "分类",
                type: "fixed",
                categories: [
                    "热门排行", "最新更新", "最新入库", "完本漫画",
                    "国漫漫画", "韩国漫画", "日本漫画", "欧美漫画", "港台漫画"
                ],
                itemType: "category",
                categoryParams: [
                    "popular", "latest", "release", "completed",
                    "manga1", "manga2", "manga3", "manga4", "manga5"
                ]
            }
        ],
        enableRankingPage: false,
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const cat = param || "manga1";
            // 榜单页仅有1页, 分类页 manga1..5 有分页
            const single = ["popular", "latest", "release", "completed"].includes(cat);
            let url = `${this.baseUrl}/${cat}`;
            if (page > 1 && !single) {
                url += `/page${page - 1}.html`;
            } else if (single && page > 1) {
                url = `${this.baseUrl}/${cat}/`;
            }
            const doc = new HtmlDocument(await this.getHtml(url));
            return {
                comics: this.parseComicGrid(doc),
                maxPage: single ? 1 : this.getMaxPage(doc)
            };
        }
    }

    /// search related (帝国CMS, 302 链到 result/?searchid=NN, 由 Network 自动跟随)
    search = {
        load: async (keyword, options, page) => {
            const url = `${this.baseUrl}/e/search/index.php`
                + `?keyboard=${encodeURIComponent(keyword)}`
                + `&searchget=1&show=title,writer,byr`;
            const doc = new HtmlDocument(await this.getHtml(url));
            return {
                comics: this.parseComicGrid(doc),
                maxPage: 1
            };
        }
    }

    /// single comic related
    comic = {
        loadInfo: async (id) => {
            const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/${id}/`));

            const title = doc.querySelector("h2.single_title")?.text?.trim()
                || doc.querySelector("h3.title")?.text?.trim()
                || doc.querySelector("h1 a")?.text?.trim() || "";
            const cover = doc.querySelector(".book img")?.attributes["src"] || "";
            const description = (doc.querySelector(".desc-text")?.text || "").replace(/漫画介绍/, "").trim();

            const tags = {};
            const infoLinks = doc.querySelectorAll(".info-chitiet a");
            if (infoLinks[0]) {
                tags["作者"] = [infoLinks[0].text.trim()];
            }
            if (infoLinks[1]) {
                tags["分类"] = [infoLinks[1].text.trim()];
            }
            const statusText = (doc.querySelector(".info-chitiet .text-primary")?.text || "").trim();
            let updateTime = "";
            if (statusText) {
                const s = statusText.split(/\s+/);
                tags["状态"] = [s[0]];
                updateTime = s.slice(1).join(" ");
            }

            // 完整章节列表: div.light-off-list ul.list-chapter (大漫画分页 ?p=N 需合并)
            const chapters = new Map();
            const collect = (list) => {
                if (!list) {
                    return;
                }
                for (let a of list.querySelectorAll("a")) {
                    const href = a.attributes["href"] || "";
                    if (!/chapter\d+\.html/.test(href)) {
                        continue;
                    }
                    chapters.set(href.replace(/^\//, ""), a.text?.trim() || a.attributes["title"] || "");
                }
            };

            let maxPage = 1;
            const fullList = doc.querySelector("div.light-off-list ul.list-chapter");
            collect(fullList);
            if (fullList) {
                // 检测章节分页
                for (let a of doc.querySelectorAll("div.light-off-list ul.pagination a")) {
                    const m = (a.attributes["href"] || "").match(/[?&]p=(\d+)/);
                    if (m) {
                        maxPage = Math.max(maxPage, parseInt(m[1]));
                    }
                }
            } else {
                // 无完整列表区块(小漫画/未发布完整章节), 回退到全页章节链接
                for (let a of doc.querySelectorAll("ul.list-chapter a")) {
                    const href = a.attributes["href"] || "";
                    if (!/chapter\d+\.html/.test(href)) {
                        continue;
                    }
                    chapters.set(href.replace(/^\//, ""), a.text?.trim() || a.attributes["title"] || "");
                }
            }

            if (maxPage > 1) {
                const cap = Math.min(maxPage, 60);
                for (let p = 2; p <= cap; p++) {
                    const pageDoc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/${id}/?p=${p}`));
                    const sub = pageDoc.querySelector("div.light-off-list ul.list-chapter");
                    collect(sub || pageDoc);
                }
            }

            const recommend = this.parseComicGrid(doc);

            return new ComicDetails({
                title: title,
                cover: cover,
                description: description,
                tags: tags,
                chapters: chapters,
                recommend: recommend,
                updateTime: updateTime
            });
        },

        loadEp: async (comicId, epId) => {
            const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/${epId}`));
            const images = [];
            for (let img of doc.querySelectorAll("img.comic_img")) {
                let src = img.attributes["data-original"] || img.attributes["src"] || "";
                if (!src) {
                    continue;
                }
                if (src.startsWith("//")) {
                    src = "https:" + src;
                }
                if (/^https?:\/\//.test(src)) {
                    images.push(src);
                }
            }
            if (images.length === 0) {
                throw "Images not found";
            }
            return { images: images };
        },

        // 图床无防盗链, 仍带上站内 referer 防站点调整
        onImageLoad: (url, comicId, epId) => {
            return {
                headers: {
                    "referer": `${this.baseUrl}/`,
                    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                }
            };
        },

        // 漫画 id 形如 novel25959（novel 前缀 + 数字）
        idMatch: "^(?:https?://(?:www\\.)?lmanhua\\.com/)?([A-Za-z0-9_-]+)(?:[/?#].*)?$",

        // enable tags translate
        enableTagsTranslate: false,
    }
}