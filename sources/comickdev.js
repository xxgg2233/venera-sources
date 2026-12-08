/**
 * Comick（https://comick.dev）漫画源
 *
 * ── 站点结构 ──────────────────────────────────────────────────────────────
 * · comick.dev 是 ComicK 的新前端：Next.js App Router + Cloudflare。
 *   页面数据在 RSC flight 流里（self.__next_f.push([1,"..."])），没有 __NEXT_DATA__，
 *   也没有旧站 comick.art 的 #sv-data 内嵌 JSON，因此**不做 HTML 抓取**。
 * · 所有数据都来自官方 JSON 接口 https://api.comick.dev （NestJS + fastify）。
 *   参数用 JSON Schema 校验，出错返回 {"statusCode":400,"message":..., "details":[...]}。
 * · robots.txt 里 Disallow: /api/ 针对的是站点自身的 /api 路由；这里用的是独立域名的
 *   公开接口域名，与 App 客户端一致。
 *
 * ── 接口（实测） ──────────────────────────────────────────────────────────
 * · 列表/搜索  GET /v1.0/search
 *     q=<关键词>        标题 + 简介匹配；q 为空等于“浏览全部”
 *     genres=<slug>     类型过滤，**可重复传参**（genres=a&genres=b 表示同时命中）；
 *                       逗号分隔、genres[]、genre=（单数）都会被忽略
 *     sort=             枚举 view | created_at | uploaded | rating | average_rating |
 *                       follow | user_follow_count
 *     status=1|2        1=连载中 2=已完结
 *     country=jp|kr|cn  国家/地区代码
 *     page / limit      limit 上限 50（另有 schema 允许 300）
 *     返回**裸数组**，没有 total，只能靠“本页条数 < limit”判断末页
 * · 分类表    GET /genre → [{id,name,slug,comic_count,group}]，共 130 个标签
 *     group 取值 Genre(31) / Theme(37) / theme(35) / genre(6) / Content(4) /
 *     Format(12) / demographic(5)，其中 theme 与 Theme 是两个不同分组，不能合并
 * · 首页聚合  GET /top?media_type=manga&type=trending
 *     返回 {rank[50], recentRank[20], news[60], completions[60],
 *           trending{7,30,90}, topFollowComics{7,30,90}, ...}，
 *     元素都带 hid / md_covers / md_comic_md_genres，可直接当列表卡片用
 * · 详情      GET /v1.0/comic/<slug 或 hid>
 *     {comic{id,hid,title,desc,parsed,status,country,year,chapter_count,
 *            md_covers,md_comic_md_genres,recommendations[30],...},
 *      authors[], artists[], langList[]}
 *     comic.recommendations[i].relates 即“相似推荐”，未登录也能拿到
 * · 章节      GET /v1.0/comic/<hid>/chapters?page=&limit=&lang=
 *     {chapters[{hid,chap,vol,title,lang,created_at,group_name[],...}], total}
 *     不传 lang 会**混排全部语言**（同一话会有 en/es/fr 多条），所以默认只取一种语言；
 *     limit 可到 2000，超过时按 total 翻页
 * · 图片      GET /chapter/<章节 hid>/get_images → [{b2key,w,h,name}]
 *     图片地址 = https://meo.comick.pictures/<b2key>（实测 200 image/jpeg，无需票据/Referer）
 *     注意 /chapter/<hid> 里的 md_images 恒为空，不能用来取图
 * · 评论      GET /comment/comic/<数字 id>?page=N
 *     {comments[{id,content,up_count,down_count,created_at,
 *                identities{traits{username,gravatar}}, other_comments[]}], total}
 *     每页 30 条；回复嵌在 other_comments 里。
 *     坑：/comment?comic_id=… 与 /comment?chapter_id=… 会**忽略参数**，返回全站最新
 *     评论流，不能用来做漫画评论；必须走 /comment/comic/<id>。
 *
 * ── 图片的残酷现实（2026-11 实测，别再去试官方接口了）──────────────────────
 * · 上面那个 get_images 现在对**几乎所有章节**都返回 []（HTTP 200，Content-Length: 2），
 *   加 Origin / 精确 Referer / 浏览器头 / ?t= 时间戳都一样，不是反爬也不是缓存。
 *   站点 footer 自己写着 “Comick is not a reading platform and does not host or
 *   provide links to copyrighted reading material.” —— 即它已退化成纯元数据站。
 *   只有极少数 group_name=["News"] 的章节还留着图。
 * · 所以取图分三段（loadEp）：
 *     ① 官方 get_images（有就用）；
 *     ② 姊妹站 comick.art 的旧快照：阅读页 https://comick.art/comic/<slug>/<hid>-chapter-<chap>-<lang>
 *        内嵌 <script id="sv-data">，chapter.images[].url 指向 cdn1/cdn2.comicknew.pictures，
 *        该 CDN 只认 Referer: https://comick.art/（不带就 403）；
 *     ③ 都没有就报“取不到圖片”，提示换一话或换源。
 * · 姊妹站的坑：
 *     - slug 可能不同（Berserk → 01-berserk），故用 /api/search?q=<标题> 按 hid 对齐；
 *     - **章节 hid 与主站不通用**，必须先用 /api/comics/<slug>/chapter-list?page=N 把
 *       “話號”翻译成姊妹站自己的 hid，直接拿主站 hid 拼链接必 404；
 *     - 話號也常有细微偏差（主站 0.01 / 姊妹站 0），故做最近邻匹配（容差 0.6）；
 *     - 章节表按最新在前，新章节在头部、老章节在尾部，故头 3 页 + 尾 3 页都扫；
 *     - 快照停在旧时间点，2025 年之后的新作品/新章节基本没图。实测发现页前 8 部漫画的
 *       首章覆盖 7/8，但久远或太新的章节仍会落空，这是上游限制，不是实现问题。
 *
 * ── 未实现 ────────────────────────────────────────────────────────────────
 * · 收藏 / 账号：站点登录走「网页认证桥」（直接 POST /auth/login 返回 403
 *   {"message":"Use the website authentication bridge"}），没有可用于脚本的
 *   邮箱密码换 token 的公开流程，故不做登录与收藏。
 * · 动漫：用户明确不需要，/anime 相关接口一律不接。
 * · 站点没有“卷”这一独立条目，vol 只是章节属性；见 showVolumes 设置。
 */

/** @type {import('./_venera_.js')} */
class ComickDev extends ComicSource {
    name = "Comick"
    key = "comickdev"
    version = "1.0.0"
    minAppVersion = "1.4.0"
    url = "https://comick.dev"

    settings = {
        chapterLang: {
            title: "章節語言",
            type: "select",
            options: [
                { value: "auto", text: "自動（優先英文，沒有再取全部）" },
                { value: "en", text: "英文" },
                { value: "es-419", text: "西班牙語（拉美）" },
                { value: "pt-br", text: "葡萄牙語（巴西）" },
                { value: "fr", text: "法語" },
                { value: "id", text: "印尼語" },
                { value: "vi", text: "越南語" },
                { value: "ru", text: "俄語" },
                { value: "ja", text: "日語" },
                { value: "zh", text: "中文" },
            ],
            default: "auto",
        },
        showVolumes: {
            title: "章節列表按卷分組",
            type: "switch",
            default: true,
        },
    }

    translation = {
        'zh_CN': {
            '章節語言': '章节语言',
            '章節列表按卷分組': '章节列表按卷分组',
            '自動（優先英文，沒有再取全部）': '自动（优先英文，没有再取全部）',
            '英文': '英文',
            '西班牙語（拉美）': '西班牙语（拉美）',
            '葡萄牙語（巴西）': '葡萄牙语（巴西）',
            '法語': '法语',
            '印尼語': '印尼语',
            '越南語': '越南语',
            '俄語': '俄语',
            '日語': '日语',
            '中文': '中文',
        },
        'zh_TW': {
            '章節語言': '章節語言',
            '章節列表按卷分組': '章節列表按卷分組',
            '自動（優先英文，沒有再取全部）': '自動（優先英文，沒有再取全部）',
        },
        'en': {
            '章節語言': 'Chapter language',
            '章節列表按卷分組': 'Group chapters by volume',
            '自動（優先英文，沒有再取全部）': 'Auto (English first, then all)',
            '英文': 'English',
            '西班牙語（拉美）': 'Spanish (LatAm)',
            '葡萄牙語（巴西）': 'Portuguese (BR)',
            '法語': 'French',
            '印尼語': 'Indonesian',
            '越南語': 'Vietnamese',
            '俄語': 'Russian',
            '日語': 'Japanese',
            '中文': 'Chinese',
        },
    }

    /* ---------------- 常量与工具 ---------------- */

    get apiUrl() {
        return 'https://api.comick.dev';
    }

    get imgUrl() {
        return 'https://meo.comick.pictures';
    }

    get siteUrl() {
        return 'https://comick.dev';
    }

    /**
     * 姊妹站（同一套数据库，仍保留章节图片）。
     * comick.dev 已在页脚声明「不是阅读平台、不托管版权内容」，
     * api.comick.dev 的 get_images 现在对任何章节都返回空数组，
     * 但 comick.art 的阅读页 #sv-data 里仍有 chapter.images（cdn1.comicknew.pictures）。
     */
    get artUrl() {
        return 'https://comick.art';
    }

    get ua() {
        return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    }

    get headers() {
        return {
            'Accept': 'application/json, text/plain, */*',
            'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7',
            'Origin': this.siteUrl,
            'Referer': this.siteUrl + '/',
            'User-Agent': this.ua,
        };
    }

    /**
     * 统一的 JSON GET。带一点容错：404 转成友好文案，400 把字段校验信息带出来。
     */
    async getJson(url) {
        let res = await Network.get(url, this.headers);
        if (res.status === 404) throw '內容不存在或已下架';
        if (res.status !== 200) {
            let msg = '';
            try {
                let j = JSON.parse(res.body);
                msg = j.message || '';
                if (!msg && j.details && j.details.length > 0) msg = j.details[0].message || '';
                if (Array.isArray(msg)) msg = msg.join(', ');
            } catch (e) { }
            throw `請求失敗 (HTTP ${res.status})${msg ? '：' + msg : ''}`;
        }
        try {
            return JSON.parse(res.body);
        } catch (e) {
            throw '接口返回了非 JSON 數據';
        }
    }

    /** 抓 HTML（给 comick.art 阅读页用） */
    async getText(url) {
        let h = this.headers;
        h['Accept'] = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
        let res = await Network.get(url, h);
        if (res.status !== 200) throw `請求失敗 (HTTP ${res.status})`;
        return res.body;
    }

    static statusText(s) {
        switch (Number(s)) {
            case 1: return '連載中';
            case 2: return '已完結';
            case 3: return '已停更';
            default: return '';
        }
    }

    static countryText(c) {
        const m = {
            jp: '日本', kr: '韓國', cn: '中國', tw: '台灣', hk: '香港',
            us: '美國', br: '巴西', th: '泰國', id: '印尼', vn: '越南',
            fr: '法國', de: '德國', es: '西班牙', it: '義大利', ru: '俄羅斯',
        };
        return m[String(c || '').toLowerCase()] || String(c || '').toUpperCase();
    }

    /** 2026-11-01T12:03:45.608Z → 2026-11-01 */
    static fmtTime(s) {
        if (!s) return '';
        let str = String(s);
        let m = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}`;
        return str;
    }

    static stripTags(html) {
        if (!html) return '';
        return String(html)
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/p>/gi, '\n')
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    /** 封面：md_covers[0].b2key → meo 图床；没有 b2key 时退回 mangadex 原始地址 */
    coverUrl(c) {
        let covers = c && c.md_covers;
        if (Array.isArray(covers) && covers.length > 0) {
            let hit = covers.find(x => x && x.b2key);
            if (hit) return `${this.imgUrl}/${hit.b2key}`;
            let md = covers.find(x => x && x.gpurl);
            if (md) return md.gpurl;
        }
        return '';
    }

    /** 把 md_comic_md_genres 拆成 [{name,slug,group}] */
    static genreList(c) {
        let out = [];
        let arr = (c && c.md_comic_md_genres) || [];
        if (!Array.isArray(arr)) return out;
        arr.forEach(g => {
            let m = g && g.md_genres;
            if (m && m.name) out.push({ name: m.name, slug: m.slug, group: m.group || '' });
        });
        return out;
    }

    /**
     * /v1.0/search 的列表项经常没有 md_comic_md_genres，只有数字 genres[]，
     * 所以拉一次 /genre 建 id → 名称表并缓存（进程内只请求一次）。
     */
    async ensureGenres() {
        if (this._genreMap) return this._genreMap;
        let map = {};
        try {
            let list = await this.getJson(`${this.apiUrl}/genre`);
            (list || []).forEach(g => {
                if (g && g.id) map[g.id] = { name: g.name, slug: g.slug, group: g.group || '' };
            });
        } catch (e) { }
        this._genreMap = map;
        return map;
    }

    genreTags(ids) {
        let out = [];
        if (!Array.isArray(ids) || !this._genreMap) return out;
        ids.forEach(id => {
            let g = this._genreMap[id];
            if (g) out.push(g);
        });
        return out;
    }

    /** 统一取类型：优先关系字段，退回数字 id 表 */
    comicGenres(c) {
        let list = ComickDev.genreList(c);
        if (list.length > 0) return list;
        return this.genreTags(c && c.genres);
    }

    /** hid → 数字 id（评论接口只认数字 id），带缓存 */
    async numericId(hid) {
        this._idCache = this._idCache || {};
        if (this._idCache[hid]) return this._idCache[hid];
        let data = await this.getJson(`${this.apiUrl}/v1.0/comic/${encodeURIComponent(hid)}`);
        let n = data && data.comic && data.comic.id;
        if (n) this._idCache[hid] = n;
        return n;
    }

    parseComic(c) {
        if (!c) return null;
        let genres = this.comicGenres(c);
        let extra = [];
        if (c.country) extra.push(ComickDev.countryText(c.country));
        if (c.status) extra.push(ComickDev.statusText(c.status));
        if (c.year) extra.push(`${c.year} 年`);
        if (c.last_chapter) extra.push(`至第 ${c.last_chapter} 話`);
        return {
            id: c.hid,
            title: c.title,
            subTitle: genres.slice(0, 3).map(g => g.name).join(' / '),
            cover: this.coverUrl(c),
            tags: genres.map(g => g.name),
            description: extra.join(' · '),
            updateTime: c.uploaded_at ? ComickDev.fmtTime(c.uploaded_at) : '',
            stars: null,
        };
    }

    parseComicList(list) {
        if (!Array.isArray(list)) return [];
        let out = [];
        list.forEach(c => {
            let v = this.parseComic(c);
            if (v && v.id) out.push(v);
        });
        return out;
    }

    /* ---------------- 分类数据（/genre 全量 130 个标签） ---------------- */

    static genreGroups = [
        { name: "題材", items: [
            ["romance", "戀愛"], ["comedy", "喜劇"], ["drama", "劇情"], ["fantasy", "奇幻"],
            ["slice-of-life", "日常"], ["action", "動作"], ["adventure", "冒險"], ["yaoi", "耽美(BL)"],
            ["sci-fi", "科幻"], ["historical", "歷史"], ["mystery", "懸疑"], ["psychological", "心理"],
            ["yuri", "百合(GL)"], ["tragedy", "悲劇"], ["horror", "恐怖"], ["isekai", "異世界"],
            ["sports", "運動"], ["thriller", "驚悚"], ["mecha", "機戰"], ["crime", "犯罪"],
            ["philosophical", "哲學"], ["adult", "成人"], ["mature", "成熟"], ["medical", "醫療"],
            ["wuxia", "武俠"], ["superhero", "超級英雄"], ["magical-girls", "魔法少女"], ["gender-bender", "性轉"],
            ["shounen-ai", "耽美"], ["hentai", "成人(18禁)"], ["shoujo-ai", "百合"],
        ] },
        { name: "主題", items: [
            ["school-life", "校園"], ["supernatural", "超自然"], ["music", "音樂"], ["magic", "魔法"],
            ["monsters", "魔物"], ["martial-arts", "武術"], ["animals", "動物"], ["harem", "後宮"],
            ["reincarnation", "轉生"], ["demons", "惡魔"], ["military", "軍事"], ["office-workers", "上班族"],
            ["survival", "生存"], ["video-games", "電子遊戲"], ["delinquents", "不良"], ["crossdressing", "偽娘"],
            ["monster-girls", "魔物娘"], ["time-travel", "時空穿越"], ["ghosts", "幽靈"], ["cooking", "料理"],
            ["loli", "蘿莉"], ["incest", "近親"], ["aliens", "外星人"], ["police", "警察"],
            ["samurai", "武士"], ["genderswap", "性轉換"], ["vampires", "吸血鬼"], ["mafia", "黑手黨"],
            ["villainess", "惡役千金"], ["post-apocalyptic", "末日"], ["shota", "正太"], ["gyaru", "辣妹"],
            ["reverse-harem", "逆後宮"], ["ninja", "忍者"], ["zombies", "殭屍"], ["traditional-games", "傳統遊戲"],
            ["virtual-reality", "虛擬實境"],
        ] },
        { name: "情境", items: [
            ["school", "校園生活"], ["anthropomorphic", "擬人"], ["parody", "戲仿"], ["adult-cast", "成人角色"],
            ["super-power", "超能力"], ["space", "太空"], ["mythology", "神話"], ["idols-female", "女性偶像"],
            ["mahou-shoujo", "變身少女"], ["educational", "教育"], ["urban-fantasy", "都市奇幻"], ["strategy-game", "策略遊戲"],
            ["team-sports", "團隊運動"], ["gag-humor", "惡搞搞笑"], ["cgdct", "少女日常"], ["detective", "偵探"],
            ["workplace", "職場"], ["racing", "競速"], ["iyashikei", "治癒系"], ["video-game", "電子遊戲(單)"],
            ["idols-male", "男性偶像"], ["vampire", "吸血鬼(單)"], ["pets", "寵物"], ["performing-arts", "表演藝術"],
            ["childcare", "育兒"], ["combat-sports", "格鬥運動"], ["high-stakes-game", "高風險遊戲"], ["love-polygon", "三角戀"],
            ["love-status-quo", "戀愛現狀"], ["magical-sex-shift", "魔法性轉"], ["mahjong", "麻將"], ["organized-crime", "組織犯罪"],
            ["otaku-culture", "宅文化"], ["visual-arts", "視覺藝術"], ["showbiz", "演藝圈"],
        ] },
        { name: "題材·其他", items: [
            ["avant-garde", "前衛"], ["suspense", "懸疑(單)"], ["gourmet", "美食"], ["boys-love", "耽美(單)"],
            ["erotica", "情色"], ["girls-love", "百合(單)"],
        ] },
        { name: "內容", items: [
            ["ecchi", "擦邊"], ["gore", "血腥"], ["sexual-violence", "性暴力"], ["smut", "情色描寫"],
        ] },
        { name: "形式", items: [
            ["oneshot", "短篇"], ["long-strip", "條漫"], ["web-comic", "網路漫畫"], ["full-color", "全彩"],
            ["doujinshi", "同人誌"], ["adaptation", "改編"], ["anthology", "合集"], ["4-koma", "四格"],
            ["user-created", "用戶創作"], ["award-winning", "獲獎"], ["official-colored", "官方上色"], ["fan-colored", "粉絲上色"],
        ] },
        { name: "受眾", items: [
            ["kids", "兒童"], ["shounen", "少年"], ["seinen", "青年"], ["shoujo", "少女"],
            ["josei", "女性"],
        ] },
    ]

    /**
     * 「專題」虚拟分类：发现页分区点「查看更多」跳到这里，
     * 用 /v1.0/search 的 sort / status 复刻对应榜单（支持真实翻页）。
     */
    static virtuals = {
        "__rank": { title: "人氣排行", sort: "follow" },
        "__trend": { title: "本週熱門", sort: "view" },
        "__updated": { title: "最新更新", sort: "uploaded" },
        "__new": { title: "最新收錄", sort: "created_at" },
        "__completed": { title: "已完結", sort: "follow", status: 2 },
        "__rating": { title: "高分推薦", sort: "rating" },
    }

    /** /v1.0/search 的封装：genres 用重复参数，比逗号/数组写法可靠 */
    async searchApi(opts) {
        let o = opts || {};
        let params = ['q=' + encodeURIComponent(o.q || '')];
        params.push('page=' + (o.page && o.page > 0 ? Math.floor(o.page) : 1));
        params.push('limit=' + (o.limit || 20));
        if (o.sort) params.push('sort=' + encodeURIComponent(o.sort));
        if (o.status) params.push('status=' + o.status);
        if (o.country) params.push('country=' + encodeURIComponent(o.country));
        (o.genres || []).forEach(g => {
            if (g) params.push('genres=' + encodeURIComponent(g));
        });
        let data = await this.getJson(`${this.apiUrl}/v1.0/search?${params.join('&')}`);
        return Array.isArray(data) ? data : [];
    }

    /* ---------------- 探索 ---------------- */

    static sortOptions = [
        "follow-追隨最多",
        "view-瀏覽最多",
        "uploaded-最近更新",
        "created_at-最新收錄",
        "rating-評分最高",
        "average_rating-平均評分",
    ]

    static statusOptions = [
        "-全部",
        "1-連載中",
        "2-已完結",
    ]

    static countryOptions = [
        "-全部",
        "jp-日本",
        "kr-韓國",
        "cn-中國",
        "tw-台灣",
        "br-巴西",
        "th-泰國",
    ]

    explore = [
        {
            title: "Comick",
            type: "multiPartPage",
            load: async () => {
                let top = null;
                // /top 是聚合大包（1MB+），5 分钟内复用同一份，避免每次进发现页都重下
                let now = Date.now();
                if (this._topCache && now - this._topCache.time < 5 * 60 * 1000) {
                    top = this._topCache.data;
                } else {
                    try {
                        top = await this.getJson(`${this.apiUrl}/top?media_type=manga&type=trending`);
                        this._topCache = { time: now, data: top };
                    } catch (e) {
                        top = null;
                    }
                }
                await this.ensureGenres();
                let t7 = (top && top.trending && top.trending['7']) || [];

                let sections = await Promise.all([
                    this.exploreSection("人氣排行", async () => this.parseComicList((top.rank || []).slice(0, 24)),
                        { page: "category", attributes: { category: "專題", param: "__rank" } }),

                    this.exploreSection("本週熱門", async () => this.parseComicList(t7.slice(0, 24)),
                        { page: "category", attributes: { category: "專題", param: "__trend" } }),

                    this.exploreSection("最新更新", async () => this.parseComicList((top.news || []).slice(0, 24)),
                        { page: "category", attributes: { category: "專題", param: "__updated" } }),

                    this.exploreSection("近期新作", async () => this.parseComicList((top.recentRank || []).slice(0, 20)),
                        { page: "category", attributes: { category: "專題", param: "__new" } }),

                    this.exploreSection("已完結", async () => this.parseComicList((top.completions || []).slice(0, 24)),
                        { page: "category", attributes: { category: "專題", param: "__completed" } }),

                    this.exploreSection("高分推薦", async () => {
                        let list = await this.searchApi({ page: 1, limit: 24, sort: "rating" });
                        return this.parseComicList(list);
                    }, { page: "category", attributes: { category: "專題", param: "__rating" } }),
                ]);

                // /top 偶尔会整体失败，退化成纯 search 的分区，避免发现页空白
                let ok = sections.filter(s => s !== null);
                if (ok.length === 0) {
                    ok = [
                        await this.exploreSection("人氣排行", async () => this.parseComicList(
                            await this.searchApi({ page: 1, limit: 24, sort: "follow" })), null),
                        await this.exploreSection("最新更新", async () => this.parseComicList(
                            await this.searchApi({ page: 1, limit: 24, sort: "uploaded" })), null),
                    ].filter(s => s !== null);
                }
                return ok;
            }
        },
    ]

    /** 单个分区出错不影响整页 */
    async exploreSection(title, loader, viewMore) {
        try {
            let comics = await loader();
            if (!comics || comics.length === 0) return null;
            return { title: title, comics: comics, viewMore: viewMore || null };
        } catch (e) {
            return null;
        }
    }

    /* ---------------- 分类 ---------------- */

    category = (() => {
        let parts = [{
            name: "專題",
            type: "fixed",
            categories: ["人氣排行", "本週熱門", "最新更新", "最新收錄", "已完結", "高分推薦"],
            categoryParams: ["__rank", "__trend", "__updated", "__new", "__completed", "__rating"],
            itemType: "category",
        }];
        let seen = {};
        ComickDev.genreGroups.forEach(g => {
            let cats = [], params = [];
            g.items.forEach(it => {
                let slug = it[0], zh = it[1];
                if (seen[zh]) return;
                seen[zh] = 1;
                cats.push(zh);
                params.push(slug);
            });
            if (cats.length > 0) {
                parts.push({
                    name: g.name,
                    type: "fixed",
                    categories: cats,
                    categoryParams: params,
                    itemType: "category",
                });
            }
        });
        return { title: "Comick", enableRankingPage: true, parts: parts };
    })()

    categoryComics = {
        load: async (category, param, options, page) => {
            let key = param || category;
            let sort = (options && options[0]) || 'uploaded';
            let status = (options && options[1]) || null;
            let country = (options && options[2]) || null;
            await this.ensureGenres();

            if (ComickDev.virtuals[key]) {
                let conf = ComickDev.virtuals[key];
                if (!options || !options[0]) sort = conf.sort;
                if (!options || !options[1]) status = conf.status || null;
                let list = await this.searchApi({ page: page, limit: 30, sort: sort, status: status, country: country });
                return { comics: this.parseComicList(list), maxPage: list.length >= 30 ? 9999 : page };
            }

            let list = await this.searchApi({
                page: page,
                limit: 30,
                sort: sort,
                status: status,
                country: country,
                genres: key ? [key] : [],
            });
            return { comics: this.parseComicList(list), maxPage: list.length >= 30 ? 9999 : page };
        },

        optionList: [
            {
                options: ComickDev.sortOptions,
                notShowWhen: null,
                showWhen: null,
            },
            {
                options: ComickDev.statusOptions,
                notShowWhen: null,
                showWhen: null,
            },
            {
                options: ComickDev.countryOptions,
                notShowWhen: null,
                showWhen: null,
            },
        ],

        ranking: {
            options: [
                "follow-追隨最多",
                "view-瀏覽最多",
                "rating-評分最高",
                "uploaded-最近更新",
            ],
            load: async (option, page) => {
                await this.ensureGenres();
                let list = await this.searchApi({ page: page, limit: 24, sort: option });
                return { comics: this.parseComicList(list), maxPage: list.length >= 24 ? 9999 : page };
            }
        }
    }

    /* ---------------- 搜索 ---------------- */

    search = {
        load: async (keyword, options, page) => {
            let q = (keyword || '').trim();
            if (q === '') return { comics: [], maxPage: 1 };
            await this.ensureGenres();
            let list = await this.searchApi({ q: q, page: page, limit: 20 });
            return {
                comics: this.parseComicList(list),
                maxPage: list.length >= 20 ? 9999 : page,
            };
        },

        optionList: []
    }

    /* ---------------- 章节 ---------------- */

    /**
     * 抓章节：默认只取一种语言（不同语言的同一话会重复出现）。
     * limit 支持到 2000，超过这个量再按页翻。
     */
    async fetchChapterPages(hid, lang) {
        // limit 支持到 2000，实测 One Piece 3107 条 / 2 次请求就能取完
        const PAGE = 2000;
        let out = [], seen = {};
        for (let page = 1; page <= 3; page++) {
            let url = `${this.apiUrl}/v1.0/comic/${encodeURIComponent(hid)}/chapters?page=${page}&limit=${PAGE}`;
            if (lang) url += `&lang=${encodeURIComponent(lang)}`;
            let data = await this.getJson(url);
            let arr = (data && data.chapters) || [];
            arr.forEach(c => {
                if (c && c.hid && !seen[c.hid]) {
                    seen[c.hid] = 1;
                    out.push(c);
                }
            });
            let total = (data && data.total) || 0;
            if (arr.length < PAGE) break;
            if (total && out.length >= total) break;
        }
        return out;
    }

    /**
     * 章节 id：JS 对象的「整数样子」键会被引擎按数值重排，
     * 而 comick 有一部分 hid 是纯数字（如 72861），直接用 hid 做键会让章节顺序乱掉。
     * 因此统一加 "<序号>_" 前缀，保证键是非整数串、顺序即插入顺序；loadEp 再把前缀剥掉。
     */
    static epKey(i, hid) {
        return `${i}_${hid}`;
    }

    static epHid(key) {
        let s = String(key || '');
        let i = s.indexOf('_');
        if (i > 0 && /^\d+$/.test(s.slice(0, i))) {
            let hid = s.slice(i + 1);
            if (hid.length > 0) return hid;
        }
        return s;
    }

    /** 同一话有多个汉化组/语言时只留一条：优先英文，其次日文 */
    dedupeChapters(list) {
        let prio = { en: 0, ja: 1, 'es-419': 2, 'pt-br': 3 };
        let w = {};
        let keys = [];
        list.forEach(c => {
            let k = `${c.vol || ''}|${c.chap || ''}`;
            if (!w[k]) {
                w[k] = c;
                keys.push(k);
            } else {
                let a = prio[w[k].lang], b = prio[c.lang];
                if (a === undefined) a = 9;
                if (b === undefined) b = 9;
                if (b < a) w[k] = c;
            }
        });
        return keys.map(k => w[k]);
    }

    async fetchChapters(hid) {
        let pref = this.loadSetting('chapterLang') || 'auto';
        this._chaptersCache = this._chaptersCache || {};
        let ck = `${hid}|${pref}`;
        if (this._chaptersCache[ck]) return this._chaptersCache[ck];
        let list = [];
        if (pref === 'auto') {
            list = await this.fetchChapterPages(hid, 'en');
            if (list.length === 0) list = await this.fetchChapterPages(hid, null);
        } else {
            list = await this.fetchChapterPages(hid, pref);
            if (list.length === 0) list = await this.fetchChapterPages(hid, null);
        }
        let out = this.dedupeChapters(list);
        this._chaptersCache[ck] = out;
        // 顺手记下每话的 chap/vol/lang，loadEp 回退到姊妹站时要用
        this._metaCache = this._metaCache || {};
        out.forEach(c => {
            if (c && c.hid) this._metaCache[c.hid] = { chap: c.chap, vol: c.vol, lang: c.lang };
        });
        return out;
    }

    /** comicId 可能是 slug 也可能是 hid；姊妹站 URL 只认 slug，章节接口只认 hid */
    async comicIdentity(comicId) {
        this._identCache = this._identCache || {};
        if (this._identCache[comicId]) return this._identCache[comicId];
        let id = { slug: null, hid: null, title: null };
        try {
            let data = await this.getJson(`${this.apiUrl}/v1.0/comic/${encodeURIComponent(comicId)}`);
            let c = data && data.comic;
            if (c) {
                id.slug = c.slug || null;
                id.hid = c.hid || null;
                id.title = c.title || null;
                if (c.hid) this._identCache[c.hid] = id;
                if (c.slug) this._identCache[c.slug] = id;
            }
        } catch (e) { }
        if (!id.slug && String(comicId).indexOf('-') >= 0) id.slug = comicId;
        if (!id.hid) id.hid = comicId;
        this._identCache[comicId] = id;
        return id;
    }

    async comicSlug(comicId) {
        let id = await this.comicIdentity(comicId);
        return id.slug;
    }

    /** 取单话在姊妹站的 chap/vol/lang（优先用这次会话里抓过的章节表） */
    async chapterMeta(comicId, hid) {
        this._metaCache = this._metaCache || {};
        if (this._metaCache[hid]) return this._metaCache[hid];
        try {
            let id = await this.comicIdentity(comicId);
            let list = await this.fetchChapters(id.hid || comicId);
            list.forEach(c => {
                if (c && c.hid) this._metaCache[c.hid] = { chap: c.chap, vol: c.vol, lang: c.lang };
            });
        } catch (e) { }
        return this._metaCache[hid] || null;
    }

    /**
     * 姊妹站的 slug 可能和主站不同（例如 Berserk 在 art 上是 01-berserk），
     * 用 art 的搜索接口按 hid 对齐一次，找不到就用主站 slug 硬试。
     */
    async artSlug(comicId) {
        let id = await this.comicIdentity(comicId);
        let key = id.hid || id.slug || comicId;
        this._artSlugCache = this._artSlugCache || {};
        if (this._artSlugCache[key] !== undefined) return this._artSlugCache[key];
        let out = null;
        let q = id.title || id.slug || '';
        if (q) {
            try {
                let data = await this.getJson(`${this.artUrl}/api/search?q=${encodeURIComponent(q)}`);
                let list = (data && data.data) || [];
                for (let c of list) {
                    if (c && ((id.hid && c.hid === id.hid) || (id.slug && c.slug === id.slug))) {
                        out = c.slug;
                        break;
                    }
                }
            } catch (e) { }
        }
        if (!out) out = id.slug || null;
        this._artSlugCache[key] = out;
        return out;
    }

    /**
     * 姊妹站的章节表（按章节倒序），用来把「話號」翻译成 art 自己的 hid。
     * 两个站的 hid 并不通用，直接拿主站 hid 拼 art 链接会 404。
     */
    /** 拉 art 章节表的某一页，按页号缓存。 */
    async loadArtPage(slug, e, page) {
        let data = null;
        try {
            data = await this.getJson(`${this.artUrl}/api/comics/${encodeURIComponent(slug)}/chapter-list?page=${page}`);
        } catch (err) {
            e.pages[page] = true;
            if (page === 1) e.last = 1;
            return;
        }
        let items = (data && data.data) || [];
        e.pages[page] = true;
        if (page === 1) e.last = (data && data.pagination && data.pagination.last_page) || 1;
        for (let it of items) e.items.push(it);
    }

    /**
     * 取 art 的章节表。章节表按「最新在前」排，所以新章节在头部、老章节在尾部；
     * `head` 读前几页，`tail` 读后几页（老漫画的新一话常常话号很小）。
     */
    async artChapters(slug, opt) {
        this._artChapters = this._artChapters || {};
        let e = this._artChapters[slug];
        if (!e) e = this._artChapters[slug] = { items: [], pages: {}, last: null, time: 0 };
        if (Date.now() - e.time > 30 * 60000) {
            e.items = [];
            e.pages = {};
            e.last = null;
            e.time = Date.now();
        }
        let o = opt || { head: 3 };
        let want = [];
        if (o.head) for (let p = 1; p <= o.head; p++) want.push(p);
        if (o.tail) {
            if (e.last === null) await this.loadArtPage(slug, e, 1);
            let last = e.last || 1;
            for (let p = last; p > Math.max(0, last - o.tail); p--) want.push(p);
        }
        for (let p of want) {
            if (e.pages[p]) continue;
            if (e.last !== null && p > e.last) continue;
            await this.loadArtPage(slug, e, p);
        }
        return e.items;
    }

    /** 在 art 的章节表里按「話號 + 語言」找出对应的 art 章节（hid + 语言）。 */
    async artHid(slug, meta) {
        let want = parseFloat(meta.chap);
        if (isNaN(want)) return null;
        let pool = [];
        let scan = items => {
            for (let i of items) if (i && !isNaN(parseFloat(i.chap))) pool.push(i);
            return pool.some(i => Math.abs(parseFloat(i.chap) - want) < 1e-6);
        };
        if (!scan(await this.artChapters(slug, { head: 3 }))) {
            scan(await this.artChapters(slug, { tail: 3 }));
        }
        if (pool.length === 0) return null;
        // 两站的话号常有细微偏差（例如主站 0.01 / 姊妹站 0），先求精确匹配，再退到最近邻
        let exact = pool.filter(i => Math.abs(parseFloat(i.chap) - want) < 1e-6);
        let cands = exact;
        if (cands.length === 0) {
            let best = Infinity;
            for (let i of pool) best = Math.min(best, Math.abs(parseFloat(i.chap) - want));
            if (best > 0.6) return null;
            cands = pool.filter(i => Math.abs(Math.abs(parseFloat(i.chap) - want) - best) < 1e-6);
        }
        let pick = cands.find(i => i.lang === meta.lang) || cands.find(i => i.lang === 'en') || cands[0];
        return { hid: pick.hid || null, lang: pick.lang || meta.lang || 'en' };
    }

    /**
     * 从 comick.art 阅读页的 #sv-data 里取图片地址。
     * 页面结构：<script id="sv-data" type="application/json">{chapter:{images:[{url,...}]}}</script>
     */
    async artImages(comicId, hid) {
        let slug = await this.artSlug(comicId);
        if (!slug) return [];
        let meta = await this.chapterMeta(comicId, hid);
        if (!meta || !meta.chap) return [];
        let lang = meta.lang || 'en';
        let styles = meta.vol ? ['volume', 'chapter'] : ['chapter', 'volume'];
        let hids = [];
        try {
            let mapped = await this.artHid(slug, meta);
            if (mapped && mapped.hid) hids.push(mapped);
        } catch (e) { }
        if (!hids.some(h => h.hid === hid)) hids.push({ hid: hid, lang: lang });
        for (let h of hids) {
            for (let st of styles) {
                let url = `${this.artUrl}/comic/${slug}/${h.hid}-${st}-${meta.chap}-${h.lang}`;
                let html = null;
                try {
                    html = await this.getText(url);
                } catch (e) {
                    continue;
                }
                let m = html.match(/<script id="sv-data"[^>]*>([\s\S]*?)<\/script>/);
                if (!m) continue;
                let sv = null;
                try {
                    sv = JSON.parse(m[1]);
                } catch (e) {
                    continue;
                }
                let imgs = (sv && sv.chapter && sv.chapter.images) || [];
                let urls = imgs.map(i => i && (i.url || i.s)).filter(u => u);
                if (urls.length > 0) return urls;
            }
        }
        return [];
    }

    static chapNum(c) {
        let n = parseFloat(c && c.chap);
        return isNaN(n) ? 999999 : n;
    }

    static chapName(c) {
        let chap = c.chap === null || c.chap === undefined || c.chap === '' ? '' : String(c.chap);
        let name = chap ? `第${chap}話` : '無題';
        let title = c.title ? String(c.title).trim() : '';
        if (title && title.length > 0 && title !== chap && title !== name) {
            if (title.length > 40) title = title.slice(0, 40) + '…';
            name += ` · ${title}`;
        }
        return name;
    }

    /** 章节 Map；全部都有卷号且卷数合理时返回分组结构（Venera 会显示成标签页） */
    buildChapterMap(chapters) {
        let sorted = chapters.slice().sort((a, b) => {
            let d = ComickDev.chapNum(a) - ComickDev.chapNum(b);
            if (d !== 0) return d;
            let va = parseFloat(a.vol), vb = parseFloat(b.vol);
            if (isNaN(va)) va = 0;
            if (isNaN(vb)) vb = 0;
            return va - vb;
        });

        let showVol = this.loadSetting('showVolumes') !== false;
        let vols = {};
        let allHaveVol = sorted.length > 0;
        sorted.forEach(c => {
            if (c.vol === null || c.vol === undefined || String(c.vol) === '') allHaveVol = false;
            else vols[String(c.vol)] = 1;
        });
        let volCount = Object.keys(vols).length;

        if (showVol && allHaveVol && volCount >= 2 && volCount <= 40 && sorted.length <= 1500) {
            let map = {};
            sorted.forEach((c, i) => {
                let g = `卷${c.vol}`;
                if (!map[g]) map[g] = {};
                map[g][ComickDev.epKey(i, c.hid)] = ComickDev.chapName(c);
            });
            return map;
        }

        let flat = {};
        sorted.forEach((c, i) => { flat[ComickDev.epKey(i, c.hid)] = ComickDev.chapName(c); });
        return flat;
    }

    /* ---------------- 漫画详情 ---------------- */

    comic = {
        loadInfo: async (id) => {
            let data = await this.getJson(`${this.apiUrl}/v1.0/comic/${encodeURIComponent(id)}`);
            let c = data && data.comic;
            if (!c) throw '漫畫不存在或已下架';

            let chapters = [];
            try {
                chapters = await this.fetchChapters(c.hid);
            } catch (e) {
                chapters = [];
            }
            let chapterMap = this.buildChapterMap(chapters);

            // 推荐：详情接口自带 recommendations（relates 就是目标漫画），未登录也能拿
            let recommend = [];
            try {
                let recs = c.recommendations || [];
                let items = [];
                recs.forEach(r => {
                    let rel = r && r.relates;
                    if (rel && rel.hid && rel.hid !== c.hid) items.push(rel);
                });
                recommend = this.parseComicList(items.slice(0, 12));
            } catch (e) {
                recommend = [];
            }

            // 标签：按接口给的 group 归类
            await this.ensureGenres();
            let genres = this.comicGenres(c);
            let tags = {};
            let authors = (data.authors || []).map(a => a.name).filter(x => !!x);
            let artists = (data.artists || []).map(a => a.name).filter(x => !!x);
            if (authors.length > 0) tags['作者'] = authors;
            if (artists.length > 0) tags['作畫'] = artists;

            let byGroup = (names) => genres.filter(g => names.indexOf(String(g.group).toLowerCase()) >= 0).map(g => g.name);
            let mainGenres = byGroup(['genre']);
            let theme = byGroup(['theme']);
            let format = byGroup(['format']);
            let content = byGroup(['content']);
            let demo = byGroup(['demographic']);
            if (mainGenres.length > 0) tags['題材'] = mainGenres;
            if (theme.length > 0) tags['主題'] = theme;
            if (format.length > 0) tags['形式'] = format;
            if (content.length > 0) tags['內容'] = content;
            if (demo.length > 0) tags['受眾'] = demo;
            else if (data.demographic) tags['受眾'] = [String(data.demographic)];

            let meta = [];
            if (c.status) meta.push(ComickDev.statusText(c.status));
            if (c.country) meta.push(ComickDev.countryText(c.country));
            if (c.year) meta.push(`${c.year} 年`);
            if (c.chapter_count) meta.push(`共 ${chapters.length > 0 ? chapters.length : c.chapter_count} 話`);
            if (c.bayesian_rating) meta.push(`評分 ${Number(c.bayesian_rating).toFixed(2)}`);
            if (c.user_follow_count) meta.push(`追隨 ${c.user_follow_count}`);
            if (c.rating_count) meta.push(`評分人數 ${c.rating_count}`);
            if (c.content_rating) tags['分級'] = [String(c.content_rating)];

            let desc = [];
            if (meta.length > 0) desc.push(meta.join(' · '));
            let text = c.desc || ComickDev.stripTags(c.parsed);
            if (text) {
                desc.push('');
                desc.push(String(text).trim());
            }

            // 最后更新时间取章节里最新的一条
            let lastUpdate = '';
            chapters.forEach(ch => {
                let t = ch.updated_at || ch.created_at;
                if (t && t > lastUpdate) lastUpdate = t;
            });

            return {
                title: c.title,
                cover: this.coverUrl(c),
                description: desc.join('\n'),
                tags: tags,
                chapters: chapterMap,
                isFavorite: false,
                recommend: recommend,
                updateTime: ComickDev.fmtTime(lastUpdate),
                uploadTime: '',
                stars: null,
                url: `${this.siteUrl}/comic/${c.slug}`,
            };
        },

        loadEp: async (comicId, epId) => {
            let hid = ComickDev.epHid(epId);
            // 1) 官方接口：只是少数「News」类章节还有图，绝大多数返回 []
            let list = [];
            try {
                let data = await this.getJson(`${this.apiUrl}/chapter/${encodeURIComponent(hid)}/get_images`);
                list = Array.isArray(data) ? data : [];
            } catch (e) {
                list = [];
            }
            let images = list.filter(i => i && i.b2key).map(i => `${this.imgUrl}/${i.b2key}`);
            if (images.length > 0) return { images: images };

            // 2) 回退姊妹站 comick.art 的阅读页
            let art = await this.artImages(comicId, hid);
            if (art.length > 0) return { images: art };

            throw '本話取不到圖片：comick 官方已不托管圖片，姊妹站也沒有這一話（多半是外鏈章節，如 MangaPlus），請換一話試試';
        },

        onImageLoad: async (url) => {
            // cdn1.comicknew.pictures 只认姊妹站的 referer，meo.comick.pictures 认主站
            let u = typeof url === 'string' ? url : ((url && (url.url || url.image)) || '');
            let referer = u.indexOf('comicknew.pictures') >= 0 ? this.artUrl + '/' : this.siteUrl + '/';
            return {
                headers: {
                    'User-Agent': this.ua,
                    'Referer': referer,
                    'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
                },
            };
        },

        loadComments: async (comicId, subId, page, replyTo) => {
            // 回复：Venera 用 replyTo 请求楼中楼，这里直接用首页拉到的 other_comments 缓存
            if (replyTo) {
                let cached = (this._replies && this._replies[replyTo]) || [];
                return {
                    comments: cached.map(c => ComickDev.parseComment(c)),
                    maxPage: 1,
                };
            }
            let nid = await this.numericId(comicId);
            if (!nid) return { comments: [], maxPage: 1 };
            let data = await this.getJson(`${this.apiUrl}/comment/comic/${nid}?page=${page}`);
            let list = (data && data.comments) || [];
            this._replies = this._replies || {};
            list.forEach(c => {
                if (c && c.other_comments && c.other_comments.length > 0) this._replies[c.id] = c.other_comments;
            });
            let total = (data && data.total) || 0;
            return {
                comments: list.map(c => ComickDev.parseComment(c)).filter(c => c !== null),
                maxPage: total > 30 ? Math.ceil(total / 30) : 1,
            };
        },

        idMatch: "^(?:https?://[^/]+/comic/)?([A-Za-z0-9_\\-.]{4,})(?:[/?#].*)?$",

        onClickTag: (namespace, tag) => {
            return {
                action: "search",
                keyword: tag,
            };
        },

        link: {
            domains: ['comick.dev', 'comick.io', 'comick.art', 'comick.fun'],
            linkToId: (url) => {
                let m = String(url).match(/\/comic\/([^/?#]+)/);
                return m ? m[1] : null;
            }
        },
    }

    static parseComment(c) {
        if (!c) return null;
        let ident = c.identities || {};
        let traits = ident.traits || {};
        return {
            userName: traits.username || '匿名',
            avatar: traits.gravatar || null,
            content: c.content || '',
            time: c.created_at || '',
            replyCount: (c.other_comments || []).length,
            id: c.id,
            score: (c.up_count || 0) - (c.down_count || 0),
        };
    }
}