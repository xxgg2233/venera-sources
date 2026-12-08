class Dogemanga extends ComicSource {
    name = "漫畫狗"
    key = "dogemanga"
    version = "1.1.1"
    minAppVersion = "1.4.0"
    url = "https://dogemanga.com"

    get baseUrl() {
        return "https://dogemanga.com";
    }

    static getRandomHeaders() {
        let userAgents = [
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        ];
        return {
            "User-Agent": userAgents[Math.floor(Math.random() * userAgents.length)],
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
            "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
            "Referer": "https://dogemanga.com/",
        };
    }

    /**
     * 从HTML中解析漫画卡片
     */
    parseMangaCards(html) {
        let doc = new HtmlDocument(html);
        let cards = doc.querySelectorAll('.site-card');
        let comics = [];

        for (let card of cards) {
            let mangaId = card.attributes?.['data-manga-id'];
            if (!mangaId) continue;

            let img = card.querySelector('img.card-img-top');
            let titleEl = card.querySelector('.site-card__manga-title');
            let authorEl = card.querySelector('.card-subtitle');
            let descEl = card.querySelector('.card-text.text-truncate');
            let briefEl = card.querySelector('.card-text small.text-muted');

            let title = titleEl?.text?.trim() || img?.attributes?.['alt']?.trim() || '';
            // 首页首卡常是懒加载占位（site-card--uninitialized，里面只有空 div），跳过
            if (!title) continue;
            let cover = img?.attributes?.['src'] || '';
            let author = authorEl?.text?.trim() || '';
            let description = descEl?.text?.trim() || '';

            comics.push(new Comic({
                id: mangaId,
                title: title,
                subTitle: author,
                cover: cover,
                tags: [],
                description: description,
            }));
        }

        doc.dispose();
        return comics;
    }

    /**
     * 发送HTTP GET请求
     */
    async fetchPage(url) {
        let headers = Dogemanga.getRandomHeaders();
        let res = await Network.get(url, headers);
        if (res.status !== 200) {
            throw `HTTP Error: ${res.status}`;
        }
        return res.body;
    }

    // ============================================================
    // Explore 探索页
    // ============================================================
    explore = [
        {
            title: "熱門排行",
            type: "multiPageComicList",
            load: async (page) => {
                let url = this.baseUrl;
                if (page > 1) {
                    return { comics: [], maxPage: 1 };
                }
                let html = await this.fetchPage(url);
                let comics = this.parseMangaCards(html);
                return { comics: comics, maxPage: 1 };
            }
        },
        {
            title: "最新連載",
            type: "multiPageComicList",
            load: async (page) => {
                let url = this.baseUrl + "?s=1";
                if (page > 1) {
                    return { comics: [], maxPage: 1 };
                }
                let html = await this.fetchPage(url);
                let comics = this.parseMangaCards(html);
                return { comics: comics, maxPage: 1 };
            }
        }
    ]

    // ============================================================
    // Category 分类
    // ============================================================
    category = {
        title: "分類瀏覽",
        parts: [
            {
                name: "瀏覽方式",
                type: "fixed",
                // 分类名即 categoryComics.load 里的 category 参数
                categories: ["熱門排行", "最新連載"],
                itemType: "category",
            },
        ],
        enableRankingPage: false,
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            let url;

            if (category === "熱門排行") {
                url = this.baseUrl;
            } else if (category === "最新連載") {
                url = this.baseUrl + "?s=1";
            } else {
                // 其他分类使用搜索
                if (page > 1) {
                    let offset = (page - 1) * 24;
                    url = `${this.baseUrl}/_search?o=${offset}&q=${encodeURIComponent(category)}`;
                    let html = await this.fetchPage(url);
                    try {
                        let data = JSON.parse(html);
                        if (!data.manga_cards || !Array.isArray(data.manga_cards)) {
                            return { comics: [], maxPage: 1 };
                        }
                        let allHtml = data.manga_cards.join('');
                        let comics = this.parseMangaCards(allHtml);
                        let maxPage = data.next ? page + 1 : 1;
                        return { comics: comics, maxPage: maxPage };
                    } catch (e) {
                        return { comics: [], maxPage: 1 };
                    }
                }
                url = `${this.baseUrl}/?q=${encodeURIComponent(category)}`;
            }

            let html = await this.fetchPage(url);
            let comics = this.parseMangaCards(html);
            return { comics: comics, maxPage: 1 };
        },
    }

    // ============================================================
    // Search 搜索
    // ============================================================
    search = {
        load: async (keyword, options, page) => {
            let url;

            if (page > 1) {
                let offset = (page - 1) * 24;
                url = `${this.baseUrl}/_search?o=${offset}&q=${encodeURIComponent(keyword)}`;
                let html = await this.fetchPage(url);
                try {
                    let data = JSON.parse(html);
                    if (!data.manga_cards || !Array.isArray(data.manga_cards)) {
                        return { comics: [], maxPage: 1 };
                    }
                    let allHtml = data.manga_cards.join('');
                    let comics = this.parseMangaCards(allHtml);
                    let maxPage = data.next ? page + 1 : 1;
                    return { comics: comics, maxPage: maxPage };
                } catch (e) {
                    return { comics: [], maxPage: 1 };
                }
            }

            url = `${this.baseUrl}/?q=${encodeURIComponent(keyword)}`;
            let html = await this.fetchPage(url);

            if (html.includes('site-error-dialog') || html.includes('Bad Request')) {
                return { comics: [], maxPage: 1 };
            }

            let comics = this.parseMangaCards(html);
            return { comics: comics, maxPage: 1 };
        },
        optionList: []
    }

    // ============================================================
    // Comic Details 漫画详情
    // ============================================================
    comic = {
        loadInfo: async (id) => {
            let url = `${this.baseUrl}/m/${id}`;
            let html = await this.fetchPage(url);
            let doc = new HtmlDocument(html);

            // 封面
            let coverImg = doc.querySelector('img.card-img-top');
            let cover = coverImg?.attributes?.['src'] ||
                       `https://dogemanga.com/images/manga-thumbnails/${id}.jpg`;

            // 标题
            let titleEl = doc.querySelector('.site-navbar__title');
            let title = titleEl?.text?.trim() || "未知標題";

            // 描述
            let descEl = doc.querySelector('meta[name="description"]');
            let description = descEl?.attributes?.['content'] || "暫無描述";

            // 作者
            let authorEl = doc.querySelector('.card-subtitle');
            let author = "";
            if (authorEl) {
                let authorLinks = authorEl.querySelectorAll('a');
                let authors = [];
                for (let link of authorLinks) {
                    let name = link.text?.trim();
                    if (name) authors.push(name);
                }
                author = authors.join(', ');
            }

            // 状态
            let statusText = "";
            let statusEl = doc.querySelector('.card-text small.text-muted');
            if (statusEl) {
                let text = statusEl.text || "";
                // 状态在文本中，例如 "連載狀態：連載中"
                let lines = text.split('\n');
                for (let line of lines) {
                    let trimmed = line.trim();
                    if (trimmed.includes('連載狀態') || trimmed.includes('连载状态')) {
                        statusText = trimmed.replace(/連載狀態：|连载状态：/g, '').trim();
                        break;
                    }
                }
                // 如果没找到，尝试从最后更新找
                if (!statusText) {
                    for (let line of lines) {
                        let trimmed = line.trim();
                        if (trimmed.includes('更新')) {
                            statusText = trimmed;
                            break;
                        }
                    }
                }
            }

            let tags = [];
            if (statusText) tags.push(statusText);

            // 获取章节列表
            let chapters = new Map();
            let allChapters = [];

            // 从 全部(all) tab 中获取所有章节缩略图链接
            let paneAll = doc.querySelector('#site-manga__tab-pane-all');
            if (!paneAll) {
                // 尝试所有缩略图链接（页面初始化时可能都在DOM中）
                let thumbLinks = doc.querySelectorAll('.site-manga-thumbnail__link');
                for (let link of thumbLinks) {
                    let href = link.attributes?.['href'] || '';
                    let textEl = link.querySelector('.text-center');
                    let chTitle = textEl?.text?.trim() || '';
                    if (href && chTitle) {
                        let pageId = href.replace('https://dogemanga.com/p/', '').replace('/p/', '');
                        if (pageId) {
                            allChapters.push({ id: pageId, title: chTitle });
                        }
                    }
                }
            } else {
                let thumbLinks = paneAll.querySelectorAll('.site-manga-thumbnail__link');
                for (let link of thumbLinks) {
                    let href = link.attributes?.['href'] || '';
                    let textEl = link.querySelector('.text-center');
                    let chTitle = textEl?.text?.trim() || '';
                    if (href && chTitle) {
                        let pageId = href.replace('https://dogemanga.com/p/', '').replace('/p/', '');
                        if (pageId) {
                            allChapters.push({ id: pageId, title: chTitle });
                        }
                    }
                }
            }

            // 如果缩略图列表为空，回退到列表组链接（首页3个最新）
            if (allChapters.length === 0) {
                let listLinks = doc.querySelectorAll('.list-group .list-group-item a');
                for (let link of listLinks) {
                    let href = link.attributes?.['href'] || '';
                    let chTitle = link.text?.trim() || '';
                    if (href && chTitle) {
                        let pageId = href.replace('https://dogemanga.com/p/', '').replace('/p/', '');
                        if (pageId) {
                            allChapters.push({ id: pageId, title: chTitle });
                        }
                    }
                }
            }

            if (allChapters.length > 0) {
                let chMap = new Map();
                // 反转显示（从旧到新）
                allChapters.reverse();
                for (let ch of allChapters) {
                    if (ch.id) {
                        chMap.set(ch.id, ch.title);
                    }
                }
                chapters.set('章節', chMap);
            }

            doc.dispose();

            let result = {
                title: title,
                cover: cover,
                description: description,
                tags: {
                    "作者": author ? [author] : [],
                    "標籤": tags,
                },
            };

            if (chapters.size > 0) {
                result.chapters = chapters;
            }

            return result;
        },

        loadEp: async (comicId, epId) => {
            // epId 已经是纯 page ID，直接构造URL
            let url = `${this.baseUrl}/p/${epId}`;
            let html = await this.fetchPage(url);
            let doc = new HtmlDocument(html);

            let images = [];

            // 从隐藏的 img 元素获取所有 data-page-image-url
            let imgElements = doc.querySelectorAll('.site-reader__image');
            for (let img of imgElements) {
                let imgUrl = img.attributes?.['data-page-image-url'];
                if (imgUrl) {
                    images.push(imgUrl);
                }
            }

            // 如果上面没有找到，尝试取当前可见的图片
            if (images.length === 0) {
                // 尝试 site-reader__one-per-page-image
                let visibleImg = doc.querySelector('.site-reader__one-per-page-image');
                if (visibleImg) {
                    let src = visibleImg.attributes?.['src'];
                    if (src) {
                        images.push(src);
                    }
                }
                // 同时也尝试从 cropper 找
                if (images.length === 0) {
                    let cropperImg = doc.querySelector('cropper-image img');
                    if (cropperImg) {
                        let src = cropperImg.attributes?.['src'];
                        if (src) {
                            images.push(src);
                        }
                    }
                }
            }

            doc.dispose();
            return { images: images };
        },

        onImageLoad: (url, comicId, epId) => {
            let headers = Dogemanga.getRandomHeaders();
            return {
                url: url,
                method: "GET",
                headers: headers,
                onLoadFailed: () => ({ url: url })
            };
        },

        onThumbnailLoad: (url) => {
            let headers = Dogemanga.getRandomHeaders();
            return {
                url: url,
                method: "GET",
                headers: headers,
                onLoadFailed: () => ({ url: url })
            };
        },

        idMatch: "^(?:https?://(?:www\\.)?dogemanga\\.com/m/)?([A-Za-z0-9_-]{6,})(?:[/?#].*)?$",

        link: {
            domains: ['dogemanga.com'],
            linkToId: (url) => {
                // 支持 https://dogemanga.com/m/{id} 格式
                let match = url.match(/dogemanga\.com\/m\/([a-zA-Z0-9_-]+)/);
                if (match) {
                    return match[1];
                }
                return null;
            }
        },
    }
}