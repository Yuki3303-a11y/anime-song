# 技术架构

萌豚挑战 v89 是静态单页应用。浏览器负责合成题池、选题、匹配音源、播放与判题。单人游玩可以直接从 GitHub Pages 打开；B 站媒体请求交给独立的 HTTPS 代理，联机房间使用 Firebase Realtime Database。

## 从首页到一道题

1. 浏览器从 `index.html` 加载 `app.js` 及数据模块。`buildQuarterCatalog` 合并原有歌曲与季度歌曲；`buildPresetPools` 根据已保存的 Bangumi 排名生成入门、进阶和高手题池。每季更新时才改变排名。
2. 首页和「我的曲库」共用来源设置。`getFilteredSongs` 按来源、季度组合、追番和歌曲类型取交集或组合后的子集。选择完整题池时也包含个人导入歌曲。
3. 开始单人挑战后，程序按录音去重，参考最近五局已出过的曲目抽题。`loadQuestion` 使用当前模式决定题型。`quiz-answers.mjs` 处理番名别名，避免同一作品因标点或译名差异同时成为正确答案和干扰项。
4. 播放器就绪后允许作答。答题后左侧展示番剧、歌曲和本题播放控件；玩家可以看详情、反馈错误音源或进入下一题。播放失败时，单人模式尝试备用录音，再尝试换歌或跳题。

## 试听与答题如何找到同一首歌

曲库卡片和题目都经过 `app.js` 的 `fetchAudio` 与 `fetchAudioInner`。歌曲可以保存 Apple 试听 URL、YouTube 视频 ID 和 B 站 BV 号。解析器先按玩家选择的音源范围筛选固定录音和已知备用；需要搜索时，`audio-selection.mjs` 对照歌名、番名、歌手和 OP/ED 标记评分，并排除可识别的伴奏、翻唱或错误主题曲。

Apple 和 B 站使用 HTML Audio，YouTube 使用 IFrame Player。B 站先搜索或按 BV 取流，再由代理转发支持 Range 的媒体请求。本地入口为 `bili-proxy.mjs`，线上入口为 `api/search.js`。GitHub Pages 用公开代理；本机游玩可用 8765 端口。接口参数及配置见 [README](README.md#api-与配置)。

会话缓存按歌曲、歌手、番剧、类型和音源设置区分结果。B 站解析结果的复用期限为 20 分钟，其他来源为 6 小时。单人播放成功后，`audio-prefetch.mjs` 可以提前解析下一题。离开挑战时取消预查，异步回调以题目代次或试听会话标记判断结果是否仍然有效。玩家主动否决的录音保存在本机，可随个人备份恢复。

## 曲库、海报和个人数据

| 数据 | 所在位置与用途 |
|---|---|
| 正式歌曲 | `songs.js`、`seasonal-pools.js`。歌曲记录是试听、答案、题池和音源解析共用的输入。 |
| 排名与封面 | `historical-ranks.js`、`preset-ranks.js` 保存热度排序；`seasonal-covers.js`、`legacy-covers.js` 按作品 ID 提供静态封面。缺图时再查询外部资料。 |
| Bangumi 导入 | `bangumi-index.mjs` 解析目录 ID 并分页读取动画条目。75323 有本地快照。导入优先复用同一 Bangumi 条目已收录的曲目，结果写入个人曲库。 |
| 追番、设置与反馈 | 浏览器 localStorage 按站点隔离。`library-tools.mjs` 与 `catalog-key-history.mjs` 处理身份及旧记录迁移。`personal-backup.mjs` 校验和恢复白名单内的个人数据。 |
| 候选与证据 | `scripts/` 更新或校验静态数据，`candidates/` 保存季度候选、原榜名次、音源和人工复核记录。部分记录也是回归测试的输入。 |

## 联机房间

进入联机或打开房间邀请时才加载 Firebase SDK。匿名登录后，客户端在 `rooms/{房间号}` 上通过事务协调房间状态，并用 `onValue` 接收更新。经典曲库和早期房间使用 `PK_SONGS` 数字索引，保留退役空槽。其他曲库用 `trackKey` 从双方的公共曲库解析同一道题。

`pk-mixer.mjs` 维护房主本局的组合草稿。目录按 Bangumi ID 精确匹配公共 OP 和 ED，所有来源合并后按类型过滤和单局规则去重。房主确认后由事务同步 `pool` 和 `questions`。自选范围只发送 `current:首数` 和十个曲目键，两个等量组合也会重新抽题。客端无需导入目录，房间不接受外部音源地址。

`buildPKChoices` 在开局时按房间号、完整题单和题号确定干扰项及正确答案位置。双方须使用相同版本的曲库和算法。自选房间的干扰项取自本局作品，若可区分的答案少于四个则从公共曲库补充。重试音频和跳题不会重新洗牌。

单人和联机的 `answerHistory` 记录原题号。复盘用最终题单按题号关联作答和跳过原因。打开复盘时保留联机监听，返回结算只切换视图，不重复提交分数或保存排行。

房间从 `waiting` 进入 `playing`。等待中的空位仅允许另一名玩家加入，满员后仅房主可开局。双方分别写入 `scores/{uid}`，结束时一并提交最终分数和 `finished/{uid}`。先完成的一方继续监听，收到对方的完成标记后展示胜负。每台设备独立加载音源，房间不传输音频。

[数据库规则](database.rules.json)仅允许按具体房间号访问，不开放房间列表。新成员加入和房主开局须在建房后 24 小时内完成，过期记录不会自动删除。修改联机曲库长度、题数、分数上限时需同步核对规则中的 324 个索引槽、10 道题和 140 分。分数由客户端计算，规则不验证每次作答。发布网页与发布数据库规则是两个独立步骤。

## 维护入口

季度发布步骤、环境配置、测试命令及部署方式见 [README](README.md)。复查具体录音可直接查[入门清单](candidates/beginner-audio-review.md)或[进阶清单](candidates/regular-audio-review.md)。历次验证范围和已知限制见[项目交接](PROJECT_STATUS.md)。
