# 踩过的坑

做这个扩展时真的碰到的，和从原型（AllKeep 的扩展）学来的。改代码前看一遍。

## 契约

- **契约里的正则是 `(?i)` 开头的写法，JavaScript 不认。** `new RegExp('(?i)…')` 直接抛错。`src/lib/secret.ts` 把开头的 `(?i)` 摘下来变成 `i` 标志。单元测试对着契约里的每一条规则检查「能编译」，契约以后加了 JavaScript 写不出来的写法，测试会红。
- **`max_length_checked: 200` 契约没说清是什么意思。** 这里的理解：去掉首尾空白后超过 200 个字符的文字不检查（那是文章，不是密码）。别的客户端如果理解成「只检查前 200 个字符」，两边就不一致了。
- **共用规则不能自带副本，但浏览器可能从没连上过核心。** 像密码的规则只从 `GET /v1/meta` 取，取不到时带文字的存入直接说「没存入」加原因，不上传也不丢。那几句话（已存入、排着队……）和两个上限由 `build.mjs` 从 `contract/openapi.yaml` 生成，不手写。

## Manifest V3

- **service worker 随时会被浏览器停掉。** 内存里什么都不能指望：排着队的条目在 `chrome.storage.local`，等回答的「像密码」提问在 `chrome.storage.session`（只在内存里，可能是密码的东西等回答时不落盘）。
- **没有 `alarms` 权限，重试靠定时器。** 有条目排着队时每 20 秒试一次；定时器里调用扩展接口会让 worker 继续活着。worker 被停掉之后，靠 `online` 事件、浏览器启动、下一次点击再醒。要更稳得加 `alarms` 权限。
- **联着网、核心一时接不了的存入也排队，只有核心自己的拒绝才结束一条存入（extension#13、#14）。** 没带回任何东西、5xx、429：排队重发，没有时限。4xx 要带核心的 `error.code` 才算核心的拒绝、才从队列里拿掉；不带的（挡在前面的网关自己的页面、空的应答）说明不了这条存入，条目留着。存入那一步的 409 是核心还在处理同一个 `Idempotency-Key`（它占两分钟）：留着，同一个 key、同一份内容，两分钟内不再发（只看状态码，不比那句话）；连续第 6 次 409 才放弃，离第一次至少 10 分钟，放弃时出标记和系统通知，说扩展自己的那一句（`gave_up_busy`），不说 409 带来的那句；标记不再是 5 秒就走，选项页还留一行（extension#31，见下一条）。**这 10 分钟是下限，不是准点**：worker 没在跑的时候（浏览器关了、电脑睡了、被浏览器停了）到不了点，下次醒来接着发、接着数；条目一直在队列里，不会不声不响地没了。判断都在 `src/lib/queue.ts`（`verdict`、`onDirect`、`onReplay`、`flush`）。要不要加 `alarms` 见 extension#30。
- **排着队的存入没存成就结束了的，在选项页留一行；整个按钮上的「!」留到这些行都清掉为止（extension#31）。** 以前只有 5 秒的「!」（量过：4998 ms）和一条系统通知，人不在场就什么都没留下。现在两种结束都留行：连续第 6 次 409 放弃的，和重发时核心自己拒绝的；哪种结束留行只在一处定（`src/lib/notsaved.ts` 的 `leavesLine`）。刚按下去当场被拒的不留（页面里已经说了）。标题和地址都没有的也留一行（extension#69；extension#31 时这种不留行，它的「!」5 秒后自己消）：存下来的只有 `key` 和 `at`，`title`、`url` 两个键都没有；行上的字是消息文件里的 `opt_not_saved_untitled`，由选项页在这一行没有自己的字时写上（`lineShows` 给的 `text` 是空的），是普通文字，不是链接，「知道了」照样用这一行的字来描述。「!」不用为它另写：`standing()` 只数存着的行有几条，不看行里有什么。存下来的只有标题、地址、那条存入的 key 和结束的时刻（`chrome.storage.local` 的 `notSaved`，最多 100 行，和队列的上限同一个数；要存的内容不留）。**只有 service worker 写这一项**：选项页按那个按钮是发 `ke-seen` 消息，自己不写；两边都写的话，一边加行一边清行会丢行。断开、重新接入、发现被撤销都不动这些行，改地址时和队列一起清掉（和队列的做法一样）。
- **整个按钮的标记要在 worker 每次醒来时重放一次（extension#31）。** 量过（Chromium 159）：worker 被停掉，整个按钮的标记还在；浏览器关掉重开，标记没了，`chrome.storage.local` 还在。所以 `standing()` 在 `chrome.storage.onChanged`（`notSaved` 变了）里调一次，worker 一醒也调一次。说一句话的临时标记（`elsewhere`）5 秒到了不是清空，是回到 `standing()`。
- **标签页自己的标记到时间要「拿掉」，不能设成空字（extension#31）。** `setBadgeText({ tabId, text: '' })` 给这个标签页留下一个空的标记，它盖在整个按钮的标记上面，这个标签页上就看不到「!」了；`setBadgeText({ tabId })`（不带 `text`，或 `text: null`）才是拿掉标签页自己的，整个按钮的标记重新露出来。
- **这一页存过了，核心就什么都不加，请求里带的选中文字也不加（extension#39）。** 按钮和快捷键发的是 `kind: link`，选中的字放在 `text` 里；核心按地址判重，答 `duplicate` 时不看 `text`。所以答了 `duplicate` 而请求里带着字，扩展接着把字照右键那条路单独发一条 `kind: text`（来源还是这一页，自己的 `Idempotency-Key`），再用一句话把两件事一起说。文字核心自己也判重（同样的字、原来那条还在就是 `duplicate`，不管是从哪一页存的）；带着同样字的链接不算那段文字存过。排着队的那一条后来才答 `duplicate` 时，字也另存一条（extension#41，见最后一节）。
- **`chrome.scripting.executeScript({ func })` 传的是函数的源码。** `src/page.ts` 里的函数不能引用函数体外的任何东西，构建时不能压缩改名（`build.mjs` 里 `minify: false`）。
- **`chrome.permissions.request` 必须在点击的处理函数里直接调用**，前面不能有 `await`，否则浏览器不弹提问，直接失败。
- **匹配模式里不能带端口。** `http://127.0.0.1:8794/*` 是非法的，要写 `http://127.0.0.1/*`。
- **`activeTab` 只在用户亲手点了之后才有。** 没有它，`tabs.get` 连地址都拿不到，`executeScript` 直接失败。测试里要么给测试构建加主机权限，要么用调试协议真的点。
- **`if (false) { … }` 不会被 esbuild 删掉**（不开压缩时）。测试用的钩子用带标签的代码块加 `dropLabels` 去掉，端到端测试检查正式构建里没有 `keTest`。
- **语言别用 `chrome.i18n.getUILanguage()` 判断。** Mac 上的 Chromium 用 `--lang=zh-CN` 启动时，它返回 `zh-CN`，但 `_locales` 实际加载的是系统语言的那一份，结果按钮是英文、核心回的话是中文。现在语言取自消息文件里的 `lang` 这一条，两边不可能不一致。
- **`zh_TW` 不会回退到 `zh_CN`**，会回退到缺省语言（英文）。构建时把 `zh_CN` 复制一份成 `zh_TW`。
- **扩展自己的样式表里写 `__MSG_名字__`，浏览器会换成界面语言那份消息文件里的那一条；「断开」按钮靠这个按两种字里宽的那一种定宽（extension#66）。** `src/options.css` 里 `#disconnect::before` 放 `opt_disconnect`，`#disconnect::after` 放 `opt_disconnecting`：各占一行，行高是 0，不画出来（`visibility: hidden`），给朗读的替代文字是空的（`content: "…" / ""`），按钮取三行里最宽的一行。哪里都没有写宽度，脚本也不量；`options.html` 和 `options.ts` 没动，看得见的那几个字还是只有 `data-i18n` 那一遍和 `disconnectSays` 在写。量过（Chromium 159，窗口 1280×900）：英文 `Disconnect` 单独 102.390625 px、`Disconnecting…` 131.265625 px，按钮按之前、等回答时、回答回来后都是 131.265625 px；中文「断开」60 px、「正在断开…」96.390625 px，按钮都是 96.390625 px；右边那句话的左边缘三个时刻是同一个数。改之前等回答时按钮宽出 28.875 px（英文）、36.390625 px（中文），那句话跟着右移这么多。要记住的三件事：
  - **样式表里有一个消息文件里没有的名字，它后面的名字就不换了。** 量过：在这三条规则上面加一条 `content: "__MSG_no_such_entry_66__"`，下面两条的 `content` 就成了 `__MSG_opt_disconnect__` 这串字本身，按钮成了 212.3125 px。它前面的名字还换不换没量。所以样式表的注释里也不要写出这种写法的名字；`tests/unit/disconnect-width.test.ts` 守着整份样式表里只有这两个名字。
  - 这两条字是原样放进引号里的，消息文件里这两条不能有 `"`、`\`、换行（同一个文件守着，中英文都看）。
  - 规则只在 `#disconnect` 上。「知道了」「改地址」「再取一个短码」这些同一类的按钮（`button.ghost`）还是各自那几个字的宽度。伪元素里的字不在 `textContent`、`innerText` 里；浏览器自己的无障碍树里，按钮的名字和它下面的文字都只有看得见的那几个字（`tests/e2e/disconnecting.test.mjs` 最后一条在三个时刻各读一次）。
- **回的是 2xx 不等于核心答了。** 挡在核心前面的东西（它自己地址前面的网关、检查 HTTPS 的代理；地址是 `http://` 时路上的任何一层）可以回 200 加它自己的页面或 JSON。所以 2xx 只在长得像契约里那个接口的成功应答时才算核心的：契约标了 `required` 的字段都在、类型对，没有应答体的看 204（`src/lib/api.ts`，每个接口一条）。认不出的 2xx 不算存入：刚按的排进队列并说一句，队列里重发的留着不出声。往上传地址 PUT 那一步，契约写了成功就是 204、没有应答体（spec#76），所以也只认 204：回来别的 2xx 当作不是核心答的，那一条照样排队（extension#36）。字节到没到仍由后一步 `complete` 判；回来的要是也是 204，这一步认不出，`complete` 会说没收到。
- **选项页只等它正在等的那一次「断开」的回答；页面显示的换成了另一个连接，就不再等（extension#68）。** 按下「断开」到回答回来最长 20 秒（`src/lib/api.ts`）。这段时间里这个浏览器可能被撤销、发现了、又用新短码接入。以前新连接的页面上「断开」一直禁着、变淡，要等旧回答回来；现在当场能按，想断开的人不被一条等不来的回答挡住。`src/options.ts` 记着页面在等哪一次按下、那一次是给哪个连接按的（`waitsFor`）；`init()` 发现页面显示的是另一个连接时不再等它，把按钮放开。旧回答不管什么时候回来（在新的那次按下的回答之前、之后，或者根本没有新的按下），第一行就被丢掉：不动按钮和它的字，不写「没断开」那一句，**不读也不写存储**（用例把页面对 `chrome.storage.local` 的每一次读、写、删记下来，旧回答回来的那一段是空的），也不补发。要记住的：
  - 「另一个连接」是指页面显示着一个连接、而且不是按下时的那个。没接入的那一段（撤销被发现、还没重新接入）不算：那时按钮不在页面上，照旧禁着，旧回答回来照旧处理。
  - 同一个连接上不变（extension#62）：按下到回答回来，按钮是「正在断开…」、禁着、变淡。新连接上再按也是这样的一次，等的是它自己的回答。
  - extension#59 的 `still`（回答回来时读一次存储、和按下时用的凭据比）还在，只对页面还在等的回答做：管的是存储已经换了、页面还没跟上的那几毫秒。extension#61 说的那条缝（那次读回来到清之间）对这种回答照旧，这张没动它。

## 图片

- **别的网站的图片，扩展读不到字节。** 没有 CORS 头的跨站图片，页面里 `fetch` 不行，画到 canvas 上会被污染，service worker 没有那个主机的权限也不行。大部分网站的图片都放在别的域名上。现在的做法：读不到就把图片的地址当链接存入。要真的存图片本身，得申请所有网站的主机权限，这和「权限最少」冲突，没做。
- **`executeScript` 的返回值只能是能序列化的东西。** 图片从页面拿回来时转成 data URL。
- **service worker 里有 `OffscreenCanvas` 和 `createImageBitmap`**，转 WebP 不需要另开页面。SVG 在 worker 里解不了，会走上面「存成链接」那条路。
- Chrome 的 canvas 输出的 WebP 头有三种写法（`VP8 `、`VP8L`、`VP8X`），取尺寸时都要认。

## 测试

- **Playwright 里加载扩展要 `channel: 'chromium'`**，旧的无头模式加载不了扩展。
- **装好后自己打开的选项页会抢走当前标签页。** 用调试协议点工具栏按钮之前，先等选项页开完，再把要点的页面切到前面，不然点到的是选项页。
- **`Extensions.triggerAction` 要在浏览器级的会话上调，`targetId` 要用 `tab` 类型的目标**，用页面的目标会报 `Action can only be triggered on a tab target`。
- **Playwright 不许启动参数里出现不带 `-` 的词**（它当成要打开的网页），所以 Mac 上不能用 `-AppleLanguages (zh-CN)` 换语言。`KE_LANG=zh` 的做法是测试构建把中文的消息文件放到浏览器会去找的位置。
- **上一句话还没消失时，下一句已经来了。** 断言那一句话之前先等到它变成期望的那句。
- **用例里要真的停掉 service worker，用 `Target.closeTarget`。** 从选项页的调试会话 `Target.getTargets` 里找到 `type` 是 `service_worker` 的目标，再 `Target.closeTarget`。`ServiceWorker.stopAllWorkers` 在这里停不掉（5 秒后还是原来那个）。停没停掉，看事先放在 worker 里的一个全局变量还在不在（`tests/e2e/not-saved-lines.test.mjs` 最后一条）。
- **这个仓库的提交会过 gitleaks。** 「像密码」的测试样例要写成看起来不像真凭据的样子（重复的字符），不要关掉扫描。
- **核心的开发端口 8791 在 Cheney 的 Mac 上被别的服务占着**（2026-11-24 看到的是 `browser-relay` 的 `relay/server.mjs`，对 `/v1/meta` 回 `{"error":"not found"}`）。对着真的核心跑之前先确认 8791 上答话的是核心。
- 本机的 `rm`、`cp` 是带确认的别名，脚本里用 `command rm -f`、`command cp -f`。`cp` 覆盖已有文件时也会问，没人答就是「不覆盖」、文件原样不动，还原备份时很容易以为已经还原了：还原后 `diff` 一次。

## 从原型学来的

- 请求不带浏览器的 cookie（`credentials: 'omit'`）：这个浏览器在核心那里只凭设备的凭据被认出来，撤销才真的管用。
- 右键菜单给的 `selectionText` 是压平了的，没有换行，还可能被截断。要保留换行得到页面里读一次选区。
- Mac 上的 Chrome 在文字上右键会自动选中那个词，所以右键菜单里常常同时出现「网页」和「选中的文字」两项，浏览器会把它们收进一个子菜单。这是浏览器的行为，改不了。

## 图片的告知（QA #87）

- **图片存成了它的网址，那一句要说实话。** 右键「存入这张图片」读不到图片的字节（别的站的图、SVG）时，存的是图片的网址（`imageAsLink`）。刚存下来的，说「这张图片取不到，存入了它的链接。」；**在离线队列里等着的，只说扩展本地知道的事：「这张图片取不到，排队的是它的链接。」**（`queued_image_as_link`；不说「会改存」，那是在替核心保证以后一定存入，Project 7213889512），不能把已经存下来的那句接在队列那句后面：队列那句说「还没存入」，后面再说「存入了」就是自相矛盾（QA 复验抓到的）。之前已经存过的（`duplicate`）和没存成的，仍然是核心原来的那句，那才是真的。纯函数是 `lib/messages.ts` 的 `sentenceInstead`（参数 `Said`：`done` / `waiting` / `added` 三样各只在它为真的地方说），有单元测试。
- **压缩的说明放在选项页，不放右键菜单，不弹窗，也不在每次存入的那句里。** `opt_images`，在「怎么用」下面一行小字。这一个入口核实过：右键图片菜单（原图不上传，最长边按契约的 `image_long_edge_px`）。别的入口没核，不写。
- **动图被画成一张静态图，要自己数帧，只在多于一帧且图真的存下了时才说。** `createImageBitmap` + `OffscreenCanvas` 只画一帧。不能因为类型是 `image/gif` 就说，静态 GIF 没丢东西；反过来 APNG、动态 WebP 一样只剩一帧，也不能因为不是 GIF 就不说（#87 裁定 2026-11-28）。按字节数，不按类型：`lib/frames.ts` 的 `imageFrames` 看文件头认格式（和网页的 `src/frames.ts` 是同一份算法）。GIF 顺着块数图像描述符（`lib/gif.ts`）；APNG 读第一个 `IDAT` 之前的 `acTL` 帧数；WebP 只有 `VP8X` 头里的动画标志置位才数 `ANMF` 块，带 `VP8X` 但没有动画标志的（色彩配置、透明度、元数据）是静态图。多于一帧才在核心那句后面加 `gif_one_frame`「动图只保留了一帧。」；说「一帧」，不说「第一帧」。排队的、重复的、没存成的、图因配额没存下的（`saved_image_skipped_quota`）都不加。HEIC 序列、动态 AVIF 不在范围内。
- **选项页那一行是市场主稿的原话。** `opt_images` = 「存入的图片会先在你的设备上处理，原图不上传。」（marketing `14726f8` 的 `content/copy-drafts/image-save-notices.md`）。「不写的」那几样不要加。

## 圆角和色表（QA #107，spec e139a47）

- **只换 `src/tokens.css`，设置页的卡片、输入框、按钮会全变成 14px。** 三处原来都写 `var(--ke-radius)`，新刻度里卡片是 20、按钮是 999（胶囊），输入框才是 14。所以换色表时必须同时改组件选择器：`.card` 用 `--ke-radius-card`，`button` 用 `--ke-radius-control`，`input` 仍用 `--ke-radius`。`tests/e2e/extension.test.mjs` 里 W8 那条用真的设置页（展开「高级设置」）读浏览器算出来的圆角：卡片 20px、地址输入框 14px、保存按钮 999px。
- **`src/tokens.css` 是 spec 的逐字副本，没有同步脚本，手拷。** `cp ../spec/design/tokens.css src/tokens.css`，再 `diff` 一次确认两边一样；半份（只抄圆角或只抄色表）会让同一个界面里新旧两套值混在一起。
- **页内提示（`src/page.ts`）在宿主页面的 shadow root 里，读不到我们的 CSS 变量，圆角只能写死。** 提示框 14px（= `--ke-radius`），两个按钮 999px（= `--ke-radius-control`）。`tests/unit/tokens.test.ts` 把这两个写死的数和 `tokens.css` 对着，刻度以后再改时会先红；同一条 e2e 在带按钮的提示（像密码的提问）上读计算值。提示的颜色（`#0B0B0B`、`#2C2C2C`、`#6B6B6B`）这次没动，也没有测试固定它们。

## 发布包的版本号（extension#8）

- **发布 ZIP 里 `manifest.json` 的 `version` 以前一直是 `1.0.0`。** v1.2.1 和 v1.2.2 的 ZIP 内容不同（38,589 与 38,594 字节），manifest 却完全一样，没法从浏览器的扩展页看出装的是哪一版。原因：`build.mjs` 把 `package.json` 的版本写进 manifest，而发布工作流在 semantic-release 算出下一个版本**之前**就打了包，`package.json` 又一直是 `1.0.0`（没有谁去改它）。已经发布的两个资产不改、不重传。
- **现在的做法：** 打包交给 semantic-release 的一个本地插件 `dev/release-zip.mjs`（`.releaserc.json` 里列在 `@semantic-release/github` 前面）。它的 `prepare` 步骤在版本号算出来之后、打 tag 和建 GitHub Release 之前运行：用环境变量 `KE_VERSION` 把版本传给 `build.mjs`，生成 `keepessence-extension.zip`，再用系统的 `unzip -p … manifest.json` 从**这个文件**里读回版本，和发布的版本不一样就抛错。`prepare` 抛错时 semantic-release 在打 tag 之前就退出，什么都没发布。`release.yml` 里原来那两步（`npm run build`、`cp`）去掉了，它们早于版本号。
- **普通的 `npm run build`（本地、CI 的 artifact）仍然是 `package.json` 的 `1.0.0`。** 那不是发布包，别拿它当发布包的版本去比。
- **`semantic-release --dry-run` 不运行 `prepare`**（日志是 `Skip step "prepare" … in dry-run mode`），所以不能用它演练这道检查。离线演练：`node dev/release-zip.mjs 99.0.0`（造一个编造版本的包并检查；CI 的「release ZIP drill」步骤跑的就是这条，外加 `node dev/release-zip.mjs --check keepessence-extension.zip 99.0.1` 必须失败）。要演练「检查失败时不发布」，用一次性的本地裸仓库当 origin，去掉 `@semantic-release/github`，真跑一次 semantic-release；`--repository-url` 要写 `file:///…`，写本地路径会让 release-notes 插件报 `Invalid URL`。
- **检查读 ZIP 用的是系统的 `unzip`，不是 `build.mjs` 里自己写的 ZIP 写入器。** 这样看到的和人解压时看到的一样；GitHub 的 ubuntu 运行器有 `unzip`，没有的机器上检查会失败，不会悄悄跳过。
- **判断「这个文件是不是被直接运行的」，别拿 `resolve(process.argv[1])` 去比 `fileURLToPath(import.meta.url)`。** 后者是真实路径，前者是调用者写的路径；经过软链接（Mac 上 `/tmp` 就是一个）两边不等，命令什么都不做就退出 0，该拒绝的包悄悄放过，没有任何输出。`dev/release-zip.mjs` 现在两边都取 `realpathSync`，读不出路径时当作「不是命令」而不抛错（semantic-release 也加载这个文件，加载时抛错会让发布失败）；`tests/unit/release-zip.test.ts` 里有一条经软链接运行命令的用例。能不用这种判断就不用：入口和库分成两个文件，入口无条件执行。这条在 PR #9 合并后才发现（它的 CI 在 Linux 上，没有软链接，空操作会让「release ZIP drill」变红，所以没拦住）。

## 「没存进去」卡片：标题、小字、被截的行的小提示（extension#71）

- **判断一行字是不是被截了，别用 `scrollWidth > clientWidth`。** 这两个数是取整的，文字只比盒子宽不到 1 px 时两个数相等，说「没截」，可浏览器已经画了「…」。在 ms 上 Playwright 的 Chromium 里量到的（英文界面，一行的名字）：窗口 518 px，`A made-up article: how to brew a good pot of tea`，盒子 354.609375、文字 355.453125，`scrollWidth` 355 = `clientWidth` 355；窗口 467 px，`编造的一篇文章：怎样泡一壶好茶，三分钟`，盒子 303.609375、文字 304，304 = 304。两处「…」都画出来了。中文界面也有一处（窗口 525 px，盒子 355、文字 355.453125，355 = 355）。**现在的做法**（`src/options.ts` 的 `cut()`）：比两个带小数的宽度，文字的是 `Range.getBoundingClientRect().width`（`selectNodeContents` 那一行的名字），盒子的是名字自己的 `getBoundingClientRect().width`。量过：英文、中文界面各 501 个窗口宽度（700 到 200）× 5 行，这个比法和「把文字单独排一遍的宽度比盒子宽」处处一致，页面写的 `title` 也处处跟着；每行刚放得下的那个宽度左右各 8 px、共 68 处拍了照（有「…」和不画「…」各一张，比两张图），画没画和这个比法处处一致。CI 的 Linux 上没有这样整段扫过，那边靠 `tests/e2e/not-saved-lines.test.mjs` 的第 13 条：运行时找到每行刚放得下的宽度，在它两边一个像素一个像素地扫。
- **选项页的脚本只在 `cut()` 一个函数里向浏览器要尺寸，只读不写。** extension#66 定的「脚本不量按钮、不写宽度」还在：`tests/unit/disconnect-width.test.ts` 现在查的是：`getBoundingClientRect` 只在 `cut()` 里出现两次、都只读 `.width`、结果只用来比大小；`cut()` 只被 `tips()` 调用，两个函数里都不提 `#disconnect` 和任何按钮；整个脚本里仍然没有 `scrollWidth`、`clientWidth`、`offsetWidth`、`.style`、`setProperty`、`getComputedStyle`。「一行字有没有被截」样式表自己答不了（CSS 没有「溢出了才给属性」的写法，`title` 也不是样式表能写的），所以只能在脚本里量。
- **小提示的字取自那一行自己显示的字（`name.textContent`），不取存下来的地址或标题。** 一行显示标题，小提示就是整个标题（不是它的地址）；一行显示地址，小提示就是那个地址；显示「一条没有标题的内容」的那行窄到被截时，小提示也是这几个字。以后改一行显示什么，小提示自己跟着变，`tips()` 不用动。
- **窗口变宽变窄时怎么保持对：** `new ResizeObserver(tips).observe($('not-saved-list'))`，列表的尺寸一变就重看一遍，浏览器每画一帧最多一次；窗口宽过页面的最大宽度（`main` 的 `max-width` 加两边留白，量到是 660 px 起）以后列表不再变宽，就一次也不跑。量过 100 行：窗口从 500 px 一像素一像素拉到 560 px 跑了 60 次，每次约 0.3 到 0.4 毫秒；从 1280 px 拉到 1220 px 跑了 0 次。卡片从隐藏变成显示时列表从没有尺寸变成有尺寸，也会重看一遍。`tips()` 先把每一行都量完，再写 `title`，读和写不交替。不要改成听窗口的 `resize`：页面的字号在 640 px 上下不一样（`tokens.css`），那里文字宽度会跳，听列表的尺寸才不漏（第 13 条用例在那个位置两边也扫）。
- **浏览器自带的小提示拍不进页面截图。** 在 Playwright 的 Chromium 里把指针停在被截的那一行 2.5 秒，页面截图和不放指针的那张逐字节相同（试过一次）。证据只能给 `title` 属性的读数，别再花时间试。
- **`title` 和名字相同的链接，Chromium 的无障碍树里没有多出一份描述**（`role: link`，`name` 是那行字，`description` 空）；「知道了」按钮的描述仍然是那一行的字（`aria-describedby`），有没有 `title` 都一样。第 2、12 条用例读的是调试协议给的无障碍树。
- **小字有两句，看「有没有一行是链接」。** 有一行能点开（`lineShows(line).href` 不是空）用 `opt_not_saved_next`（「点开标题回到那一页，再存一次。…」），一行链接都没有时没有标题可点，用 `opt_not_saved_next_nolink`。和列表在同一处、每次行变了都重新定，最后一行链接被「知道了」清掉就换成短的那句。

## 「没存进去」的行：地址里的「用户:口令@」不留、最多留 7 天、没标题的行只显示到问号前（extension#73）

- **去掉「用户:口令@」是在地址的文本上做一次替换，不经过 `new URL`。** （`src/lib/notsaved.ts` 的 `bare()`）拿掉的是协议后面那两道斜杠之后、第一个 `/`、`?`、`#`（或 `\`，浏览器在那里把它当 `/`）之前、最后一个 `@` 连同它前面的那一段；别的字符一个不动，顺序不变，问号后面和 `#` 后面逐字节是进来时的样子。`new URL(...).href` 会顺手改别的（主机名变小写、算掉路径里的 `.` 和 `..`、没有路径时补一个 `/`），所以不用它「拆开再拼回去」。单元用例只拿 `new URL` 当对照：留下的地址交给它解析，用户名和口令都是空的，整个地址和「进来的地址去掉这两样」解析出来的一样。
- **`bare()` 先去掉地址里的制表符、换行、回车，再找那一段（extension#81）。** 留下的地址就是去掉这三种字符之后、再去掉那一段的地址；没有这三种字符、也没有那一段的地址逐字节原样回来。写成 `%09`、`%0A`、`%0D` 的不是这三种字符本身，不动。
- **排着队的、重发的、送给核心的地址也不带那一段（extension#81）。** 一次按下在 `background.ts` 的 `newSave` 里变成一条存入，地址先过 `src/lib/address.ts` 的 `bareRequest`（用的还是 `bare()` 这一个函数，没有第二份）；请求里放地址的只有 `url` 一个字段，标题和文字不看。worker 读队列只有 `withQueue` 一处，读到的先过 `bareQueue`：旧版本排进去、带着那一段的条目在这里去掉，别的不动（键不变，所以对核心还是同一条），和存着的不一样才写回。没接入时 `flushQueue` 在读队列之前就返回，所以另有一个只读不发的 `tidyQueue()`，worker 启动、`onStartup`、`onInstalled` 各叫一次。以后在别处造一条存入（不经过 `newSave`），要从已经去过的那条请求派生，或者自己过一次 `bareRequest`。
- **队列里读到不是一次存入的条目，就跳过并丢掉，不抛错（extension#85）。** 什么算一次存入只在一处定：`src/lib/address.ts` 的 `isSave`——条目是一个记录（不是 `null`、不是列表），它的 `request` 也是一个记录。不算的有：条目是 `null`、数、文字、真假、列表；没有 `request`；`request` 是 `null`、数、文字、真假、列表。存着的 `queue` 整个不是列表时当作里面一条存入都没有，下一次读就写回空列表（以前是每次读都抛错，什么都发不出去，也排不进新的）。扩展自己从不写这样的条目；以前 worker 读到前几种就抛错（`bareQueue` 里读 `request.url`），排在它后面的好条目永远发不出去。
- **丢掉靠的是 `withQueue` 原有那一句「和读到的不是同一个列表就写」，`src/background.ts` 和 `src/lib/queue.ts` 一行没改（extension#85）。** `bareQueue` 先过 `savesOf`（只留 `isSave` 的），再去掉地址里那一段；有条目被拿掉，交回的就是另一个列表，`withQueue` 就在这一次读里把它写回存储。每一条都是存入时 `savesOf` 把读到的那个列表原样交回（同一个对象），一次都不写——别在这里改成 `filter` 之后直接返回，那样每次读都会写。被丢的条目不出声：它不是「没存进去的一次存入」，不留行、不标「!」、不通知；`lineOf` 根本不会见到它。
- **有 `request` 记录的条目一律算存入，不丢（extension#85）。** 缺 `key`、`key` 不是文字、`at` 不对、`request` 里的字段不对：都可能是人的一次存入，照旧发，核心说了算，核心不收的照旧留一行。`at` 哪里都不读。`image` 不成样子的条目、`request.title` 不是文字的条目也一样不丢（cto 在 extension#85 上定的：有 `request` 的条目不丢）；它们当时还会在别处抛错，extension#87 补上了，见下一条。
- **有 `request`、别处坏了的条目不抛错，不挡住排在后面的条目（extension#87）。** `image` 不成一张图的样子、`request.title` 不是文字的条目照旧算存入、照旧发，了结时照旧说「没存入」并留一行。以前会抛错的三处：① 数队列大小的 `sizeOf`（`src/lib/queue.ts`）只数是文字的部分，不是文字的算 0。以前 `image` 是 `{}`、文字、`true`、列表、或没有 `base64` 时这里抛错，它排着队时新按的存入排不进去，页面上也不出那句话。② 图片的字节只经 `src/lib/image.ts` 的 `bytesOf` 做：`base64` 不是文字、或解不开，交回 `null`，`send`（`src/background.ts`）当场把这一条了结为没存入（它自己的 `no_bytes`），说现有的「读不到这张图片。」（`why_image`），什么都不上传（cto 在 extension#87 上定的）。以前 worker 自己调 `fromBase64`，解不开就在每次发队列时抛错，排在它后面的好条目永远发不出去。别在 `send` 里再直接解 `img.base64`。`image` 整个不成样子的（`{}`、文字、`true`、数、列表）走不到这一步：向核心要上传位置时带的就是它那几个不成样子的字段，核心说了算；`image` 是 `''`、`false`、`0` 的当作没有图，请求不带图发出去，也是核心说了算。③ 标题只经 `src/lib/items.ts` 的 `titleOf` 读：不是文字就当没有标题（cto 在 extension#87 上定的），「没存进去」那一行出地址（到 `?` 为止），没有网页地址就出「一条没有标题的内容」；放弃时用地址的主机名称呼它，没有就用不带名字的那一句。做那一行的 `lineOf` 和起名字的 `nameOf` 都经它，别处不直接读 `request.title`（单元用例按源码守着）。以前 `lineOf` 在核心拒掉之后抛错，这一条既没有行也没有通知，同一次发送里排在它后面被拒的也跟着没有。没加字、没改字。发给核心的请求原样不动：标题不是文字的那一条照旧带着它那个标题发出去。
- **选项页数「有 N 条排着队」也经同一处（`savesOf`），但它只读不写（extension#85）。** 存储里的坏条目由 worker 下一次读队列时丢：worker 启动、`onStartup`、`onInstalled`、按下保存、接入着时每次发队列。没接入时 `flushQueue` 在读队列之前就回去了，那一次不读也就不丢。用例要让选项页自己读到坏条目，得用 `addInitScript` 换掉那一页的 `chrome.storage.local.get`：真放进存储的话，worker 一醒就先丢掉了，页面读不到。
- **没有定时器，也没有 `alarms` 权限。** 满 7 天的行在这些时候从存储里拿掉：worker 每次启动（顶层的 `void tidy()`）、`onStartup`、`onInstalled`、每次改这些行（又一条没存进去、点了「知道了」，都走 `withLines`）、选项页读到有一行该走了（页面发 `ke-tidy`，写的仍然只有 worker）、选项页重新被显示（`visibilitychange` 变成 `visible` 时只重看这些行，用的是打开时也用的那个函数 `look()`；不走整个 `init()`，见下一条）。「7 天」只写在一处：`NOT_SAVED_MS`。谁读这些行都经过 `keptAt(lines, now)`：满 7 天整就走，差 1 毫秒还在；什么都不用改时它把原来那个数组原样还回来，调用的一方据此不写存储。
- **选项页重新被显示时只重看这些行，别走整个 `init()`（extension#80）。** extension#73 当初让它走打开页面时的整条路。`init()` 在没接入、手上没有等着的短码时会重新开始接入（短码被拒、过期、没取到之后都是这样），还会把地址框改回存着的地址。v1.4.2 上真切标签页量到的：切回来 120 毫秒内「被拒绝了」那句换成了新短码，没按任何东西就向核心多要 1 个；地址框里打了没保存的字被改回。现在这个监听只读 `notSaved` 一项、不写，交给 `look()`（过 `keptAt`、必要时发 `ke-tidy`、重画那几行；`init()` 读完也调它，规则只有一份）；变 `hidden` 时什么都不做。以后要在「页面重新被显示」时多做一件事，就单加那一件：`init()` 是跟着存储走用的，存储没变时再走一遍，会把没接入那一面重做。有一行到期被 worker 清掉时，那次写是一次只有 `notSaved` 变了的存储变化，页面只跟着重画那几行（见下一条）。
- **存储里只有 `notSaved` 变了，页面只重画那几行，不走 `init()`（extension#80）。** `storage.onChanged` 按这一次变化里有哪些键分：`credential`、`device`、`server` 有一个变了，走整个 `init()`（extension#83 之前 `queue` 也算在里面，见下一条）；这三个都没变、`notSaved` 变了，把这次变化带来的新行交给 `look()`，别的不碰。原因：worker 清到期行、点「知道了」，到页面这边都是一次只写了 `notSaved` 的存储变化；以前跟着走 `init()`，没接入、手上没有等着的短码时它会重新接入。量到的（页面是手工标成 hidden / visible 的）：写着「被拒绝了」时切回来、恰有一行满 7 天，那一句被新短码换掉，向核心多要 1 个；「被拒绝了」时点「知道了」也一样，v1.4.1 就是这样。分的依据只有键名，不记「这次是不是我请 worker 写的」：那种记号靠先后，两次写挨得近就分错。以后往 `init()` 里加从 `notSaved` 来的画面，这条短路也要画到：现在只有那张卡片，全在 `notSaved()` 里，浏览器用例拿它和当时新开的选项页逐字比（`tests/e2e/options-shown-again.test.mjs` 第 8 条）。
- **存储里 `queue` 变了、接入和地址没变，页面只重画「有 N 条排着队」那一句，不走 `init()`（extension#83）。** 没接入时在别的标签页按了保存，worker 把这一条放进队列。以前选项页跟着走 `init()`：写着「被拒绝了…」（或「短码过期了…」「没取到短码…」）的那一句被新短码换掉，页面上什么都没按就向核心多要 1 个（量到的，三句都一样）。现在监听里 `notSaved` 和 `queue` 各问各的：`queue` 变了，读一次 `credential` 和 `queue`、不写，交给 `queueSays()`；`init()` 读完也调它，页面从队列画出来的东西（没接入时卡片顶上那句、已接入时底下那行小字）只在这一个函数里。画哪一句要看接没接入，所以连 `credential` 一起从存储读，不拿这次变化带来的值去配页面记着的接入。分的依据还是只有键名，不看页面此刻写着哪一句，所以三句是一样守的。`queue` 和 `notSaved` 同一次变：两块都重画，不走 `init()`。扩展自己只有一处这样写：别的选项页标签里改地址时那一次 `remove`（那个标签页没接入时，这次变化里只有 `meta`、`queue`、`notSaved`）；紧跟着的 `write({ server })` 是另一次变化，仍走 `init()`，所以「别处改了地址，这一页重走 `init()`」没变。worker 写队列和写行从来是分开的两次。`credential`、`device`、`server` 在这次变化里就走 `init()`，不管还有什么一起变。以后往 `init()` 里加从 `queue` 来的画面，要加在 `queueSays()` 里：浏览器用例拿这两句和当时新开的选项页逐字比（`tests/e2e/options-queue-change.test.mjs` 第 1 到 5 条）。
- **队列变了，页面不再顺带做 `init()` 里别的事（extension#83）。** 不再把地址框改回存着的地址（打了没保存的字留着，量过）；不再重读那几行；不再重看地址的放行还在不在：放行被收回不是存储变化，页面要到接入或地址变了、或重新打开时才跟上（读代码得的，没量；extension#80 之后「页面重新被显示」也已经不看这一项）。
- **「!」跟着存储走，不另外管。** 最后一行到期被拿掉，就是一次把 `notSaved` 写成空，`storage.onChanged` 里的 `standing()` 把「!」去掉。`standing()` 开头先等正在进行的那次改行（`await lines`）：worker 刚启动时先排上 `tidy()` 再看「!」，不会按还没清过的行把「!」放回去。这一句只有单元用例按源码的字守着，浏览器用例造不出那个先后。
- **选项页开着的时候，存储里它关心的键一变（队列也算）它就重读这些行。**（extension#83 之后队列变了不再重读；接入或地址变了才重读，行自己变了就看这次变化带来的那几行。）所以「又一条没存进去时顺手拿掉到期的行」要在选项页关着的时候测；开着的话先动手的是页面那一次读（它请 worker 清理），写会分成两次。
- **用例里的时钟：不真等。** 把 worker 和选项页里的 `Date.now` 换成返回用例给的时间（扩展算这 7 天只读它）；新开的选项页用 `addInitScript` 在它自己的脚本之前换好。worker 重启后换掉的 `Date.now` 就没了，所以「worker 启动」那一步不用假时钟，而是把行的时间写成从真实时间往回数 7 天。
- **时刻比现在晚的行不改写（extension#81）。** `keptAt` 里只有「不是数」和「比现在晚出 7 天以上」才把时刻改成现在；晚不到 7 天（含正好 7 天）的行原样留着、算还在。机器的钟慢过一阵再对回来，行还是自己的时刻、自己的 7 天，慢着读的那一次什么都不写。钟慢 7 天以上读过一次，对回来后行照旧提前走（认下的）。用例里的「钟慢」是把 worker 和选项页的 `Date.now` 设得比行的时刻早；worker 重启后是真钟，所以「worker 启动」不在那条用例的几次读里。
- **`chrome.runtime.onStartup.dispatch()` 和 `chrome.runtime.onInstalled.dispatch({ reason: 'update', previousVersion: … })` 在 worker 里能叫到登记过的监听器**（Playwright 的 Chromium 159，量过）。用例用它们代替真的重启浏览器、真的覆盖安装。
- **被调试协议关掉（`Target.closeTarget`）的 worker，对它的 `evaluate` 可能永远不回。** 头一次跑时一条用例因此卡满了 120 秒。现在问 worker「还在吗」限时 1.5 秒，关掉之后先等 0.5 秒再看。
- **扩展里不是选项页的页面（`chrome-extension://<id>/manifest.json`）也能读存储、读「!」、发消息叫醒 worker。** 用例在选项页关着、worker 停着的时候用它看结果：从它读不会叫醒 worker，也不会让谁去读这些行。
- **无头 Chromium 里页面的可见性不会变。** 量过：另开一个标签页放到前面、`Target.activateTarget`、`Page.setWebLifecycleState` 设成 `frozen`、用 `Browser.setWindowBounds` 把窗口最小化，`document.visibilityState` 都一直是 `visible`，`visibilitychange` 一次也没发。所以「选项页重新被显示」那条用例是手工的：改掉 `document.visibilityState` 和 `document.hidden` 两个属性，再在 `document` 上发一个 `visibilitychange`。真浏览器里切标签页时发生的事，这条用例没有跑到。

## 排着队的那一页重发时答「存过了」，选中的文字另存一条（extension#41）

- **「这一页答存过了、请求里带着字 → 把字单独发一条」只在一处定：`src/lib/queue.ts` 的 `selectionLeft`。** 当场按下（`background.ts` 的 `deliver`）和排队重发（`replay`）都从它拿那一条，连键一起。键是**那一页的键后面接 `:selection`**（36 + 10 = 46 个字符，契约收 8 到 128）。那一页的键按下时生成、重发不变，所以同一次按下不管发几遍，字都是同一个键，核心 7 天内对同一个键只存一次、答第一次的回答。
- **字没送成的时候，队列里留着的还是那一页那一条，不另外放一条「字」。** 下次重发先发那一页（同一个键，核心还是答 `duplicate`），再发字（同一个键）。好处是队列的格式、上限、409 的两分钟和第六次放弃、到头没成时那一行（`ended` → `lineOf` → `withLines`）都不用为它另写；worker 在两次请求之间被停掉也一样，因为队列是整趟发完才写一次，存着的还是那一页。到头没成时结束的是那一页那一条，行和通知用的是它的标题和地址（和任何一条「选中的文字」没存成时显示的一样）。
- **重发这边另存成了：哪儿都不说，不进任何页面，排着队的那一条也不多记东西。** 这是在 extension#41 上定的：README 写着「不点不注入」和「你不点它的时候，它只做一件事：把排着队的条目送出去」，是对装的人的保证。量过（打包版，真按工具栏按钮，Chromium 159）：按过之后，那个页面只要没离开那个网站，扩展就一直进得去（排着队的时候、别的页面在前面的时候、worker 停了重起之后都行；去了别的网站就进不去了，再回到原来的地址也进不去）。所以「重发时在那一页上说一句」不加权限也做得到，做过，又拿掉了：**做得到，但不做**，人没点的时候进页面就是改那句保证。以后想在重发时对页面做点什么，先看这一条。
- **「重发时没碰任何页面」怎么守。** 两头各守一次，互不依赖。worker 那头：把 `chrome.scripting` 和 `chrome.tabs` 的每个函数包一层，叫一次记一个名字（记在 `chrome.storage.session`，worker 重起也还在），调用照常进行。页面那头：调试协议的 `Debugger.scriptParsed`，浏览器在那个页面里每编译一段脚本都报一次，不管在哪个世界；数其中落在本扩展自己那个世界里的（`Runtime.executionContextCreated` 给出每个世界的 `origin`，扩展的是 `chrome-extension://<id>`；Playwright 自己那个世界的 `origin` 是页面的）。两头都先读到「按下」那一次（按下确实进页面：读选中的字、显示那句话，各一次），清掉，重发之后都得是空的。问「现在这个 worker 是不是被看着的那一个」时不能顺手把那一层包上去，不然中途重起过的 worker 会被当成「什么都没做」。单元用例另守源码：重发这条路上的函数里不出现 `chrome.scripting`、`chrome.tabs`，到头没成时说话的两处第一个参数都是 `undefined`（没有页面可说，`toast` 第一行就返回）。
- **用例：核心收下了、回答没到。** 假核心多了一个开关 `state.holdAnswer(request)`：条目写进去、回答记在键下之后，先等它，再发回答。用例在等的时候把 worker 关掉（`Target.closeTarget`），再放开：回答发给了一个已经不在的请求。新 worker 把两条都重发，核心按键答第一次的回答，条目还是一条。
- **用例里别等那句话自己消失。** 排着队那句要 6 秒才走，十几条用例就是一分多钟。用例把页面上那一条直接拿掉（它自己的定时器到点时找不到它，什么也不做），听「之后页面说了什么」从动手之前开始听、到队列清空后两秒为止。
- **用例里别在 worker 里给自己发消息。** `chrome.runtime.sendMessage` 从 worker 发出去，worker 自己的监听器收不到；要让它像选项页那样收到 `ke-flush`，从扩展的另一个页面发。
