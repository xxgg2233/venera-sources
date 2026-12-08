/** @type {import('./_venera_.js')} */

/*
 * Komiic (https://komiic.cc/) comic source for Venera.
 *
 * 站点结构（2026-10 实测，komiic.cc 是 komiic.com 的中国大陆镜像，前端完全同构）：
 *  - 前端是 Vue3 + Apollo SPA，唯一数据入口是 GraphQL：POST /api/query
 *      body: { query, variables }，返回 { data } / { errors }
 *      认证：POST /api/login { email, password } → { code, expire, token }，
 *      之后 GraphQL 请求带上 Authorization: Bearer <token> 即可（无需 cookie）。
 *      token 是 24 小时有效的 JWT；过期时报错 "token is expired" / "no token"。
 *  - 内容需要登录：正文图片走 ticket 机制。
 *      imagesByChapterId(chapterId) → [{ id, kid, orderNumber, width, height }]（免费，返回全部图）
 *      getImageTicket(kid) → { url, ticket, kid, expiresAt }，ticket 有效期 10 分钟，
 *      下载时带请求头 X-Image-Ticket: <ticket>，否则 400/401。
 *      注意：每取一张图的 ticket 都会消耗账号图片配额（getImageLimit：免费号 800/天），
 *      所以 ticket 必须按 kid 缓存到过期再刷新，不能整章预取。
 *  - 封面/缩略图在 public.komiic.com，从镜像站访问时需替换域名为 public.komiic.cc
 *      （前端源码里就是 /\b(img|public|download)\.komiic\.com\b/g → $1.<当前域名>）。
 *      缩略图 /thumb/... 在镜像站 404，故不实现章节缩略图，直接用封面。
 *  - 分类：allCategory → 71 个标签，按 group 分 7 组
 *      (genre/relationship/setting/subject/mood/audience/format)，
 *      comicByCategories(categoryId: [ID!]!, pagination)，空数组 = 全部。
 *  - 排序枚举 OrderBy: DATE_UPDATED / DATE_CREATED / VIEWS / MONTH_VIEWS / ID /
 *      COMIC_DATE_UPDATED / FAVORITE_ADDED / FAVORITE_COUNT / MONTH_FAVORITES / RANDOM
 *  - 收藏：addFavorite(comicId) / removeFavorite(comicId)，列表 favoritesV2(pagination)。
 *  - 漫画评论：getMessagesByComicId / messageChan / addMessageToComic / voteMessage。
 */

class Komiic extends ComicSource {
    name = "Komiic"
    key = "komiic"
    version = "1.0.0"
    minAppVersion = "1.4.0"
    url = ""

    // 图片 ticket 缓存 { kid: { ticket, exp } }，避免重复消耗配额
    _tickets = {}

    // 分类缓存
    _categories = null
    _categoriesTime = 0

    settings = {
        host: {
            title: "站点域名",
            type: "input",
            default: "komiic.cc",
            validator: "^[a-zA-Z0-9.\\-]+$"
        },
        ticketCacheMinutes: {
            title: "图片票据缓存(分钟)",
            type: "select",
            options: [
                { value: "5", text: "5" },
                { value: "8", text: "8（推荐）" },
                { value: "10", text: "10" },
            ],
            default: "8"
        },
        showBook: {
            title: "章节列表显示单行本(卷)",
            type: "switch",
            default: true
        },
    }

    translation = {
        'zh_CN': {
            '站点域名': '站点域名',
            '图片票据缓存(分钟)': '图片票据缓存(分钟)',
            '章节列表显示单行本(卷)': '章节列表显示单行本(卷)',
        },
        'zh_TW': {
            '站点域名': '站點網域',
            '图片票据缓存(分钟)': '圖片票據快取(分鐘)',
            '章节列表显示单行本(卷)': '章節列表顯示單行本(卷)',
        },
        'en': {
            '站点域名': 'Host',
            '图片票据缓存(分钟)': 'Image ticket cache (minutes)',
            '章节列表显示单行本(卷)': 'Show volume entries',
        },
    }

    get host() {
        let h = this.loadSetting('host');
        h = (h || 'komiic.cc').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
        return h || 'komiic.cc';
    }

    get baseUrl() {
        return `https://${this.host}`;
    }

    get ua() {
        return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    }

    get headers() {
        let h = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Origin': this.baseUrl,
            'Referer': `${this.baseUrl}/`,
            'User-Agent': this.ua,
        };
        let token = this.loadData('token');
        if (token) {
            h['Authorization'] = `Bearer ${token}`;
        }
        return h;
    }

    // 把 komiic.com 的静态资源域名换成当前镜像域名
    fixUrl(url) {
        if (!url) return url;
        return url.replace(/\/\/(img|public|download)\.komiic\.(com|cc|net|org)\//g, `//$1.${this.host}/`);
    }

    /* ---------------- 网络 + 认证 ---------------- */

    async login() {
        let acc = this.loadData('account');
        if (!acc || acc.length < 2) {
            throw '未登录，请先在账号设置里登录 Komiic';
        }
        let res = await Network.post(`${this.baseUrl}/api/login`, {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Origin': this.baseUrl,
            'Referer': `${this.baseUrl}/`,
            'User-Agent': this.ua,
        }, {
            email: acc[0],
            password: acc[1],
        });
        let json;
        try {
            json = JSON.parse(res.body);
        } catch (e) {
            // 账号或密码错误时服务端返回 200 + 空 body + WWW-Authenticate: JWT
            if (!res.body) throw '登录失败：账号或密码错误';
            throw `登录响应异常 (${res.status})`;
        }
        if (!json.token) {
            throw `登录失败：${json.error || json.message || '账号或密码错误'}`;
        }
        this.saveData('token', json.token);
        return json.token;
    }

    /**
     * 执行 GraphQL 请求。token 过期时自动重新登录并重试一次。
     */
    async query(query, variables, retried) {
        let res = await Network.post(`${this.baseUrl}/api/query`, this.headers, {
            query: query,
            variables: variables || {},
        });

        if (res.status === 401 || res.status === 403) {
            if (retried) throw `请求被拒绝 (${res.status})`;
            await this.login();
            return this.query(query, variables, true);
        }
        if (res.status !== 200) {
            throw `请求失败: HTTP ${res.status}`;
        }

        let json;
        try {
            json = JSON.parse(res.body);
        } catch (e) {
            throw '接口返回了非 JSON 数据';
        }

        if (json.errors && json.errors.length > 0) {
            let msg = (json.errors[0].message || '').toString();
            let code = (json.errors[0].extensions && json.errors[0].extensions.code) || '';
            if (code === 'QUOTA_EXCEEDED' || msg.indexOf('quota') >= 0 || msg.indexOf('limit') >= 0 && msg.indexOf('image') >= 0) {
                throw '今天可看的图片数量已达上限（Komiic 账号配额）';
            }
            if (!retried && (msg.indexOf('token is expired') >= 0 || msg.indexOf('no token') >= 0 || msg.indexOf('token') >= 0)) {
                await this.login();
                return this.query(query, variables, true);
            }
            throw msg;
        }
        if (!json.data) {
            throw '接口未返回数据';
        }
        return json.data;
    }

    /**
     * 同 query()，但把"翻页超出范围"当成空页处理（Komiic 对过大 offset 会直接报错）。
     * @returns {Promise<object|null>} null 表示该页已超出范围
     */
    async tryQuery(query, variables) {
        try {
            return await this.query(query, variables);
        } catch (e) {
            let msg = String(e);
            if (msg.indexOf('Offset is too large') >= 0 || msg.indexOf('offset') >= 0) {
                return null;
            }
            throw e;
        }
    }

    /* ---------------- 数据结构转换 ---------------- */

    static fmtTime(t) {
        if (!t) return '';
        let d = new Date(t);
        if (isNaN(d.getTime())) return '';
        let p = (n) => (n < 10 ? '0' + n : '' + n);
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }

    static relativeTime(t) {
        if (!t) return '';
        let diff = Date.now() - new Date(t).getTime();
        if (isNaN(diff)) return '';
        let hours = Math.floor(diff / 3600000);
        if (hours < 1) return '剛剛更新';
        if (hours < 24) return `${hours}小時前更新`;
        let days = Math.floor(hours / 24);
        if (days < 30) return `${days}天前更新`;
        return Komiic.fmtTime(t);
    }

    static statusText(s) {
        if (s === 'ONGOING') return '連載中';
        if (s === 'END') return '完結';
        if (s === 'SHORT') return '短篇';
        return s || '';
    }

    static comicFragment() {
        return `
            id
            title
            status
            year
            imageUrl
            adult
            authors { id name }
            categories { id name }
            dateUpdated
            monthViews
            views
            favoriteCount
            lastChapterUpdate
            contentType
            warnings
        `;
    }

    parseComic(c) {
        let authors = (c.authors || []).map(a => a.name).join(' / ');
        let tags = (c.categories || []).map(x => x.name);
        let extra = [];
        if (c.lastChapterUpdate) extra.push(`更新至 ${c.lastChapterUpdate}`);
        if (c.status) extra.push(Komiic.statusText(c.status));
        return {
            id: c.id,
            title: c.title,
            subTitle: authors,
            cover: this.fixUrl(c.imageUrl),
            tags: tags,
            description: extra.join(' · '),
            updateTime: Komiic.fmtTime(c.dateUpdated),
            stars: null,
        };
    }

    parseComicList(list) {
        return (list || []).map(c => this.parseComic(c));
    }

    pagination(page, limit, orderBy, status, asc) {
        let p = {
            limit: limit,
            offset: (page - 1) * limit,
            orderBy: orderBy || 'DATE_UPDATED',
            asc: asc === undefined ? false : asc,
        };
        if (status) p.status = status;
        return p;
    }

    /**
     * 「專題」虛擬分類（發現頁每個分區對應一個），供「查看更多」跳轉後無限翻頁。
     * 參數形如 "__recent"，與真實分類 ID 區分開。
     */
    static virtualCategories = {
        "__recent": { title: "最近更新", orderBy: "DATE_UPDATED" },
        "__hot": { title: "本月熱門", orderBy: "MONTH_VIEWS" },
        "__new": { title: "新上架", orderBy: "DATE_CREATED" },
        "__fav": { title: "收藏最多", orderBy: "FAVORITE_COUNT" },
        "__random": { title: "隨機推薦", orderBy: "RANDOM" },
    }

    /**
     * 加載「專題」虛擬分類的一頁。
     */
    async loadVirtual(key, options, page) {
        let conf = Komiic.virtualCategories[key];
        let orderBy = (options && options[0]) || conf.orderBy;
        let status = (options && options[1]) || null;
        let data = null;
        let list = [];

        if (key === "__random") {
            data = await this.tryQuery(`
                query randomComics($pagination: Pagination!) {
                    randomComics(pagination: $pagination) { ${Komiic.comicFragment()} }
                }
            `, { pagination: this.pagination(1, 20, 'RANDOM', null, false) });
            if (data) list = this.parseComicList(data.randomComics);
            return { comics: list, maxPage: 1 };
        }

        if (key === "__hot" || key === "__fav") {
            data = await this.tryQuery(`
                query hotComics($pagination: Pagination!) {
                    hotComics(pagination: $pagination) { ${Komiic.comicFragment()} }
                }
            `, { pagination: this.pagination(page, 24, orderBy, null, false) });
            if (data) list = this.parseComicList(data.hotComics);
            return { comics: list, maxPage: 9999 };
        }

        if (key === "__recent") {
            data = await this.tryQuery(`
                query recentUpdate($pagination: Pagination!) {
                    recentUpdate(pagination: $pagination) { ${Komiic.comicFragment()} }
                }
            `, { pagination: this.pagination(page, 24, orderBy, status, false) });
            if (data) list = this.parseComicList(data.recentUpdate);
            return { comics: list, maxPage: 9999 };
        }

        // __new：全站按收錄時間倒序
        data = await this.tryQuery(`
            query comicByCategories($categoryId: [ID!]!, $pagination: Pagination!) {
                comicByCategories(categoryId: $categoryId, pagination: $pagination) { ${Komiic.comicFragment()} }
            }
        `, {
            categoryId: [],
            pagination: this.pagination(page, 24, orderBy, status, false),
        });
        if (data) list = this.parseComicList(data.comicByCategories);
        return { comics: list, maxPage: 9999 };
    }

    /**
     * 分类名 → 分类 ID（allCategory 缓存 1 小时）。
     */
    async resolveCategoryId(name) {
        if (!name || name === '全部' || name === 'all') return null;
        let now = Date.now();
        if (!this._categories || now - this._categoriesTime > 3600 * 1000) {
            let data = await this.query(`query allCategory { allCategory { id name } }`, {});
            this._categories = data.allCategory || [];
            this._categoriesTime = now;
        }
        let hit = this._categories.find(c => c.name === name);
        return hit ? hit.id : null;
    }

    /* ---------------- 账号 ---------------- */

    account = {
        login: async (account, pwd) => {
            let res = await Network.post(`https://${this.host}/api/login`, {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'Origin': `https://${this.host}`,
                'Referer': `https://${this.host}/`,
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            }, {
                email: account,
                password: pwd,
            });
            let json;
            try {
                json = JSON.parse(res.body);
            } catch (e) {
                if (!res.body) throw '登录失败：账号或密码错误';
                throw `登录失败 (HTTP ${res.status})`;
            }
            if (!json.token) {
                throw `登录失败：${json.error || json.message || '账号或密码错误'}`;
            }
            this.saveData('token', json.token);
            this.saveData('account', [account, pwd]);
            return 'ok';
        },

        logout: () => {
            this.deleteData('token');
            this.deleteData('account');
            this._tickets = {};
            this._categories = null;
        },

        registerWebsite: "https://komiic.cc/register",
    }

    /* ---------------- 探索 ---------------- */

    explore = [
        {
            title: "Komiic",
            type: "multiPartPage",
            load: async () => {
                let sections = await Promise.all([
                    this.exploreSection("最近更新", async () => {
                        let data = await this.tryQuery(`
                            query recentUpdate($pagination: Pagination!) {
                                recentUpdate(pagination: $pagination) { ${Komiic.comicFragment()} }
                            }
                        `, { pagination: this.pagination(1, 24, 'DATE_UPDATED', null, false) });
                        return data ? this.parseComicList(data.recentUpdate) : [];
                    }, { page: "category", attributes: { category: "最近更新", param: "__recent" } }),

                    this.exploreSection("本月熱門", async () => {
                        let data = await this.tryQuery(`
                            query hotComics($pagination: Pagination!) {
                                hotComics(pagination: $pagination) { ${Komiic.comicFragment()} }
                            }
                        `, { pagination: this.pagination(1, 24, 'MONTH_VIEWS', null, false) });
                        return data ? this.parseComicList(data.hotComics) : [];
                    }, { page: "category", attributes: { category: "本月熱門", param: "__hot" } }),

                    this.exploreSection("新上架", async () => {
                        let data = await this.tryQuery(`
                            query comicByCategories($categoryId: [ID!]!, $pagination: Pagination!) {
                                comicByCategories(categoryId: $categoryId, pagination: $pagination) { ${Komiic.comicFragment()} }
                            }
                        `, {
                            categoryId: [],
                            pagination: this.pagination(1, 24, 'DATE_CREATED', null, false),
                        });
                        return data ? this.parseComicList(data.comicByCategories) : [];
                    }, { page: "category", attributes: { category: "新上架", param: "__new" } }),

                    this.exploreSection("收藏最多", async () => {
                        let data = await this.tryQuery(`
                            query hotComics($pagination: Pagination!) {
                                hotComics(pagination: $pagination) { ${Komiic.comicFragment()} }
                            }
                        `, { pagination: this.pagination(1, 24, 'FAVORITE_COUNT', null, false) });
                        return data ? this.parseComicList(data.hotComics) : [];
                    }, { page: "category", attributes: { category: "收藏最多", param: "__fav" } }),

                    this.exploreSection("隨機推薦", async () => {
                        let data = await this.tryQuery(`
                            query randomComics($pagination: Pagination!) {
                                randomComics(pagination: $pagination) { ${Komiic.comicFragment()} }
                            }
                        `, { pagination: this.pagination(1, 20, 'RANDOM', null, false) });
                        return data ? this.parseComicList(data.randomComics) : [];
                    }, { page: "category", attributes: { category: "隨機推薦", param: "__random" } }),
                ]);
                return sections.filter(s => s !== null);
            }
        },
    ]

    /**
     * 生成发现页的一个分区；单个分区出错不影响整页。
     */
    async exploreSection(title, loader, viewMore) {
        try {
            let comics = await loader();
            if (!comics || comics.length === 0) return null;
            return { title: title, comics: comics, viewMore: viewMore };
        } catch (e) {
            return null;
        }
    }

    /* ---------------- 分类 ---------------- */

    category = {
        title: "Komiic",
        enableRankingPage: true,
        parts: [
            {
                name: "題材",
                type: "fixed",
                categories: ["全部","愛情","搞笑","劇情","戲劇","冒險","格鬥","動作","戰鬥","生存","武俠","魔幻","魔法","黑暗奇幻","科幻","機戰","賽博龐克","懸疑","推理","偵探","犯罪","恐怖","驚悚","策略"],
                categoryParams: ["全部","愛情","搞笑","劇情","戲劇","冒險","格鬥","動作","戰鬥","生存","武俠","魔幻","魔法","黑暗奇幻","科幻","機戰","賽博龐克","懸疑","推理","偵探","犯罪","恐怖","驚悚","策略"],
                itemType: "category",
            },
            {
                name: "心情",
                type: "fixed",
                categories: ["青春","熱血","勵志","成長","治癒","溫馨","萌系","神鬼","心理","黑暗","致鬱"],
                categoryParams: ["青春","熱血","勵志","成長","治癒","溫馨","萌系","神鬼","心理","黑暗","致鬱"],
                itemType: "category",
            },
            {
                name: "設定",
                type: "fixed",
                categories: ["校園","職場","生活","日常","家庭","異世界","轉生","穿越","後宮","社會","政治","歷史","宮廷","戰爭"],
                categoryParams: ["校園","職場","生活","日常","家庭","異世界","轉生","穿越","後宮","社會","政治","歷史","宮廷","戰爭"],
                itemType: "category",
            },
            {
                name: "關係",
                type: "fixed",
                categories: ["百合","耽美","友情","親情","性轉換","偽娘"],
                categoryParams: ["百合","耽美","友情","親情","性轉換","偽娘"],
                itemType: "category",
            },
            {
                name: "主題",
                type: "fixed",
                categories: ["美食","醫療","音樂","舞蹈","競技","體育","復仇","黑道","賭博","同人"],
                categoryParams: ["美食","醫療","音樂","舞蹈","競技","體育","復仇","黑道","賭博","同人"],
                itemType: "category",
            },
            {
                name: "受眾",
                type: "fixed",
                categories: ["少女","青年","女性向","宅男","成人"],
                categoryParams: ["少女","青年","女性向","宅男","成人"],
                itemType: "category",
            },
            {
                name: "形式",
                type: "fixed",
                categories: ["四格","雜誌"],
                categoryParams: ["四格","雜誌"],
                itemType: "category",
            },
            {
                // 發現頁各分區的「查看更多」跳轉到這裡，按專題無限翻頁
                name: "專題",
                type: "fixed",
                categories: ["最近更新","本月熱門","新上架","收藏最多","隨機推薦"],
                categoryParams: ["__recent","__hot","__new","__fav","__random"],
                itemType: "category",
            },
        ],
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            let key = param || category;
            // 「專題」虛擬分類：走發現頁對應接口，同樣支持翻頁
            if (Komiic.virtualCategories[key]) {
                return await this.loadVirtual(key, options, page);
            }
            let id = await this.resolveCategoryId(key);
            let data = await this.tryQuery(`
                query comicByCategories($categoryId: [ID!]!, $pagination: Pagination!) {
                    comicByCategories(categoryId: $categoryId, pagination: $pagination) { ${Komiic.comicFragment()} }
                }
            `, {
                categoryId: id ? [id] : [],
                pagination: this.pagination(page, 30, options[0] || 'DATE_UPDATED', options[1] || null, false),
            });
            if (!data) return { comics: [], maxPage: page };
            return {
                comics: this.parseComicList(data.comicByCategories),
                maxPage: 9999,
            };
        },

        optionList: [
            {
                options: [
                    "DATE_UPDATED-更新時間",
                    "VIEWS-觀看數",
                    "FAVORITE_COUNT-收藏數",
                    "DATE_CREATED-收錄時間",
                ],
                notShowWhen: null,
                showWhen: null,
            },
            {
                options: [
                    "-全部",
                    "ONGOING-連載中",
                    "END-完結",
                ],
                notShowWhen: null,
                showWhen: null,
            },
        ],

        ranking: {
            options: [
                "MONTH_VIEWS-月排行",
                "VIEWS-總排行",
                "MONTH_FAVORITES-月收藏",
            ],
            load: async (option, page) => {
                let data = await this.tryQuery(`
                    query hotComics($pagination: Pagination!) {
                        hotComics(pagination: $pagination) { ${Komiic.comicFragment()} }
                    }
                `, { pagination: this.pagination(page, 24, option, null, false) });
                if (!data) return { comics: [], maxPage: page };
                return {
                    comics: this.parseComicList(data.hotComics),
                    maxPage: 9999,
                };
            }
        }
    }

    /* ---------------- 搜索 ---------------- */

    search = {
        load: async (keyword, options, page) => {
            if (!keyword || keyword.trim() === '') {
                return { comics: [], maxPage: 1 };
            }
            let data = await this.tryQuery(`
                query searchComics($keyword: String!, $pagination: Pagination!) {
                    searchComics(keyword: $keyword, pagination: $pagination) { ${Komiic.comicFragment()} }
                }
            `, {
                keyword: keyword.trim(),
                pagination: this.pagination(page, 20, 'DATE_UPDATED', null, false),
            });
            if (!data) return { comics: [], maxPage: page };
            return {
                comics: this.parseComicList(data.searchComics),
                maxPage: 9999,
            };
        },

        optionList: []
    }

    /* ---------------- 收藏 ---------------- */

    favorites = {
        multiFolder: false,

        addOrDelFavorite: async (comicId, folderId, isAdding) => {
            let q = isAdding
                ? `mutation addFavorite($comicId: ID!) { addFavorite(comicId: $comicId) { comicId } }`
                : `mutation removeFavorite($comicId: ID!) { removeFavorite(comicId: $comicId) }`;
            await this.query(q, { comicId: comicId });
            return 'ok';
        },

        loadComics: async (page, folder) => {
            let data = await this.tryQuery(`
                query favoritesV2($pagination: Pagination!) {
                    favoritesV2(pagination: $pagination) { comicId dateAdded }
                }
            `, { pagination: this.pagination(page, 30, 'FAVORITE_ADDED', null, false) });
            if (!data) return { comics: [], maxPage: page };

            let list = data.favoritesV2 || [];
            if (list.length === 0) {
                return { comics: [], maxPage: 1 };
            }
            let ids = list.map(f => f.comicId);
            let data2 = await this.query(`
                query comicByIds($comicIds: [ID]!) {
                    comicByIds(comicIds: $comicIds) { ${Komiic.comicFragment()} }
                }
            `, { comicIds: ids });

            let map = {};
            (data2.comicByIds || []).forEach(c => { map[c.id] = c; });
            let comics = [];
            ids.forEach(id => {
                let c = map[id];
                if (c) {
                    let comic = this.parseComic(c);
                    comic.favoriteId = String(id);
                    comics.push(comic);
                }
            });
            return {
                comics: comics,
                maxPage: list.length >= 30 ? page + 1 : 1,
            };
        },
    }

    /* ---------------- 漫画详情 ---------------- */

    comic = {
        loadInfo: async (id) => {
            let detailQ = `
                query comicById($comicId: ID!) {
                    comicById(comicId: $comicId) {
                        ${Komiic.comicFragment()}
                        description
                        otherTitles
                        lastBookUpdate
                        dateCreated
                        sexyLevel
                        isFavorite
                        elements { id name }
                    }
                }
            `;
            let chapterQ = `
                query chapterByComicId($comicId: ID!) {
                    chaptersByComicId(comicId: $comicId) { id serial type size dateCreated }
                }
            `;
            let recommendQ = `
                query recommendComicById($comicId: ID!) {
                    recommendComicById(comicId: $comicId)
                }
            `;

            let detail = await this.query(detailQ, { comicId: id });
            let comic = detail.comicById;
            if (!comic) throw '漫画不存在或已下架';

            let chapters = [];
            try {
                let data = await this.query(chapterQ, { comicId: id });
                chapters = data.chaptersByComicId || [];
            } catch (e) {
                chapters = [];
            }

            // 推荐
            let recommend = [];
            let recommendIds = [];
            try {
                let data = await this.query(recommendQ, { comicId: id });
                recommendIds = (data.recommendComicById || []).filter(x => x && x !== id).slice(0, 12);
                if (recommendIds.length > 0) {
                    let data2 = await this.query(`
                        query comicByIds($comicIds: [ID]!) {
                            comicByIds(comicIds: $comicIds) { ${Komiic.comicFragment()} }
                        }
                    `, { comicIds: recommendIds });
                    recommend = this.parseComicList(data2.comicByIds);
                }
            } catch (e) {
                recommend = [];
            }

            // 章节：話 在前（正序），卷 在后
            let showBook = this.loadSetting('showBook');
            let serialNum = (s) => {
                let n = parseFloat(s);
                return isNaN(n) ? 999999 : n;
            };
            let chapterList = chapters.filter(c => c.type !== 'book')
                .sort((a, b) => serialNum(a.serial) - serialNum(b.serial));
            let bookList = chapters.filter(c => c.type === 'book')
                .sort((a, b) => serialNum(a.serial) - serialNum(b.serial));

            let episodeMap = {};
            chapterList.forEach(c => {
                episodeMap[c.id] = `第${c.serial}話`;
            });
            let bookMap = {};
            if (showBook !== false) {
                bookList.forEach(c => {
                    bookMap[c.id] = `卷${c.serial}`;
                });
            }

            // 話 与 单行本(卷) 都存在时返回分组结构 { 話: {...}, 卷: {...} }，
            // Venera 的目录页会自动拆成两个标签页（ComicChapters.isGrouped → groupedMode）。
            // 只有一类时退回平铺对象，避免出现只含一个标签的页签栏。
            let hasEpisode = Object.keys(episodeMap).length > 0;
            let hasBook = Object.keys(bookMap).length > 0;
            let map;
            if (hasEpisode && hasBook) {
                map = { "話": episodeMap, "卷": bookMap };
            } else {
                map = hasEpisode ? episodeMap : bookMap;
            }

            let tags = {};
            let authors = (comic.authors || []).map(a => a.name);
            if (authors.length > 0) tags['作者'] = authors;
            let cats = (comic.categories || []).map(c => c.name);
            if (cats.length > 0) tags['題材'] = cats;
            tags['狀態'] = [Komiic.statusText(comic.status)];
            if (comic.year) tags['年份'] = [String(comic.year)];
            if (comic.warnings && comic.warnings.length > 0) tags['警告'] = comic.warnings;
            if (comic.otherTitles && comic.otherTitles.length > 0) tags['別名'] = comic.otherTitles;

            let desc = [];
            let meta = [];
            if (comic.status) meta.push(Komiic.statusText(comic.status));
            if (comic.year) meta.push(`${comic.year} 年`);
            if (comic.lastChapterUpdate) meta.push(`更新至 ${comic.lastChapterUpdate}`);
            if (comic.views) meta.push(`觀看 ${comic.views}`);
            if (comic.favoriteCount) meta.push(`收藏 ${comic.favoriteCount}`);
            if (meta.length > 0) desc.push(meta.join(' · '));
            if (comic.dateUpdated) desc.push(`最後更新 ${Komiic.fmtTime(comic.dateUpdated)}`);
            if (comic.description) {
                desc.push('');
                desc.push(comic.description);
            }

            return {
                title: comic.title,
                cover: this.fixUrl(comic.imageUrl),
                description: desc.join('\n'),
                tags: tags,
                chapters: map,
                isFavorite: comic.isFavorite === true,
                recommend: recommend,
                updateTime: Komiic.fmtTime(comic.dateUpdated),
                uploadTime: Komiic.fmtTime(comic.dateCreated),
                stars: null,
                url: `${this.baseUrl}/comic/${comic.id}`,
            };
        },

        loadEp: async (comicId, epId) => {
            let data = await this.query(`
                query imagesByChapterId($chapterId: ID!) {
                    imagesByChapterId(chapterId: $chapterId) { kid orderNumber width height }
                }
            `, { chapterId: epId });

            let images = (data.imagesByChapterId || []).slice();
            // orderNumber 存在时按其排序，保证页序正确
            if (images.length > 0 && images[0].orderNumber !== undefined && images[0].orderNumber !== null) {
                images.sort((a, b) => (a.orderNumber || 0) - (b.orderNumber || 0));
            }
            return {
                images: images.map(i => `${this.baseUrl}/api/image/${i.kid}`),
            };
        },

        /**
         * 每张图都需要 X-Image-Ticket 头（有效期 10 分钟）。
         * 这里按 kid 缓存，快到期才换新，避免浪费账号的每日图片配额。
         */
        onImageLoad: async (url, comicId, epId) => {
            let kid = String(url).split('?')[0].split('/').pop();
            let ticket = '';
            try {
                ticket = await this.getImageTicket(kid);
            } catch (e) {
                ticket = '';
            }
            let headers = {
                'User-Agent': this.ua,
                'Referer': `${this.baseUrl}/`,
                'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            };
            if (ticket) headers['X-Image-Ticket'] = ticket;
            return { headers: headers };
        },

        /**
         * 章节缩略图：镜像站不提供 /thumb 资源，故不实现（App 会回落到封面）。
         */

        loadComments: async (comicId, subId, page, replyTo) => {
            let data;
            if (replyTo) {
                data = await this.query(`
                    query messageChan($messageId: ID!) {
                        messageChan(messageId: $messageId) {
                            id
                            account { id nickname profileImageUrl }
                            message
                            deleted
                            upCount
                            downCount
                            dateCreated
                        }
                    }
                `, { messageId: replyTo });
                let list = data.messageChan || [];
                return {
                    comments: list.map(e => this.parseMessage(e)).filter(c => c !== null),
                    maxPage: 1,
                };
            }

            data = await this.query(`
                query getMessagesByComicId($comicId: ID!, $pagination: Pagination!) {
                    getMessagesByComicId(comicId: $comicId, pagination: $pagination) {
                        id
                        account { id nickname profileImageUrl }
                        message
                        deleted
                        replyTo { id message deleted account { id nickname } }
                        upCount
                        downCount
                        dateCreated
                    }
                }
            `, {
                comicId: comicId,
                pagination: this.pagination(page, 20, 'DATE_UPDATED', null, true),
            });

            let list = data.getMessagesByComicId || [];
            let comments = list.map(e => this.parseMessage(e)).filter(c => c !== null);
            return {
                comments: comments,
                maxPage: list.length >= 20 ? page + 1 : 1,
            };
        },

        sendComment: async (comicId, subId, content, replyTo) => {
            await this.query(`
                mutation addMessageToComic($comicId: ID!, $replyToId: ID!, $message: String!) {
                    addMessageToComic(comicId: $comicId, replyToId: $replyToId, message: $message) {
                        id
                        message
                    }
                }
            `, {
                comicId: comicId,
                replyToId: replyTo || '0',
                message: content,
            });
            return 'ok';
        },

        likeComment: async (comicId, subId, commentId, isLike) => {
            await this.query(`
                mutation voteMessage($messageId: ID!, $up: Boolean!) {
                    voteMessage(messageId: $messageId, up: $up)
                }
            `, { messageId: commentId, up: isLike });
        },

        idMatch: "^(?:https?://[^/]+/comic/)?(\\d+)(?:[/?#].*)?$",

        onClickTag: (namespace, tag) => {
            return {
                action: "search",
                keyword: tag,
            };
        },

        link: {
            domains: ['komiic.com', 'komiic.cc', 'komiic.net', 'komiic.org'],
            linkToId: (url) => {
                let m = String(url).match(/\/comic\/(\d+)/);
                return m ? m[1] : null;
            }
        },
    }

    parseMessage(e) {
        if (!e || e.deleted) return null;
        return {
            userName: (e.account && e.account.nickname) || '匿名',
            avatar: e.account ? e.account.profileImageUrl : null,
            content: e.message,
            time: e.dateCreated,
            replyCount: 0,
            id: e.id,
            score: (e.upCount || 0) - (e.downCount || 0),
        };
    }

    /* ---------------- 图片票据 ---------------- */

    parseExpire(s) {
        if (!s) return 0;
        // GraphQL 返回纳秒精度，JS Date 解析会失败，截断到毫秒
        let fixed = String(s).replace(/(\.\d{3})\d+/, '$1');
        let t = new Date(fixed).getTime();
        return isNaN(t) ? 0 : t;
    }

    async getImageTicket(kid) {
        if (!kid) throw '无效的图片 ID';
        let now = Date.now();
        let cacheMinutes = parseInt(this.loadSetting('ticketCacheMinutes') || '8', 10);
        let margin = 60 * 1000;
        let cached = this._tickets[kid];
        if (cached && cached.exp - now > margin) {
            return cached.ticket;
        }

        let data = await this.query(`
            query getImageTicket($kid: String!) {
                getImageTicket(kid: $kid) { url ticket kid expiresAt }
            }
        `, { kid: kid });
        let t = data.getImageTicket;
        if (!t || !t.ticket) throw '无法获取图片票据';

        let exp = this.parseExpire(t.expiresAt);
        // expiresAt 解析失败时退化为按设置缓存
        if (!exp) exp = now + cacheMinutes * 60 * 1000;
        this._tickets[kid] = { ticket: t.ticket, exp: exp };
        return t.ticket;
    }
}
