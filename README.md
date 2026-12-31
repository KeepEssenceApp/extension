# KeepEssence extension

KeepEssence 的浏览器扩展：把网页、文字、链接、图片存进来。
The KeepEssence browser extension: save pages, text, links and images.

状态：可以开内测。你下载的那个包是哪一版，看 [Releases](https://github.com/KeepEssenceApp/extension/releases) 页面上它的发布标签；v1.2.1 和 v1.2.2 在浏览器里都显示 1.0.0。Chromium 系浏览器（Chrome、Edge、Brave），Manifest V3。还没上架任何商店，先以「加载未打包的扩展」的方式用。
Status: open for the internal beta. The version of the package you downloaded is its release tag on the [Releases](https://github.com/KeepEssenceApp/extension/releases) page; v1.2.1 and v1.2.2 both show 1.0.0 in the browser. Chromium-based browsers (Chrome, Edge, Brave), Manifest V3. Not in any store yet, so use it by loading it unpacked.

## 它做什么

| 你做的 | 存入的 |
|---|---|
| 点工具栏上的 KeepEssence 按钮，或按 `Alt+Shift+S`（Mac 上是 ⌥⇧S） | 当前网页：地址、标题。先选中一段文字再点，存的是这一段，带着这一页的标题和地址 |
| 右键 › 存入这个网页到 KeepEssence | 当前网页 |
| 选中文字，右键 › 存入选中的文字到 KeepEssence | 这段文字（保留换行），来源是当前网页 |
| 在链接上右键 › 存入这个链接到 KeepEssence | 这个链接 |
| 在图片上右键 › 存入这张图片到 KeepEssence | 图片本身：转成 WebP，长边不超过 1600 像素，来源是当前网页 |

- **一个动作**。没有弹窗，没有要再点一下的窗口。完成时页面右下角说一句话，几秒后自己消失。
- **不说比事实多的话**。核心答复了才说「已存入」；之前存过就说存过；没存入说原因；没联网就说排着队，联网后自动存入，那时不再出声。
- **像密码的内容先问**。选中的文字像密码或凭据时，页面上问一句，两个按钮：存入、不存。不悄悄上传，也不悄悄丢掉。识别规则不在扩展里，是从核心的 `GET /v1/meta` 取来的那一份。
- **只有「只存入」权限**。扩展看不到任何已存入的内容，没有任何读的界面，不收通知。
- **界面上不出现凭据**。接入用短码，凭据存在浏览器里，不显示、不能复制。
- 页面不让扩展动的地方（浏览器自己的页面、扩展商店）：工具栏按钮上出一个「!」，几秒后消失；系统允许通知的话，还会发一条通知说原因。
- 按钮上一直留着「!」：有内容没存进去。打开扩展的选项页，最上面列着是哪几条。
- 中文和英文，跟随浏览器的语言。

## 装上

1. 下载 [keepessence-extension.zip](https://github.com/KeepEssenceApp/extension/releases/latest/download/keepessence-extension.zip)，解压到一个以后不会删的文件夹。
2. 在浏览器地址栏打开 `chrome://extensions`（Edge 是 `edge://extensions`，Brave 是 `brave://extensions`）。
3. 打开右上角的「开发者模式」。（Edge 上叫「开发人员模式」，开关在页面左下角。）
4. 开了「开发者模式」后，上面会多出一排按钮。点「加载未打包的扩展程序」（有的版本写的是「加载已解压的扩展程序」，Edge 上是「加载解压缩的扩展」），选刚才解压出来的那个文件夹。要选的是打开后直接能看到 `manifest.json` 的那个文件夹。浏览器说加载不了，就是选错了一层：往里或往外换一层再选，不用重新下载。
5. 浏览器会自己打开扩展的选项页，上面有一个短码。点「打开 KeepEssence」（没登录会先让你登录），在打开的页面上核对短码，点「允许」。
6. 看工具栏右边有没有 KeepEssence 的按钮。工具栏上没看到它，就点拼图图标，在「存入到 KeepEssence」旁边点一下图钉。Edge 上一定要做这一步。以后点这个按钮一下，就存入当前网页。

这样装的扩展不会自己更新。出新版时：再下载，解压到同一个文件夹（盖掉旧的），回到第 2 步那一页，在「存入到 KeepEssence」那张卡片的右下角点圆箭头（鼠标放上去显示「重新加载」）。（Edge 上是一个写着「重新加载」的按钮。）卡片上的版本号变了就是更新好了，不用重新接入。扩展的选项页开着的话会被关掉，这是正常的。

1. Download [keepessence-extension.zip](https://github.com/KeepEssenceApp/extension/releases/latest/download/keepessence-extension.zip) and unpack it into a folder you will keep.
2. Open `chrome://extensions` in the address bar (`edge://extensions` in Edge, `brave://extensions` in Brave).
3. Switch on “Developer mode” at the top right. (In Edge the switch is at the bottom left.)
4. Click “Load unpacked” and choose the folder you just unpacked. Pick the folder that shows `manifest.json` as soon as you open it. If the browser says it can’t load it, you picked the wrong level: choose the folder one level in or out. No need to download again.
5. The browser opens the extension’s options page by itself, showing a short code. Press “Open KeepEssence” (you are asked to sign in first if you aren’t), check the short code on the page that opens, and press Allow.
6. Look for the KeepEssence button at the right of the toolbar. If it isn’t on the toolbar, click the puzzle icon and pin “Save to KeepEssence”. In Edge you always need this step. From then on, one click on that button saves the page you are on.

An extension installed this way does not update itself. For a new version: download it again, unpack it into the same folder (replacing the old files), go back to the page from step 2 and click the round arrow at the bottom right of the “Save to KeepEssence” card (hovering over it shows “Reload”). (In Edge it is a button that says Reload.) When the version number on the card changes, the update is done; you do not need to connect again. If the extension’s options page was open it is closed, which is expected.

自己构建：

需要 Node 22.18 以上。

```
npm ci
npm run build      # 生成 dist/ 和 keepessence-extension-<版本>.zip
```

然后照上面的第 2 步到第 6 步做，第 4 步选 `dist/` 这个目录。

浏览器记的是目录，不是副本：重新 `npm run build` 之后，到扩展卡片上点一下刷新。快捷键在 `chrome://extensions/shortcuts` 里可以改；如果 `Alt+Shift+S` 被别的扩展占了，要在那里手动设一次。

## 接入

1. 选项页上显示一个短码（比如 `K7M-2QX`）和这个浏览器的名称（缺省是「Chrome on Mac」这样，可以改；改了会换一个短码）。
2. 点选项页上的「打开 KeepEssence」，在打开的页面上核对短码，点「允许」。也可以在另一台设备上允许：那台设备要有「管理」权限，在 KeepEssence 的「设置 › 设备」里输入这个短码。
3. 选项页变成「已接入，这个浏览器叫……」。之后选项页上只有三样：名称、KeepEssence 地址、「断开」。

短码 10 分钟有效，只能用一次；过期或被拒绝后点「再取一个短码」。「断开」会撤掉这个浏览器，马上生效。在 KeepEssence 的「设置 › 设备」里也可以改名和撤掉；被撤掉后，下一次存入会排着队，并打开选项页让你重新接入。

还没接入就点了存入：这一条排着队，接入后自动存入。

### 自己架设的 KeepEssence

选项页里「自己架设的 KeepEssence」可以改地址（缺省 `https://keepessence.app`）。改的时候浏览器会问一次是否允许扩展访问那个地址。改了地址要重新接入；还排着队的条目不会带到新地址。

## 它能看到什么

| 权限 | 用来做什么 |
|---|---|
| `activeTab` | 只在你点了按钮、快捷键或右键菜单之后，只在那一个标签页里：读地址、标题和选中的文字，读你右键点的图片，显示那一句话 |
| `scripting` | 把那一句话放进页面，读选中的文字和图片。不点不注入，注入的东西不留在页面里 |
| `contextMenus` | 右键菜单里的四项 |
| `storage` | 存 KeepEssence 地址、这个浏览器的名称和凭据、从核心取来的共用规则、排着队的条目，以及没存进去的那几条的标题和地址（你点了「知道了」就删，最多留 7 天） |
| `notifications` | 只在页面放不了那句话的时候用 |
| `alarms` | 排着队的条目过一会儿自己再送一次，不用你再按 |
| `https://keepessence.app/*` | 只和你的 KeepEssence 说话。改成自己架设的地址时，再单独请求那一个地址 |

没有内容脚本，不在任何页面里常驻；不读别的标签页；请求不带浏览器的 cookie；不收集任何数据。你不点它的时候，它只做一件事：把排着队的条目送出去。它向浏览器要的是上面这几样里用户看得见的两样：读写 keepessence.app 上的数据、显示通知。

## 开发

```
npm run typecheck     # 类型检查
npm test              # 单元测试：像密码的识别（对着契约里的规则）、排队、那一句话怎么选、每种东西发什么
npm run build         # dist/ 和 zip
npm run test:e2e      # 端到端：真的 Chromium 里加载扩展（先 npx playwright install chromium）
npm run fake-core     # 一个假的核心，http://127.0.0.1:8794，只有扩展用到的那几个接口
```

目录：

| 路径 | 内容 |
|---|---|
| `contract/openapi.yaml` | 契约的副本。接口只在 [spec/contract](https://github.com/KeepEssenceApp/spec/tree/main/contract) 定，不在这里改 |
| `src/background.ts` | service worker：三个入口、存入的流程、排队、像密码先问 |
| `src/page.ts` | 放进页面里跑的三个函数：那一句话、读选中的文字、读图片 |
| `src/options.*` | 选项页：接入、断开、地址 |
| `src/lib/` | 不碰浏览器的部分：`secret`（像密码的识别）、`queue`（排队）、`messages`（那一句话）、`items`（发什么）；以及 `api`（契约里用到的那几个接口）、`image`、`store` |
| `src/tokens.css` | [spec/design/tokens.css](https://github.com/KeepEssenceApp/spec/blob/main/design/tokens.css) 的副本 |
| `src/generated/` | `build.mjs` 从契约生成：那几句话和两个上限，给从没连上过核心的浏览器用。不进仓库 |
| `dev/fake-core.mjs` | 假的核心，读契约里的规则和上限 |
| `tests/unit/`、`tests/e2e/` | 测试 |
| `docs/pitfalls.md` | 踩过的坑 |

用到的接口只有这些：`GET /v1/meta`、`POST /v1/device-codes`、`GET /v1/device-codes/{code}`、`POST /v1/items`、`POST /v1/assets`、上传地址、`POST /v1/assets/{id}/complete`、`GET /v1/devices/me`、`DELETE /v1/devices/me`。存入的请求只有契约里 `SaveRequest` 的那几个字段，不带标签，不带初筛信息。

### 测试怎么跑的

自动化的浏览器按不了工具栏按钮、快捷键和右键菜单。所以有两套端到端测试：

- `tests/e2e/extension.test.mjs` 用测试构建（`dist-test/`，`node build.mjs --test`）。它比正式构建多三样：能动 `http://127.0.0.1` 上的测试网页；缺省地址是本机的核心；service worker 里多一个 `keTest`，直接调三个入口后面的处理函数。按下之后的一切都是真的代码、真的页面。测试构建不打包。
- `tests/e2e/packaged.test.mjs` 用正式构建（`dist/`），什么都不加。它用浏览器的调试协议真的「点」一下工具栏按钮（`Extensions.triggerAction`），`activeTab` 照常授予；让浏览器以为 `keepessence.app` 在本机，由假的核心用测试证书应答，没有任何请求离开本机。

对着真的核心跑（核心在本机起来之后）：

```
KE_CORE_URL=http://127.0.0.1:8791 KE_MANAGE_CREDENTIAL=<一台管理档设备的凭据> npm run test:e2e
```

凭据从环境变量给，不要写进文件。`KE_LANG=zh npm run test:e2e` 用中文跑；`HEADED=1` 可以看着浏览器跑。

## 参与

见 [贡献指南](https://github.com/KeepEssenceApp/.github/blob/main/CONTRIBUTING.md)。许可证：[AGPL-3.0](LICENSE)。
