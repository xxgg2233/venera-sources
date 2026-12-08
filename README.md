# Venera 漫画源合集

个人维护的 [Venera](https://github.com/venera-app/venera) 漫画源（一个站点一个 `.js` 文件），
全部用真实接口跑过 11 个用例验证（字段 / 设置 / 分类 / 发现页 / 分类翻页 / 搜索 / 详情 / 章节 / 取图 / 图片可访问 / 链接识别）。

## 使用方法

Venera → 图源 → 右上角 `+` → 输入本仓库 `index.json` 的地址：

```
https://raw.githubusercontent.com/xxgg2233/venera-sources/main/index.json
```

（也可以直接用 jsDelivr 镜像：`https://cdn.jsdelivr.net/gh/xxgg2233/venera-sources@main/index.json`）

## 源列表

| 名称 | key | 版本 | 站点 | 验证 |
| --- | --- | --- | --- | --- |
| 爱国漫 | `aiguoman` | 1.0.0 | https://www.aiguoman.com | ⚠ |
| Asura Scans | `asurascans` | 1.0.0 | https://asurascans.com | ✅ |
| Comick | `comickdev` | 1.0.0 | https://comick.dev | ⚠ |
| 漫畫狗 | `dogemanga` | 1.1.1 | https://dogemanga.com | ⚠ |
| 瓜子漫画 | `guazimanhua` | 1.0.1 | - | ✅ |
| 嬉皮漫畫 | `hipmh` | 1.0.1 | https://m.hipmh.com | ✅ |
| Komiic | `komiic` | 1.0.0 | https://komiic.cc | ✅ |
| 蜡笔漫画 | `labimanhua` | 1.0.1 | - | ✅ |
| 来漫画 | `lmanhua` | 1.0.1 | https://lmanhua.com | ✅ |
| 漫画号 | `manhuahao` | 1.0.1 | - | ⚠ |
| 漫画鱼 | `manhuayu88` | 1.0.1 | https://www.manhuayu88.com/ | ✅ |
| RealmRead | `realmread` | 1.0.0 | https://www.realmread.com | ✅ |
| 如漫画 | `rumanhua2` | 1.0.0 | https://m.rumanhua2.com | ✅ |
| 土豆漫画 | `tudoumh` | 1.0.1 | https://www.tudoumh.com | ✅ |
| 小爱漫画 | `xiaoaimanhua` | 1.0.1 | https://www.xiaoaimanhua.com | ✅ |

### 验证说明

每个源都用真实接口跑过 11 个用例（字段 / 设置 / 分类 / 发现页 / 分类翻页 / 搜索 / 详情 / 章节 / 取图 / 图片可访问 / 链接识别），
逐个结果见 [VERIFY.md](VERIFY.md)。
标 ⚠ 的是站点侧限制或当前不可达，源本身已按站点现状修到最好：

- **爱国漫**（`aiguoman`）：站点 www.aiguoman.com 目前连不上（TCP 超时），无法验证；域名恢复后可直接用
- **Comick**（`comickdev`）：api.comick.dev 的详情接口被 Cloudflare 按 TLS 指纹挑战；Node 抓不到，curl/浏览器可过（App 端能否过取决于宿主 HTTP 栈）
- **漫畫狗**（`dogemanga`）：部分漫画详情页站点自身返回 503（服务端问题），其余正常
- **漫画号**（`manhuahao`）：能正常取图，但图床 shimolife.com 的签名 URL 已过期（服务端问题），图片会 403

## 目录结构

```
index.json          Venera 源列表
sources/<key>.js    源文件（文件名 = 源的 key）
```

## 约定与验证

- 源是 Venera 1.4.0 起可用的单文件 JS class，无 import、无 npm 依赖。
- 每个源头部注释里写了站点结构、接口、坑位与实测日期，改版时按注释里的线索重新测绘即可。
- 验证：把 `sources/*.js` 放进 Venera 的源目录或用 harness 跑（见原项目 `工具/harness.js`），
  用例覆盖 字段 / 设置 / 分类 / 发现页 / 分类翻页 / 搜索 / 详情 / 章节 / 取图 / 图片可访问 / 链接识别。

## 免责声明

所有源仅做页面结构解析与展示，不存储、不转载任何漫画内容；版权归各站点与原作者所有。
站点改版、下线或开启更强反爬时源可能失效，欢迎提 issue。
