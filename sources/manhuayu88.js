/** @type {import('./_venera_.js')} */

/*
 * 漫画鱼（manhuayu88.com）
 *
 * 数据入口
 * - 站点是服务端渲染的 PHP 模板（Bulma），没有 JSON API，全部靠解析 HTML。
 * - 列表页：/category/area|theme|state|order/{value}[/page/N]（30 条一页，可自由组合分段）
 *           /update、/ranking（各自只有第 1 页，没有分页）
 * - 搜索： GET /search?q=关键词（POST 会 403），最多返回 30 条，**站内就没有分页**
 * - 详情： /{comicId} 一次返回全部章节（例如 /9197 一次给 904 章）
 * - 图片： /{comicId}/{n}.html 页面里内联 `params = '...'`，是 AES-128-CBC 加密串
 *
 * 关键机制：章节图片
 * - 密文算法：base64 → 前 16 字节 IV + 密文，AES-128-CBC / PKCS7，key 固定 "5V&RoR%Jf@pJPydF"
 * - 注意 params 是 JS 单引号字符串字面量，里面有 `\/`、`\u002b` 这类转义，
 *   必须先按 JS 语义还原再 base64 解码，否则长度对不上（wrong final block length）。
 * - 解密后的 JSON 里有 chapter_images（绝对地址，都在 six.mhpic.net）与 images_hosts。
 *
 * 防盗链
 * - six.mhpic.net 的图片不带 Referer 直接 403，必须带 `Referer: https://www.manhuayu88.com/`。
 * - 封面 img.manhuayu88.com 不需要 Referer（带上也无害）。
 *
 * 限流
 * - 连发请求会返回 429（空 body），实测 700ms 间隔可稳定；这里 throttle() 保证相邻请求间隔 ≥700ms，
 *   getHtml() 对 429/403/5xx 最多重试 5 次、退避 3s*i（连打 26 个冷门题材 0 失败）。
 * - 404 不做重试，直接抛出可读错误（漫画/章节不存在）。
 *
 * 漫画 id 可能带后缀
 * - 列表里的 href 有 /6688-Q0gMw 这种，后缀不能丢：/6688 与 /6688-Q0gMw 是**不同版本**
 *   （前者按话、后者按卷），封面与章节页内容都不同。因此 id、epId 全程原样保留后缀。
 *
 * 已知限制
 * - 搜索无分页，关键词结果最多 30 条；maxPage 恒为 1。
 * - /update、/ranking 无分页，只取首页。
 * - 站点有付费/下架章节时 chapter_images 可能为空，此时抛出可读错误。
 */

class ManHuaYu extends ComicSource {
    // name of the source
    name = "漫画鱼"

    // unique id of the source
    key = "manhuayu88"

    version = "1.0.1"

    minAppVersion = "1.4.0"

    // update url
    url = "https://www.manhuayu88.com/"

    settings = {
        domains: {
            title: "域名",
            type: "input",
            default: "www.manhuayu88.com",
        },
    }

    get baseUrl() {
        return `https://${this.loadSetting("domains")}`;
    }

    get ua() {
        return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    }

    get headers() {
        return {
            "user-agent": this.ua,
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
            "referer": `${this.baseUrl}/`,
        };
    }

    /// ---- 基础请求 ----

    sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    /**
     * 请求节流：保证两次请求之间至少间隔一段时间。
     * 站点对连发很敏感（直接回 429 空 body），串行化一下稳很多。
     */
    async throttle() {
        const gap = 700;
        const last = this._lastRequestAt || 0;
        const wait = last + gap - Date.now();
        if (wait > 0) {
            await this.sleep(wait);
        }
        this._lastRequestAt = Date.now();
    }

    /**
     * 带限流重试的 GET，返回 HTML 字符串。
     * 429/403/5xx 按 3s、6s、9s… 退避重试，最多 5 次；404 直接给出可读错误。
     */
    async getHtml(url, retry = 5) {
        let lastError = "";
        for (let i = 0; i < retry; i++) {
            await this.throttle();
            let res;
            try {
                res = await Network.get(url, this.headers);
            } catch (e) {
                lastError = `请求失败: ${e}`;
                await this.sleep(2000 * (i + 1));
                continue;
            }
            if (res.status === 200) {
                return res.body;
            }
            if (res.status === 404) {
                throw `页面不存在（404）：${url}`;
            }
            if (res.status === 429) {
                lastError = "站点限流（429），请稍后再试";
            } else if (res.status === 403) {
                lastError = "被站点拒绝（403），可能触发了风控，请稍后再试";
            } else if (res.status >= 500) {
                lastError = `站点异常（${res.status}），请稍后再试`;
            } else {
                throw `Invalid status code: ${res.status} (${url})`;
            }
            await this.sleep(3000 * (i + 1));
        }
        throw `${lastError} (${url})`;
    }

    /// ---- HTML 解析工具 ----

    textOf(el) {
        if (!el) {
            return "";
        }
        return (el.text || "").replace(/\s+/g, " ").trim();
    }

    /**
     * 漫画 id 是路径第一段，例如 /9197 或 /6688-Q0gMw。
     * 带后缀的那批是「另一个版本/卷版」（例如 /6688 是一话一话，/6688-Q0gMw 是按卷），
     * 章节页和封面都按带后缀的 id 取，所以后缀必须原样保留。
     */
    idOfHref(href) {
        const m = (href || "").match(/^\/(\d+(?:-[A-Za-z0-9]+)?)\/?(?:[?#]|$)/);
        return m ? m[1] : "";
    }

    decodeEntities(str) {
        return (str || "")
            .replace(/&nbsp;/g, " ")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&amp;/g, "&");
    }

    /// ---- 列表解析 ----

    /**
     * 通用列表卡片（分类页 / 最近更新 / 搜索结果都用这套 media 卡片）。
     */
    parseMediaList(doc) {
        const comics = [];
        const seen = {};
        for (const card of doc.querySelectorAll(".media")) {
            const link = card.querySelector("a.image");
            if (!link) {
                continue;
            }
            const href = link.attributes["href"] || "";
            const id = this.idOfHref(href);
            if (!id || seen[id]) {
                continue;
            }
            seen[id] = true;

            const img = link.querySelector("img");
            let cover = link.attributes["data-original"] || link.attributes["data-src"] || "";
            if (!cover && img) {
                cover = img.attributes["src"] || img.attributes["data-original"] || "";
            }

            const titleEl = card.querySelector("a.title");
            const title = this.textOf(titleEl) || this.textOf(link) || id;

            // 卡片里的 <li>：状态 / 最新 / 题材 / 简介
            let subTitle = "";
            let description = "";
            // 注意：列表页 Comic.tags 的类型是 string[]（不像详情页 ComicDetails.tags 是 Map），
            // 这里传对象会让 Venera 端 Comic.fromJson 直接抛类型错误
            const tagList = [];
            for (const li of card.querySelectorAll("li")) {
                const t = this.textOf(li);
                if (!t) {
                    continue;
                }
                if (t.indexOf("状态") === 0) {
                    const st = t.replace(/^状态[：:]\s*/, "");
                    if (st) {
                        tagList.push(st);
                    }
                } else if (t.indexOf("最新") === 0) {
                    subTitle = t.replace(/^最新[：:]\s*/, "");
                } else if (t.indexOf("题材") === 0) {
                    for (const a of li.querySelectorAll("a")) {
                        const n = this.textOf(a);
                        if (n) {
                            tagList.push(n);
                        }
                    }
                } else if (li.attributes["class"] === "info" || t.indexOf("简介") === 0) {
                    description = this.decodeEntities(t.replace(/^简介[：:]\s*/, ""));
                }
            }

            comics.push(
                new Comic({
                    id: id,
                    title: title,
                    cover: cover,
                    subTitle: subTitle,
                    tags: tagList,
                    description: description || undefined,
                })
            );
        }
        return comics;
    }

    /**
     * 排行榜页是另一套结构：li.image（封面）+ li.title（标题）+ li.sx（作者/状态/更新至）。
     * 三段按顺序一一对应，按索引对齐即可。
     */
    parseRanking(doc) {
        const covers = [];
        for (const el of doc.querySelectorAll("li.image")) {
            const a = el.querySelector("a");
            const img = a ? a.querySelector("img") : el.querySelector("img");
            covers.push({
                id: a ? this.idOfHref(a.attributes["href"]) : "",
                cover: img ? img.attributes["src"] || "" : "",
            });
        }

        const comics = [];
        const seen = {};
        let i = 0;
        for (const el of doc.querySelectorAll("li.title")) {
            const a = el.querySelector("a");
            const id = a ? this.idOfHref(a.attributes["href"]) : "";
            const title = this.textOf(a);
            const cover = covers[i] && covers[i].id === id ? covers[i].cover : "";
            i++;
            if (!id || !title || seen[id]) {
                continue;
            }
            seen[id] = true;
            comics.push(
                new Comic({
                    id: id,
                    title: title,
                    cover: cover,
                    tags: [],
                })
            );
        }
        return comics;
    }

    /// ---- 分页 ----

    /**
     * 从底部 `<div class="pages">` 里取最大页码。
     * 分页链接形如 /category/order/update/page/50，末页会出现一次，取最大即可。
     */
    getMaxPage(doc) {
        let max = 1;
        for (const a of doc.querySelectorAll("a")) {
            const href = a.attributes["href"] || "";
            if (href.indexOf("/page/") < 0) {
                continue;
            }
            const m = href.match(/\/page\/(\d+)/);
            if (m) {
                max = Math.max(max, parseInt(m[1]));
            }
        }
        return max;
    }

    /// ---- 章节图片解密 ----

    /**
     * 还原 JS 字符串字面量里的转义（`\/`、`\u002b`、`\x2b` 等）。
     * params 是 `params = '....'` 里的内容，直接 base64 解码会长度不对。
     */
    unescapeJs(str) {
        return String(str).replace(
            /\\(u\{[0-9a-fA-F]{1,6}\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g,
            (all, esc) => {
                if (esc.charAt(0) === "u" || esc.charAt(0) === "x") {
                    const hex = esc.replace(/^[ux]/, "").replace(/^\{/, "").replace(/\}$/, "");
                    const code = parseInt(hex, 16);
                    if (!isNaN(code)) {
                        try {
                            return String.fromCodePoint(code);
                        } catch (e) {
                            return all;
                        }
                    }
                    return all;
                }
                switch (esc) {
                    case "n":
                        return "\n";
                    case "r":
                        return "\r";
                    case "t":
                        return "\t";
                    case "b":
                        return "\b";
                    case "f":
                        return "\f";
                    case "v":
                        return "\v";
                    case "0":
                        return "\0";
                    default:
                        return esc;
                }
            }
        );
    }

    extractParams(html) {
        const m = (html || "").match(/params\s*=\s*(['"])([\s\S]*?)\1/);
        if (!m) {
            return "";
        }
        return m[2];
    }

    /**
     * AES-128-CBC 解出章节 JSON。
     */
    decryptParams(rawParams) {
        let payload = this.unescapeJs(String(rawParams || "")).replace(/\s+/g, "");
        if (!payload) {
            throw "章节数据为空";
        }

        const buf = Convert.decodeBase64(payload);
        const bytes = new Uint8Array(buf);
        if (bytes.length <= 16) {
            throw "章节数据长度异常";
        }

        const iv = bytes.slice(0, 16).buffer;
        const cipher = bytes.slice(16).buffer;
        const key = Convert.encodeUtf8("5V&RoR%Jf@pJPydF");
        const plain = new Uint8Array(Convert.decryptAesCbc(cipher, key, iv));

        // 有的实现会顺手去掉 PKCS7 padding，有的不去，这里两种都兼容：
        // 先按「带 padding」的形态尝试解析，失败再退回「已去 padding」的形态
        let trimmed = plain;
        const padLength = plain.length > 16 ? plain[plain.length - 1] : 0;
        if (padLength >= 1 && padLength <= 16 && plain.length > padLength) {
            let ok = true;
            for (let i = plain.length - padLength; i < plain.length; i++) {
                if (plain[i] !== padLength) {
                    ok = false;
                    break;
                }
            }
            if (ok) {
                trimmed = plain.slice(0, plain.length - padLength);
            }
        }

        let text = "";
        for (const body of trimmed === plain ? [plain] : [trimmed, plain]) {
            try {
                text = Convert.decodeUtf8(body.buffer);
                return JSON.parse(text);
            } catch (e) {
                if (body === plain && trimmed !== plain) {
                    continue;
                }
                if (!text) {
                    text = String((e && e.message) || e);
                }
            }
        }
        throw `章节数据解析失败: ${text.slice(0, 120)}`;
    }

    /// ---- 发现页 ----

    /**
     * 生成一个分区，单个分区失败不影响整页。
     */
    async exploreSection(title, loader, viewMore) {
        try {
            const comics = await loader();
            if (!comics || comics.length === 0) {
                return null;
            }
            return {
                title: title,
                comics: comics,
                viewMore: viewMore,
            };
        } catch (e) {
            return null;
        }
    }

    explore = [
        {
            title: "漫画鱼",
            type: "multiPartPage",
            load: async () => {
                const sections = [];

                const recent = await this.exploreSection(
                    "最近更新",
                    async () => {
                        const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/category/order/update`));
                        return this.parseMediaList(doc);
                    },
                    { page: "category", attributes: { category: "最近更新", param: "__update" } }
                );
                if (recent) {
                    sections.push(recent);
                }

                const ranking = await this.exploreSection(
                    "排行榜 TOP50",
                    async () => {
                        const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/ranking`));
                        return this.parseRanking(doc);
                    },
                    { page: "category", attributes: { category: "排行榜", param: "__rank" } }
                );
                if (ranking) {
                    sections.push(ranking);
                }

                const hot = await this.exploreSection(
                    "热血推荐",
                    async () => {
                        const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/category/theme/rexue/order/views`));
                        return this.parseMediaList(doc);
                    },
                    { page: "category", attributes: { category: "热血", param: "rexue" } }
                );
                if (hot) {
                    sections.push(hot);
                }

                return sections;
            },
        },
    ];

    /// ---- 分类 ----

    category = {
        title: this.name,
        parts: [
            {
                name: "题材",
                type: "fixed",
                categories: [
                    "全部", "最近更新", "排行榜", "热血", "玄幻", "都市",
                    "言情", "校园", "恋爱", "穿越", "搞笑", "竞技",
                    "治愈", "大女主", "格斗", "体育", "冒险", "励志",
                    "纯情", "奇幻", "团宠", "系统", "古风", "灵异",
                    "剧情", "唯美", "动作", "科幻", "推理", "爱情",
                    "欢乐向", "日常", "宫廷", "非现代", "妖怪", "职场",
                    "偶像", "魔幻", "萌系", "神仙", "浪漫", "逆袭",
                    "古装", "异能", "悬疑", "架空", "恐怖", "少女",
                    "魔法", "武侠", "后宫", "重生", "游戏", "少年",
                    "神鬼", "脑洞", "妖精", "傲娇", "纯爱", "百合",
                    "剧情向", "骑士", "亲情", "少男", "电竞", "养成",
                    "复仇", "战斗", "腹黑", "末日", "修真", "非人类",
                    "天使", "霸总", "女神", "高甜", "幽灵", "吸血鬼",
                    "精灵", "总裁", "运动", "生活", "修仙", "战争",
                    "美食", "全彩", "本子", "同人", "青春", "丧尸",
                    "历史", "惊悚", "生存", "欧风", "橘味", "宫斗",
                    "装逼", "侦探", "怪物", "萝莉", "贵族", "机甲",
                    "虐心", "权谋", "幻想", "惊险", "僵尸", "四格",
                    "甜宠", "萌宝", "探险", "音乐", "正能量", "女仆",
                    "伪娘", "直播", "欧皇", "现代", "明星", "宅男",
                    "单行本", "女生", "黑道", "生化", "橘系", "仙侠",
                    "耽美", "男生", "节操", "青年", "反套路", "成长",
                    "病娇", "医生", "西幻", "东方", "甜蜜", "可爱",
                    "猎奇", "惊奇", "学生", "末世", "单恋", "彩虹",
                    "暗黑", "转生", "机战", "暗恋", "宅系", "神魔",
                    "虐恋", "神豪", "异界", "豪门", "兄妹", "伦理",
                    "舞蹈", "无敌流", "金手指", "燃向", "双女主", "异形",
                    "萌宠", "复活", "魔法师", "诡异", "项圈", "怀旧",
                    "宅向", "生活漫画", "畅销", "异世", "兄弟", "邪恶",
                    "女高中生", "限制级", "追杀", "花美男", "美少女", "媲美金城武",
                    "死亡", "魔王", "BL", "宫廷东方", "恶搞", "萌",
                    "辣妹", "滑稽", "洛丽塔", "橘里橘气", "克苏鲁", "强强",
                    "大人系", "探案", "社会", "regions.日本", "温柔男主", "乱搭原创",
                    "出轨", "笔头Penpoint", "上班族", "无码", "NTR", "强暴",
                    "执著男", "能力男", "高冷女", "身分差", "能力女", "温柔男",
                    "西方背景", "创伤女", "王族", "计谋女", "午夜读物", "脊背发凉",
                    "执著", "女装", "女大学生(DK)", "男大学生(DD)", "魔王/勇者", "妹妹系",
                    "中二", "男小学生(DS)", "士兵/战士/佣兵", "机翻", "美食家", "初恋",
                    "原神:夜兰", "原神:凝光", "原神:八重神子", "原神:申鹤", "短发", "原神:胡桃",
                    "原神:七七", "原神:烟绯", "原神:珊瑚宫心海", "原神:钟离", "原神:甘雨", "原神:神里绫华",
                    "原神:魈", "原神:枫原万叶", "原神:宵宫", "绅士", "勇者", "求生",
                    "真人化", "天才少女", "朋友＞恋人", "成长向", "性格反差", "行动",
                    "龙骑士", "转世", "戏剧", "超自然", "谜团", "种田",
                    "异界料理", "食物", "料理", "世界观", "鬼神", "恐怖·惊悚",
                    "搞笑搞笑", "直球女主", "菁英女主", "转生穿越", "欧洲宫廷", "诅咒",
                    "先婚后爱", "后宫·宫廷", "呆萌女主", "成长立志", "狡猾男主", "直球男主",
                    "心理", "超能力", "都市奇幻", "反派主角", "恋爱,奇幻,剧情,穿越,养成,病娇,女性向", "女警",
                    "心动", "日本漫画", "欢乐", "轻改", "其他",
                ],
                itemType: "category",
                categoryParams: [
                    "", "__update", "__rank", "rexue", "xuanhuan", "dushi",
                    "yanqing", "xiaoyuan", "lianai", "chuanyue", "gaoxiao", "jingji",
                    "zhiyu", "danvzhu", "gedou", "tiyu", "maoxian", "lizhi",
                    "chunqing", "qihuan", "tuanchong", "xitong", "gufeng", "lingyi",
                    "juqing", "weimei", "dongzuo", "kehuan", "tuili", "aiqing",
                    "huanlexiang", "richang", "gongting", "feixiandai", "yaoguai", "zhichang",
                    "ouxiang", "mohuan", "mengxi", "shenxian", "langman", "nixi",
                    "guzhuang", "yineng", "xuanyi", "jiakong", "kongbu", "shaonv",
                    "mofa", "wuxia", "hougong", "zhongsheng", "youxi", "shaonian",
                    "shengui", "naodong", "yaojing", "aojiao", "chunai", "baihe",
                    "juqingxiang", "qishi", "qinqing", "shaonan", "dianjing", "yangcheng",
                    "fuchou", "zhandou", "fuhei", "mori", "xiuzhen", "feirenlei",
                    "tianshi", "bazong", "nvshen", "gaotian", "youling", "xixiegui",
                    "jingling", "zongcai", "yundong", "shenghuo", "xiuxian", "zhanzheng",
                    "meishi", "quancai", "benzi", "tongren", "qingchun", "sangshi",
                    "lishi", "jingsong", "shengcun", "oufeng", "juwei", "gongdou",
                    "zhuangbi", "zhentan", "guaiwu", "luoli", "guizu", "jijia",
                    "nuexin", "quanmou", "huanxiang", "jingxian", "jiangshi", "sige",
                    "tianchong", "mengbao", "tanxian", "yinyue", "zhengnengliang", "nvpu",
                    "weiniang", "zhibo", "ouhuang", "xiandai", "mingxing", "zhainan",
                    "danxingben", "nvsheng", "heidao", "shenghua", "juxi", "xianxia",
                    "danmei", "nansheng", "jiecao", "qingnian", "fantaolu", "chengzhang",
                    "bingjiao", "yisheng", "xihuan", "dongfang", "tianmi", "keai",
                    "lieqi", "jingqi", "xuesheng", "moshi", "danlian", "caihong",
                    "anhei", "zhuansheng", "jizhan", "anlian", "zhaixi", "shenmo",
                    "nuelian", "shenhao", "yijie", "haomen", "xiongmei", "lunli",
                    "wudao", "wudiliu", "jinshouzhi", "ranxiang", "shuangnvzhu", "yixing",
                    "mengchong", "fuhuo", "mofashi", "guiyi", "xiangquan", "huaijiu",
                    "zhaixiang", "shenghuomanhua", "changxiao", "yishi", "xiongdi", "xiee",
                    "nvgaozhongsheng", "xianzhiji", "zhuisha", "huameinan", "meishaonv", "pimeijinchengwu",
                    "siwang", "mowang", "BL", "gongtingdongfang", "egao", "meng",
                    "lamei", "huaji", "luolita", "julijuqi", "kesulu", "qiangqiang",
                    "darenxi", "tanan", "shehui", "regionsriben", "wenrounanzhu", "luandayuanchuang",
                    "chugui", "bitouPenpoint", "shangbanzu", "wuma", "NTR", "qiangbao",
                    "zhizhuonan", "nenglinan", "gaolengnv", "shenfencha", "nenglinv", "wenrounan",
                    "xifangbeijing", "chuangshangnv", "wangzu", "jimounv", "wuyeduwu", "jibeifaliang",
                    "zhizhuo", "nvzhuang", "nvdaxueshengDK", "nandaxueshengDD", "mowangyongzhe", "meimeixi",
                    "zhonger", "nanxiaoxueshengDS", "shibingzhanshiyongbing", "jifan", "meishijia", "chulian",
                    "yuanshenyelan", "yuanshenningguang", "yuanshenbazhongshenzi", "yuanshenshenhe", "duanfa", "yuanshenhutao",
                    "yuanshenqiqi", "yuanshenyanfei", "yuanshenshanhugongxinhai", "yuanshenzhongli", "yuanshenganyu", "yuanshenshenlilinghua",
                    "yuanshenxiao", "yuanshenfengyuanwanye", "yuanshenxiaogong", "shenshi", "yongzhe", "qiusheng",
                    "zhenrenhua", "tiancaishaonv", "pengyoulianren", "chengzhangxiang", "xinggefancha", "xingdong",
                    "longqishi", "zhuanshi", "xiju", "chaoziran", "mituan", "zhongtian",
                    "yijieliaoli", "shiwu", "liaoli", "shijieguan", "guishen", "kongbujingsong",
                    "gaoxiaogaoxiao", "zhiqiunvzhu", "jingyingnvzhu", "zhuanshengchuanyue", "ouzhougongting", "zuzhou",
                    "xianhunhouai", "hougonggongting", "daimengnvzhu", "chengzhanglizhi", "jiaohuananzhu", "zhiqiunanzhu",
                    "xinli", "chaonengli", "dushiqihuan", "fanpaizhujue", "lianaiqihuanjuqingchuanyueyangchengbingjiaonvxingxiang", "nvjing",
                    "xindong", "ribenmanhua", "huanle", "qinggai", "qita",
                ],
            },
        ],
        enableRankingPage: false,
    };

    categoryComics = {
        load: async (category, param, options, page) => {
            const opt = (i, fallback) => {
                const v = options && options[i] ? String(options[i]) : "";
                const value = v.split("-")[0];
                return value || fallback;
            };
            const area = opt(0, "");
            const state = opt(1, "");
            const order = opt(2, "");

            // discover 页「查看更多」跳过来的两个虚拟分区
            if (param === "__update") {
                const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/update`));
                return { comics: this.parseMediaList(doc), maxPage: 1 };
            }
            if (param === "__rank") {
                const doc = new HtmlDocument(await this.getHtml(`${this.baseUrl}/ranking`));
                return { comics: this.parseRanking(doc), maxPage: 1 };
            }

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
            if (order) {
                segments.push(`order/${order}`);
            }

            let url = `${this.baseUrl}/category`;
            if (segments.length > 0) {
                url += `/${segments.join("/")}`;
            }
            if (page > 1) {
                url += `/page/${page}`;
            }

            const doc = new HtmlDocument(await this.getHtml(url));
            const comics = this.parseMediaList(doc);
            return {
                comics: comics,
                maxPage: this.getMaxPage(doc),
            };
        },
        optionList: [
            {
                options: ["-全部", "guonei-国内", "riben-日本", "hanguo-韩国"],
                label: "地区",
            },
            {
                options: ["-全部", "lianzai-连载", "wanjie-完结"],
                label: "进度",
            },
            {
                options: ["-默认", "views-热门人气", "update-更新时间"],
                label: "排序",
            },
        ],
    };

    /// ---- 搜索 ----

    search = {
        load: async (keyword, options, page) => {
            const kw = (keyword || "").trim();
            if (!kw) {
                return { comics: [], maxPage: 1 };
            }
            const url = `${this.baseUrl}/search?q=${encodeURIComponent(kw)}`;
            const doc = new HtmlDocument(await this.getHtml(url));
            // 站内搜索没有分页，一次最多 30 条
            return {
                comics: this.parseMediaList(doc),
                maxPage: 1,
            };
        },
    };

    /// ---- 详情 / 章节 ----

    comic = {
        loadInfo: async (id) => {
            const html = await this.getHtml(`${this.baseUrl}/${id}`);
            const doc = new HtmlDocument(html);

            const title = this.textOf(doc.querySelector(".metas-title")) || String(id);
            const coverImg = doc.querySelector(".metas-image img");
            const cover = coverImg ? coverImg.attributes["src"] || "" : "";

            const tags = {};
            for (const span of doc.querySelectorAll(".author")) {
                const t = this.textOf(span);
                if (t.indexOf("作者") === 0) {
                    const author = t.replace(/^作者[：:]\s*/, "").trim();
                    if (author) {
                        tags["作者"] = [author];
                    }
                } else if (t.indexOf("状态") === 0) {
                    const status = t.replace(/^状态[：:]\s*/, "").trim();
                    if (status) {
                        tags["状态"] = [status];
                    }
                } else if (t.indexOf("地区") === 0) {
                    const area = t.replace(/^地区[：:]\s*/, "").trim();
                    if (area) {
                        tags["地区"] = [area];
                    }
                } else if (t.indexOf("题材") === 0) {
                    const names = [];
                    for (const a of span.querySelectorAll("a")) {
                        const n = this.textOf(a);
                        if (n) {
                            names.push(n);
                        }
                    }
                    if (names.length > 0) {
                        tags["题材"] = names;
                    }
                }
            }

            const updateEl = doc.querySelector(".has-text-danger");
            const updateTime = this.textOf(updateEl);

            // 简介只在 meta description 里
            let description = "";
            const metaMatch = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
            if (metaMatch) {
                description = this.decodeEntities(metaMatch[1]).trim();
            }

            const chapters = new Map();
            for (const a of doc.querySelectorAll(".comic-chapters a")) {
                const href = a.attributes["href"] || "";
                const m = href.match(/^\/(\d+(?:-[A-Za-z0-9]+)?)\/([^\/]+\.html)$/);
                if (!m) {
                    continue;
                }
                const epId = m[2];
                const name = this.textOf(a) || epId;
                if (!chapters.has(epId)) {
                    chapters.set(epId, name);
                }
            }

            return new ComicDetails({
                title: title,
                cover: cover,
                description: description,
                tags: tags,
                chapters: chapters,
                updateTime: updateTime || undefined,
            });
        },

        /**
         * 章节页只做一件事：把内联的加密 params 解开，拿图片地址。
         */
        loadEp: async (comicId, epId) => {
            const ep = epId || "";
            let url;
            if (/^\d+(?:-[A-Za-z0-9]+)?\/[^\/]+\.html$/.test(ep)) {
                url = `${this.baseUrl}/${ep}`;
            } else {
                url = `${this.baseUrl}/${comicId}/${ep}`;
            }

            const html = await this.getHtml(url);
            const raw = this.extractParams(html);
            if (!raw) {
                throw "未能从章节页找到图片数据，站点结构可能已变化";
            }

            const data = this.decryptParams(raw);

            let images = [];
            if (data.chapter_images && data.chapter_images.length > 0) {
                images = data.chapter_images;
            } else if (data.chapter_local_images && data.chapter_local_images.length > 0) {
                images = data.chapter_local_images;
            }

            if (!images || images.length === 0) {
                throw "本章暂无图片（可能尚未更新或需要订阅）";
            }

            const host =
                (data.images_hosts && data.images_hosts[0]) ||
                (data.host ? `https://${data.host}` : "") ||
                (data.cdnurl || "");

            images = images.map((img) => {
                if (/^https?:\/\//i.test(img)) {
                    return img;
                }
                if (img.startsWith("//")) {
                    return `https:${img}`;
                }
                return `${host}${img}`;
            });

            return { images: images };
        },

        /**
         * six.mhpic.net 有防盗链，必须带站点 Referer。
         * 形参可能是字符串，也可能是 {url}/{image} 对象，统一归一化。
         */
        onImageLoad: async (url) => {
            const u = typeof url === "string" ? url : (url && (url.url || url.image)) || "";
            const headers = {
                "User-Agent": this.ua,
                "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            };
            if (u.indexOf("mhpic.net") >= 0) {
                headers["Referer"] = `${this.baseUrl}/`;
            }
            return { headers: headers };
        },

        idMatch: "^(?:https?://(?:www\\.|m\\.)?manhuayu88\\.com/)?(\\d+(?:-[A-Za-z0-9]+)?)(?:[/?#].*)?$",

        link: {
            domains: ["manhuayu88.com", "www.manhuayu88.com", "m.manhuayu88.com"],
            linkToId: (url) => {
                const m = (url || "").match(
                    /^https?:\/\/(?:www\.|m\.)?manhuayu88\.com\/(\d+(?:-[A-Za-z0-9]+)?)(?:[/?#]|$)/
                );
                return m ? m[1] : null;
            },
        },

        // enable tags translate
        enableTagsTranslate: false,
    };
}
