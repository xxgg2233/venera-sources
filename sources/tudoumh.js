/** @type {import('./_venera_.js')} */

/*
 * 土豆漫画 (https://www.tudoumh.com/) comic source for Venera.
 *
 * 站点结构（2026-10 实测）：
 *  - 列表卡片: <a href="/ID" title="标题" class="block dark:bg-gray-800 transition">
 *      <img src="https://img.tudoumh.com/cover/ID.webp"> <h3>标题</h3>
 *      <p>更新至: <span>第X话</span> / 待更新</p>
 *  - 首页区块(h2): 人气推荐 / 排行榜(swiper) / 编辑推荐 / 上升最快 / 最近更新
 *  - 分类: /category[/theme/x][/area/x][/state/x][/order/views|update][/page/N]
 *      分页 nav: <a href=".../page/N">，当前页无 href；默认 order=views
 *  - 搜索: /search?q=关键字[&page=N]，无结果返回"温馨提示/未找到相关漫画"页
 *  - 详情: <h1>标题</h1>，meta 区 <strong>作者/题材/状态/最新话/更新时间</strong>，
 *      简介为 line-clamp-4 的 <p>；章节目录 #chapter-grid 正序完整；猜你喜欢=推荐
 *  - 阅读: 页面内联 `params = '<base64>'`，前 16 字节为 IV，
 *      AES-128-CBC 解密，密钥 "5V&RoR%Jf@pJPydF"（来自 cms.min.js 混淆串实测提取）。
 *      JSON: chapter_images[]（可能是相对路径）/ images_hosts[0] / images_base64
 *      （图片无 Referer 限制，s1/s2.bzcdn.net 可直连）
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

class TudouMH extends ComicSource {
    name = "土豆漫画"
    key = "tudoumh"
    version = "1.0.1"
    minAppVersion = "1.4.0"
    url = ""

    settings = {
        domains: {
            title: "域名",
            type: "input",
            default: "www.tudoumh.com"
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

    /// 列表卡片解析（正则，兼容带 title 属性的 <a>）
    parseListCards(html, from) {
        const comics = [];
        const seen = {};
        const re = /<a\s+href="\/([A-Za-z0-9]+)"\s+title="([^"]*)"\s+class="block[^"]*transition">([\s\S]*?)<\/a>/g;
        let m;
        while ((m = re.exec(html)) !== null) {
            const id = m[1];
            if (!id || seen[id]) continue;
            seen[id] = true;
            const block = m[3] || "";
            let title = this.decodeEntities(m[2]);
            const h3 = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
            if (h3) title = this.decodeEntities(h3[1].replace(/<[^>]+>/g, ""));
            const img = block.match(/<img[^>]*\ssrc="([^"]+)"/);
            let subTitle = "";
            const p = block.match(/<p[^>]*>([\s\S]*?)<\/p>/);
            if (p) {
                subTitle = this.decodeEntities(p[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
            }
            comics.push(new Comic({
                id: id,
                title: title,
                cover: img ? img[1] : "",
                subTitle: subTitle
            }));
        }
        return comics;
    }

    /// hero 大卡（class="block h-full ..."，无 transition）
    parseHeroCards(html) {
        const comics = [];
        const re = /<a\s+href="\/([A-Za-z0-9]+)"\s+title="([^"]*)"\s+class="block h-full[^"]*">\s*<img\s+src="([^"]+)"/g;
        let m;
        while ((m = re.exec(html)) !== null) {
            comics.push(new Comic({
                id: m[1],
                title: this.decodeEntities(m[2]),
                cover: m[3],
                subTitle: ""
            }));
        }
        return comics;
    }

    /// 分页最大页码（nav 内 page/N 链接 + 当前页红块数字）
    getMaxPage(html) {
        let max = 1;
        let m;
        const re = /\/page\/(\d+)/g;
        while ((m = re.exec(html)) !== null) {
            const n = parseInt(m[1]);
            if (n > max) max = n;
        }
        const re2 = /page=(\d+)/g;
        while ((m = re2.exec(html)) !== null) {
            const n = parseInt(m[1]);
            if (n > max) max = n;
        }
        // 当前页（无 href 的红块）也可能大于链接最大值
        const cur = html.match(/<a class="px-3 py-1 rounded bg-red-500 text-white">(\d+)<\/a>/);
        if (cur) {
            const n = parseInt(cur[1]);
            if (n > max) max = n;
        }
        return max;
    }

    /// explore related
    explore = [
        {
            title: "首页",
            type: "singlePageWithMultiPart",
            load: async () => {
                const html = await this.getHtml(`${this.baseUrl}/`);
                const result = {};

                const hero = this.parseHeroCards(html);
                if (hero.length > 0) result["今日推荐"] = hero;

                // 按 h2 标题切块
                const parts = html.split(/<h2[^>]*>/);
                for (let i = 1; i < parts.length; i++) {
                    const rawTitle = parts[i].slice(0, 60).split("</h2>")[0];
                    const title = this.decodeEntities(rawTitle.replace(/<[^>]+>/g, ""));
                    const sec = parts[i];
                    if (title === "排行榜") {
                        // 排行榜区块：首条大卡 + <ol> 编号列表
                        const top = sec.match(/<a\s+href="\/([A-Za-z0-9]+)"\s+title="([^"]*)"\s+class="flex items-center gap-3">\s*<img\s+src="([^"]+)"/);
                        const list = [];
                        if (top) {
                            list.push(new Comic({ id: top[1], title: this.decodeEntities(top[2]), cover: top[3], subTitle: "" }));
                        }
                        const re = /<a\s+href="\/([A-Za-z0-9]+)"\s+class="truncate[^"]*">([^<]*)</g;
                        let m;
                        const seen = {};
                        while ((m = re.exec(sec)) !== null) {
                            if (!m[1] || seen[m[1]]) continue;
                            seen[m[1]] = true;
                            list.push(new Comic({ id: m[1], title: this.decodeEntities(m[2]), cover: "", subTitle: "" }));
                        }
                        if (list.length > 0) result["排行榜"] = list;
                        continue;
                    }
                    if (title === "上升最快") {
                        // 左侧大卡 + 右侧 flex 横排卡
                        const list = [];
                        const reBig = /<a\s+href="\/([A-Za-z0-9]+)"\s+title="([^"]*)"\s+class="relative pb-1">\s*<img\s+src="([^"]+)"/;
                        const big = sec.match(reBig);
                        if (big) {
                            list.push(new Comic({ id: big[1], title: this.decodeEntities(big[2]), cover: big[3], subTitle: "" }));
                        }
                        const re = /<a\s+href="\/([A-Za-z0-9]+)"\s+title="([^"]*)"\s+class="flex space-x-3[^"]*">\s*<img\s+src="([^"]+)"/g;
                        let m;
                        const seen = {};
                        while ((m = re.exec(sec)) !== null) {
                            if (!m[1] || seen[m[1]]) continue;
                            seen[m[1]] = true;
                            list.push(new Comic({ id: m[1], title: this.decodeEntities(m[2]), cover: m[3], subTitle: "" }));
                        }
                        if (list.length > 0) result["上升最快"] = list;
                        continue;
                    }
                    const cards = this.parseListCards(sec);
                    if (cards.length > 0 && title) {
                        result[title] = cards;
                    }
                }
                return result;
            }
        },
        {
            title: "最近更新",
            type: "multiPageComicList",
            load: async (page) => {
                const html = await this.getHtml(`${this.baseUrl}/update`);
                return {
                    comics: this.parseListCards(html),
                    maxPage: 1
                };
            }
        },
        {
            title: "排行榜",
            type: "multiPageComicList",
            load: async (page) => {
                const html = await this.getHtml(`${this.baseUrl}/ranking`);
                return {
                    comics: this.parseListCards(html),
                    maxPage: 1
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
                    "全部", "冒险", "科幻", "纯爱", "搞笑", "奇幻", "日常", "格斗", "恋爱", "悬疑",
                    "总裁", "战争", "热血", "都市", "剧情", "后宫", "穿越", "玄幻", "武侠", "运动",
                    "怪谈", "历史", "美少女", "同人", "古风", "推理", "大女主", "漫改", "宫斗", "异能",
                    "韩漫", "偶像", "少年", "治愈", "生活", "职场", "神鬼", "西幻", "舰娘", "萌系",
                    "节操", "机战", "现代", "竞技", "青春", "神魔", "少女", "幻想", "虐心", "感动", "动作"
                ],
                itemType: "category",
                categoryParams: [
                    "", "maoxian", "kehuan", "chunai", "gaoxiao", "qihuan", "richang", "gedou", "lianai", "xuanyi",
                    "zongcai", "zhanzheng", "rexue", "dushi", "juqing", "hougong", "chuanyue", "xuanhuan", "wuxia", "yundong",
                    "guaitan", "lishi", "meishaonv", "tongren", "gufeng", "tuili", "danvzhu", "mangai", "gongdou", "yineng",
                    "hanman", "ouxiang", "shaonian", "zhiyu", "shenghuo", "zhichang", "shengui", "xihuan", "jianniang", "mengxi",
                    "jiecao", "jizhan", "xiandai", "jingji", "qingchun", "shenmo", "shaonv", "huanxiang", "nuexin", "gandong", "dongzuo"
                ]
            }
        ],
        enableRankingPage: false,
    }

    /// category comic loading related
    categoryComics = {
        load: async (category, param, options, page) => {
            const opt = (i) => (options[i] || "").split("-")[0] || "";
            const area = opt(0);
            const state = opt(1);
            const order = opt(2) || "views";

            const segments = [];
            if (param) segments.push(`theme/${param}`);
            if (area) segments.push(`area/${area}`);
            if (state) segments.push(`state/${state}`);
            segments.push(`order/${order}`);
            let url = `${this.baseUrl}/category/${segments.join("/")}`;
            if (page > 1) {
                url += `/page/${page}`;
            }
            let html;
            try {
                html = await this.getHtml(url);
            } catch (e) {
                // 站点对无效筛选组合返回 500：按空页处理
                return { comics: [], maxPage: page };
            }
            // 空结果返回 0 卡片，也按空列表处理
            const cards = this.parseListCards(html);
            return {
                comics: cards,
                maxPage: cards.length === 0 ? page : this.getMaxPage(html)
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
            let url = `${this.baseUrl}/search?q=${encodeURIComponent(keyword)}`;
            if (page > 1) {
                url += `&page=${page}`;
            }
            const html = await this.getHtml(url);
            // 无结果时站点返回"温馨提示/未找到相关漫画"页，无卡片
            const cards = this.parseListCards(html);
            return {
                comics: cards,
                maxPage: cards.length === 0 ? page : this.getMaxPage(html)
            };
        },
        enableTagsSuggestions: false,
    }

    /// single comic related
    comic = {
        loadInfo: async (id) => {
            const html = await this.getHtml(`${this.baseUrl}/${id}`);
            if (html.includes("未找到相关漫画")) {
                throw "Comic not found";
            }

            let title = "";
            const h1 = html.match(/<h1 class="text-3xl[^>]*>([\s\S]*?)<\/h1>/);
            if (h1) title = this.decodeEntities(h1[1].replace(/<[^>]+>/g, ""));

            // 封面：figure 内第一张 img
            let cover = "";
            const fig = html.match(/<figure[^>]*>[\s\S]*?<img[^>]*\ssrc="([^"]+)"/);
            if (fig) cover = fig[1];

            // meta 行：作者 / 题材 / 状态 / 最新话 / 更新时间
            const tags = {};
            const metaBlock = html.match(/<div class="grid grid-cols-3[\s\S]*?<\/div>\s*<\/div>/);
            if (metaBlock) {
                const mb = metaBlock[0];
                const rows = [...mb.matchAll(/<p>\s*<strong>([^<]*)<\/strong>\s*([\s\S]*?)<\/p>/g)];
                for (const row of rows) {
                    const label = this.decodeEntities(row[1]).replace(/[:：]\s*$/, "");
                    const valueHtml = row[2];
                    if (label === "题材") {
                        const themes = [...valueHtml.matchAll(/<a[^>]*>([^<]*)<\/a>/g)]
                            .map((a) => this.decodeEntities(a[1]))
                            .filter((s) => s.length > 0);
                        if (themes.length > 0) tags["题材"] = themes;
                    } else {
                        const value = this.decodeEntities(valueHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
                        if (value) tags[label] = [value];
                    }
                }
            }

            // 简介（line-clamp-4 的 <p>，位于 meta 之后）
            let description = "";
            const descM = html.match(/line-clamp-4[^>]*>([\s\S]*?)<\/p>/);
            if (descM) description = this.decodeEntities(descM[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " "));

            // 章节：#chapter-grid 内正序完整列表
            const chapters = new Map();
            const grid = html.match(/id="chapter-grid"([\s\S]*?)<\/section>/);
            if (grid) {
                const re = /<a\s+href="\/([A-Za-z0-9]+\/[A-Za-z0-9]+)\.html"[^>]*>\s*([\s\S]*?)<\/a>/g;
                let m;
                while ((m = re.exec(grid[1])) !== null) {
                    const name = this.decodeEntities(m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " "));
                    if (m[1] && name) {
                        chapters.set(m[1], name);
                    }
                }
            }
            // 无 chapter-grid（待更新）时退回"最新章节"区块
            if (chapters.size === 0) {
                const latest = html.match(/最新章节<\/h2>[\s\S]*?<\/section>/);
                if (latest) {
                    const re = /<a\s+href="\/([A-Za-z0-9]+\/[A-Za-z0-9]+)\.html"[^>]*>\s*([\s\S]*?)<\/a>/g;
                    let m;
                    while ((m = re.exec(latest[0])) !== null) {
                        const name = this.decodeEntities(m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " "));
                        if (m[1] && name) chapters.set(m[1], name);
                    }
                }
            }

            // 猜你喜欢
            const recommend = [];
            const rec = html.match(/猜你喜欢<\/h2>([\s\S]*?)<\/section>/);
            if (rec) {
                const cards = this.parseListCards(rec[1]);
                for (const c of cards) recommend.push(c);
            }

            return new ComicDetails({
                title: title,
                cover: cover,
                description: description,
                tags: tags,
                chapters: chapters,
                recommend: recommend,
                updateTime: (tags["更新时间"] && tags["更新时间"][0]) || ""
            });
        },

        loadEp: async (comicId, epId) => {
            let ep = String(epId || "");
            if (!ep.endsWith(".html")) ep += ".html";
            const html = await this.getHtml(`${this.baseUrl}/${ep}`);
            const m = html.match(/params\s*=\s*'([^']+)'/);
            if (!m) {
                throw "Params not found";
            }
            const data = Convert.decodeBase64(unescapeJsString(m[1]));
            const iv = data.slice(0, 16);
            const ciphertext = data.slice(16);
            const key = Convert.encodeUtf8("5V&RoR%Jf@pJPydF");
            const plain = Convert.decodeUtf8(Convert.decryptAesCbc(ciphertext, key, iv));
            // 解密后明文带 PKCS7 填充，先剥离再 parse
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
            if (json.comic_status === "down") {
                throw "漫画已下架";
            }
            let images = (json.chapter_images && json.chapter_images.length > 0)
                ? json.chapter_images
                : (json.chapter_local_images || []);
            // 相对路径用 images_hosts[0] 拼接
            const host = (json.images_hosts && json.images_hosts[0])
                || (json.host ? `https://${json.host}` : "");
            images = images.map((img) => {
                const s = String(img || "");
                if (/^https?:\/\//.test(s)) return s;
                if (s.startsWith("//")) return "https:" + s;
                if (!host) return s;
                return s.startsWith("/") ? host + s : host + "/" + s;
            });
            if (images.length === 0) {
                throw "Images not found";
            }
            return { images: images };
        },

        // 图片无 Referer 限制，直连即可
        onImageLoad: (url, comicId, epId) => {
            return {
                headers: {
                    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
                }
            };
        },

        idMatch: "^https?://(www\\.|m\\.)?tudoumh\\.com/([A-Za-z0-9]{8,14})",

        link: {
            domains: ["tudoumh.com", "www.tudoumh.com", "m.tudoumh.com"],
            linkToId: (url) => {
                const m = url.match(/^https?:\/\/(www\.|m\.)?tudoumh\.com\/([A-Za-z0-9]{8,14})(\/|$)/);
                if (m) return m[2];
                return null;
            }
        },

        enableTagsTranslate: false,
    }
}
