/** @type {import('./_venera_.js')} */

class GuaziManhua extends ComicSource {
    // name of the source
    name = "瓜子漫画"

    // unique id of the source
    key = "guazimanhua"

    version = "1.0.1"

    minAppVersion = "1.4.0"

    // update url
    url = ""

    settings = {
        domains: {
            title: "域名",
            type: "input",
            default: "www.guazimanhua.com"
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
        const link = card.querySelector("a");
        const href = (link && link.attributes["href"]) || "";
        const img = card.querySelector("img");
        const title = card.querySelector("h3 a")?.text
            || card.querySelector("h4")?.text
            || card.querySelector("h3")?.text || "";
        let subTitle = card.querySelector(".meta")?.text
            || card.querySelector(".update-chapter")?.text
            || card.querySelector("p")?.text || "";
        const genre = card.querySelector(".genre");
        if (genre) {
            subTitle = genre.text + (subTitle ? ` · ${subTitle}` : "");
        }
        return new Comic({
            id: href.replace(/^\//, "").replace(/\s+/g, ""),
            title: title.trim(),
            cover: img ? img.attributes["src"] : "",
            subTitle: subTitle.trim()
        });
    }

    parseComicGrid(element, selector) {
        const comics = [];
        for (let card of element.querySelectorAll(selector)) {
            comics.push(this.parseComicCard(card));
        }
        return comics;
    }

    getMaxPage(doc) {
        let max = 1;
        for (let a of doc.querySelectorAll(".pager a")) {
            const href = a.attributes["href"] || "";
            const m = href.match(/[?&]page=(\d+)/);
            if (m) {
                max = Math.max(max, parseInt(m[1]));
            }
        }
        // fallback: parse "第 1 / 631 页" from filter head text
        const head = doc.querySelector(".filter-head p")?.text || "";
        const mm = head.match(/\/(\s*\d+)\s*页/);
        if (mm) {
            max = Math.max(max, parseInt(mm[1]));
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

                // 今日主推 (rank 1-3)
                const picks = this.parseComicGrid(doc, ".today-panel .pick-row");
                if (picks.length > 0) {
                    result["今日主推"] = picks;
                }

                // 今日热门
                const hot = this.parseComicGrid(doc, ".hot-grid .comic-card");
                if (hot.length > 0) {
                    result["今日热门"] = hot;
                }

                // 最近更新 (desktop update cards, fallback to mobile cards)
                let updates = this.parseComicGrid(doc, ".updates .update-card");
                if (updates.length === 0) {
                    updates = this.parseComicGrid(doc, ".mobile-latest-card-section .mobile-comic-card");
                }
                if (updates.length > 0) {
                    result["最近更新"] = updates;
                }

                // 精品推荐
                const boutique = this.parseComicGrid(doc, ".boutique-covers a");
                if (boutique.length > 0) {
                    result["精品推荐"] = boutique;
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
                    "全部", "耽美", "恋爱", "校园", "霸总", "都市", "穿越", "古风", "玄幻", "奇幻",
                    "科幻", "灵异", "动作", "悬疑", "冒险", "搞笑", "热血", "恐怖", "系统", "逆袭",
                    "脑洞", "复仇", "真人", "其它"
                ],
                itemType: "category",
                categoryParams: [
                    "", "41", "9", "29", "5", "42", "8", "23", "25", "31",
                    "22", "21", "54", "11", "30", "15", "13", "14", "148", "97",
                    "55", "61", "17", "27"
                ]
            }
        ],
        enableRankingPage: false,
    }


    /// category comic loading related
    categoryComics = {
        load: async (category, param, options, page) => {
            const opt = (i) => (options[i] || "").split("-")[0] || "";
            const city = opt(0);
            const audience = opt(1);
            const isEnd = opt(2);
            const sort = opt(3);

            const qs = [];
            if (param) {
                qs.push(`cid=${param}`);
            }
            if (city) {
                qs.push(`city=${city}`);
            }
            if (audience) {
                qs.push(`audience=${audience}`);
            }
            if (isEnd) {
                qs.push(`is_end=${isEnd}`);
            }
            if (sort) {
                qs.push(`sort=${sort}`);
            }
            if (page > 1) {
                qs.push(`page=${page}`);
            }
            let url = `${this.baseUrl}/category.php`;
            if (qs.length > 0) {
                url += `?${qs.join("&")}`;
            }

            const doc = new HtmlDocument(await this.getHtml(url));
            return {
                comics: this.parseComicGrid(doc, ".grid .card"),
                maxPage: this.getMaxPage(doc)
            };
        },
        optionList: [
            {
                options: [
                    "-全部",
                    "42-大陆",
                    "43-欧美",
                    "77-港台",
                    "78-日韩",
                    "338-国漫",
                ],
                label: "地区"
            },
            {
                options: [
                    "-全部",
                    "1-男频",
                    "2-女频",
                ],
                label: "受众"
            },
            {
                options: [
                    "-全部",
                    "2-连载中",
                    "1-已完结",
                ],
                label: "进度"
            },
            {
                options: [
                    "-全部",
                    "daily-今日热门",
                    "hits-人气",
                    "update-更新",
                    "score-评分",
                ],
                label: "排序"
            }
        ]
    }

    /// search related
    search = {
        load: async (keyword, options, page) => {
            let url = `${this.baseUrl}/category.php?keyword=${encodeURIComponent(keyword)}`;
            if (page > 1) {
                url += `&page=${page}`;
            }
            const doc = new HtmlDocument(await this.getHtml(url));
            return {
                comics: this.parseComicGrid(doc, ".grid .card"),
                maxPage: this.getMaxPage(doc)
            };
        },
        // enable tags suggestions
        enableTagsSuggestions: false,
    }

    /// single comic related
    comic = {
        loadInfo: async (id) => {
            const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/${id}`));
            const cover = doc.querySelector(".mobile-comic-cover")?.attributes["src"];
            const title = (doc.querySelector(".mobile-comic-title")?.text || "").trim();
            const description = doc.querySelector(".mobile-comic-desc")?.text.trim();
            const meta = doc.querySelector(".mobile-comic-meta")?.text || "";
            const tagsText = doc.querySelector(".mobile-comic-tags")?.text || "";

            const tags = {};
            const status = meta.split(/[·\s]+/).find((s) => s.length > 0) || "";
            if (status) {
                tags["状态"] = [status];
            }
            const genreTags = tagsText.split("/").map((s) => s.trim()).filter((s) => s.length > 0);
            if (genreTags.length > 0) {
                tags["题材"] = genreTags;
            }

            // 站点章节默认按最新在前（第15话→第1话）渲染，先收集再反转成正序，
            // 使应用默认进入第1话，「下一话」按正序递增。
            const chapterList = [];
            const mobileGrid = doc.querySelector(".mobile-chapter-grid");
            if (mobileGrid) {
                for (let a of mobileGrid.querySelectorAll("a")) {
                    chapterList.push([a.attributes["href"].replace(/^\//, ""), a.text.trim()]);
                }
            } else {
                const allGrid = doc.querySelector(".all-chapter-grid");
                if (allGrid) {
                    for (let a of allGrid.querySelectorAll("a")) {
                        chapterList.push([a.attributes["href"].replace(/^\//, ""), a.text.trim()]);
                    }
                }
            }
            const chapters = new Map();
            for (let i = chapterList.length - 1; i >= 0; i--) {
                chapters.set(chapterList[i][0], chapterList[i][1]);
            }

            let latestTitle = "";
            let updateTime = "";
            const latestCard = doc.querySelector(".mobile-comic-latest");
            if (latestCard) {
                latestTitle = latestCard.querySelector(".mobile-latest-card span")?.text || "";
                updateTime = latestCard.querySelector(".mobile-section-head span")?.text || "";
            }
            if (latestTitle) {
                tags["最新章节"] = [latestTitle.trim()];
            }

            const recommend = [];
            for (let art of doc.querySelectorAll(".mobile-rec-grid article")) {
                const link = art.querySelector("a");
                if (!link) {
                    continue;
                }
                recommend.push(new Comic({
                    id: link.attributes["href"].replace(/^\//, ""),
                    title: art.querySelector("h3")?.text,
                    cover: art.querySelector("img")?.attributes["src"],
                    subTitle: art.querySelector("p")?.text
                }));
            }

            return new ComicDetails({
                title: title,
                cover: cover,
                description: description,
                tags: tags,
                chapters: chapters,
                recommend: recommend,
                updateTime: updateTime ? updateTime.replace(/更新/, "").trim() : ""
            });
        },

        loadEp: async (comicId, epId) => {
            const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/${epId}`));
            const images = [];
            for (let img of doc.querySelectorAll(".reading-image")) {
                let src = img.attributes["src"] || "";
                if (!src) {
                    continue;
                }
                if (src.startsWith("//")) {
                    src = "https:" + src;
                } else if (src.startsWith("/")) {
                    src = this.baseUrl + src;
                }
                images.push(src);
            }
            if (images.length === 0) {
                throw "Images not found";
            }
            return { images: images };
        },

        /// 图床 img.guazicdn.com 带防盗链，需站点 Referer
        onImageLoad: (url, comicId, epId) => {
            return {
                headers: {
                    "referer": `${this.baseUrl}/`,
                    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                }
            };
        },

        // 漫画 id 形如 comic.php?id=26470 里的数字
        idMatch: "^(?:https?://[^/]+/comic\\.php\\?id=)?(\\d+)(?:[/?#&].*)?$",

        // enable tags translate
        enableTagsTranslate: false,
    }
}
