# 构件筛选汇总 · Trimble Connect 扩展

把 IFC 里每根构件的**长度、类型、材质、楼层、自定义属性**读出来，像表格一样筛选，
按类型 / 楼层 / 施工区域分组汇总长度与重量，最后导出成一张能直接交差的 Excel。
也可以直接在 Trimble Connect 的 3D 视口里选中几根杆件，只汇总导出这几根。

纯前端、零依赖：不上传模型，不需要后端，双击 `index.html` 就能用。

![界面预览](docs/preview.png)

## 一分钟上手

1. 双击 **`index.html`**（本地演示模式，自带一个 99 根钢构件的样例模型）
2. 把左下角「拖入 IFC 文件」的区域换成你自己的 `.ifc`（IFC2x3 / IFC4 均可）
3. 左侧点选分面筛选 → 中间核对明细 → 右侧看汇总 → 右上角「导出 Excel」

> 首次打开会自动载入演示模型，方便先看效果；拖入自己的文件即会替换。

## 它具体能做什么

**筛选**
- 分面筛选：类别、类型、楼层、材质，以及自动识别出的低基数字段（如施工区域、表面处理）
- 长度区间：直接填最小/最大，或点「≤3 m」「3–6 m」「≥6 m」预设
- 任意属性条件：`属性 = / 包含 / 大于 …` 组合，包括自定义 Pset 里的中文属性
- 关键词搜索：构件编号、名称、类型

![筛选后的界面](docs/filtered.png)

**汇总**
- 分组字段最多 3 个（类型 + 施工区域 + 楼层…）
- 度量：数量、总长度(m)、总重量(t)、总体积(m³)，自动算占比
- 点击汇总行可直接下钻到对应构件

**选择与导出**
- 勾选构件（行、复选框、全选本页），即可「只导已选」
- **从 Connect 3D 视口直接取选择**：点几根杆件，列表与汇总立刻只算这几根
- **按清单定向选取**：从 Excel 复制一列编号粘贴进来，批量勾选
- Excel 三个工作表：`汇总`、`构件明细`、`筛选说明`（筛选条件、长度字段、单位、导出时间都写进去）
- CSV 导出汇总表（带 BOM，Excel 直接打开不乱码）

## 定向导出：只汇总你选中的那几根

杆件一多，全模型汇总往往不是你要的。有三种方式把范围缩到你关心的构件：

### 1. 在 Connect 视口里选中，直接读进来

在 Trimble Connect 的 3D 视图里框选或点选构件 → 点右上角 **Connect 选择** →
表格和汇总立刻换成这些构件，导出就只含它们。

![从 Connect 视口读取选择](docs/connect.png)

- 顶栏的 **Connect 选择** 按钮带实时计数，视口选几个这里就显示几
- 横幅上的 **跟随视口** 打开后，你在 3D 里改选择，列表自动刷新（关掉则只在点按钮时读取）
- 点 **返回文件** 回到之前载入的 IFC 模型，两边数据互不覆盖

构件属性来自 Connect 的 `viewer.getObjectProperties()`：类别、类型、长度、重量、以及模型里的
Pset（施工区域、表面处理等）。**楼层**取决于模型是否把它导出成属性，没有就是空。

### 2. 按清单选取（不依赖 Connect）

点工具栏 **按清单选取**，把 Excel 里「构件编号」那一列直接粘进去（每行一个，也支持逗号/制表符），
选匹配字段后点「选取」：匹配到的构件被勾选，并自动切到「只看已选」。

### 3. 勾选 + 只看已选

在表格里点行或勾选框，点 **只看已选** 把列表收窄到这批构件，再导出「已选构件」。

三种方式可以叠加：Connect 选一批 → 按清单再补几根 → 只看已选 → 导出。

![属性列与字段映射](docs/properties.png)

## 长度、重量从哪里来

| 数据 | 取法 |
| --- | --- |
| 长度 | 优先 `Qto_*BaseQuantities.Length`，其次 `Pset` 里同名的 `Length` / `长度` / `L` |
| 重量 | 优先 `NetWeight`（其次 `GrossWeight` / `Weight`），按 kg 读取、按 t 汇总 |
| 体积 | `GrossVolume` / `NetVolume` / `Volume` |
| 类型 | `IfcRelDefinesByType` 指向的类型名（例如 `H400×200×8×13`），没有类型时退回 `ObjectType` |
| 楼层 | `IfcRelContainedInSpatialStructure` 指向的楼层（`LongName` 优先） |
| 材质 | `IfcRelAssociatesMaterial`，会穿透 `IfcMaterialLayerSet` 等间接引用 |

长度原始单位会自动判断（mm / m），也可以在「属性列」弹窗里手动指定。
缺失长度或重量的构件不计入对应合计（数量仍然计入），界面上每项合计旁边的「有长度 N 根」就是覆盖情况。

## 作为 Trimble Connect 扩展部署

> 第一次部署、不熟悉托管和 Connect 设置？看 **[部署说明.md](部署说明.md)**，
> 里面有给 IT 的现成话术和 GitHub Pages 的逐步点击流程。

原理：Connect 用 iframe 加载扩展页面，通过 Workspace API 与父窗口通信。
本项目已经内置 `js/tc-bridge.js`：在 Connect 里会自动连接、注册左侧菜单，
并把菜单命令转成页面动作（`summary_selection` → 读取视口选择、`summary_export` → 导出、`summary_columns` → 属性列）。
同时监听 `viewer.onSelectionChanged`，顶栏按钮上的数字会跟着视口选择实时变化。
独立打开时则保持「本地演示模式」，不受影响。

### 1. 打包

```powershell
.\tools\package.ps1 -BaseUrl https://your-host.example.com/trimble-ifc-summary
```

会生成 `dist/`，其中 `manifest.json` 已把 `{{BASE_URL}}` 替换成你的地址，并附带一个
允许跨域的 `web.config`（IIS 用；Nginx / 对象存储请自行加 `Access-Control-Allow-Origin`）。

### 2. 上传

把 `dist/` 整个目录传到任意 **HTTPS** 静态托管。要求：

- `manifest.json` 可被 Connect 跨域读取（CORS）
- 同源加载 `index.html`、`css/`、`js/`、`samples/`、`icon.svg`

### 3. 在 Connect 里安装

项目 → **设置 → 应用与功能（Apps & Capabilities） → 添加自定义** →
填入 `https://your-host.example.com/trimble-ifc-summary/manifest.json`。
项目管理员才能安装。

### 4. 挂载位置

`manifest.template.json` 默认 `"extensionType": ["3dviewer"]`，扩展会出现在 **3D 视图的扩展菜单**里，
这样才拿得到 `viewer.getSelection()` —— 也就是「在视图中选杆件，列表就出现」。

如果改成 `"extensionType": ["project"]`，扩展会挂到项目页（文件列表那一页）左侧导航，
适合大屏上做整表汇总，但项目页没有 3D 视图上下文，读不到视口选择。
两种都想要就写成 `["project", "3dviewer"]`，页面无需改动。

### 5. 在 3D 视图里使用（选中就出现）

1. 打开一个模型进入 **3D 视图**
2. 点视图工具栏的**扩展/拼图图标**，选择「构件筛选汇总」，右侧出现面板
3. 面板顶部横幅的 **跟随视口** 默认开启
4. 在模型里框选或点选杆件 —— 面板里的列表、构件数、总长度/总重量会**自动变化**
5. 点 **导出 Excel**，导出的就只有这些构件；也可以先点 **只看已选** 核对

想一次选一批：在视口里多选（Ctrl/Shift），面板会跟着更新；关掉「跟随视口」则只在点
**Connect 选择** 按钮时读取，适合选好后慢慢调列、筛选、导出，不被误触打断。

> 打开面板时如果视口里已经有选择，面板会自动读一次，不用再点按钮。

### 6. 两种数据来源

- **视口选择**：`viewer.getSelection()` + `viewer.getObjectProperties()`，点按钮或跟随模式实时读取，
  不需要 accessToken，也不需要额外申请权限。
- **本地 IFC**：直接拖入文件，行为与独立打开时完全一致。没部署扩展时，用「按清单选取」代替视口选择。

如果希望「打开扩展就看到整个项目模型」，做法是用 Connect Core API 列出并下载项目里的 `.ifc`，
把文本交给同一个 `IfcLite.parse()`。接入点在 `js/tc-bridge.js`：拿到 accessToken 后调用
`API.extension.requestPermission('accesstoken')`，下载逻辑放这里，解析与界面完全复用。

## 目录结构

```
index.html              界面骨架
css/app.css             样式（含窄面板响应式，适配 Connect 内嵌宽度）
js/ifc.js               IFC/STEP 解析器（实体、属性集、关系、数量、材质）
js/xlsx.js              零依赖 .xlsx 写出（ZIP + OOXML）与 CSV
js/app.js               筛选、汇总、选择、导出、属性映射
js/tc-bridge.js         Trimble Connect Workspace API 桥接
samples/演示项目-钢结构框架.ifc   演示模型（99 个构件、3 层、4 种截面）
samples/demo-model.js   同一模型的 JS 内嵌版本，保证 file:// 直接打开也能演示
manifest.template.json  Connect 扩展清单模板
tools/make_sample.py    重新生成演示模型
tools/package.ps1       打包 + 生成 manifest
tools/test_parse.mjs    解析器回归测试
tools/ui_test.mjs       端到端界面测试（CDP 驱动真实 Chrome）
tools/connect_test.mjs  Connect 集成测试（用假 Workspace API 跑通选择→导出）
docs/                   说明截图
```

## 自测

```powershell
# 解析器：对演示模型做数值断言（99 件 / 498 m / 31762.2 kg / 4.0464 m³）
node tools\test_parse.mjs

# 界面：真实 Chrome 里点筛选、加条件、按清单选取、导出并校验 xlsx
node tools\ui_test.mjs

# Connect：假 Workspace API 模拟视口选择，验证跟随、导出、返回文件
node tools\connect_test.mjs
```

`ui_test.mjs` 会启动无头 Chrome，通过 DevTools 协议驱动页面，断言 30 项：
筛选计数、长度合计、条件筛选、下钻、属性列变更、清单选取、只看已选、导出字节头等。

`connect_test.mjs` 用同一套 CDP 手段注入假的 `TrimbleConnectWorkspace`，
覆盖 20 项：徽标计数、读取选择、跟随视口刷新、关闭跟随、导出已选、返回文件。
这样即使没有 Connect 租户，选择链路也有回归保护。

## 已知边界

- **只读属性，不读几何**：解析的是 IFC 的 SPF 文本与关系，不做三角化；因此很快，也不依赖 WASM。
- **Connect 楼层**：视口选择模式下，楼层来自模型属性；模型没导出该属性时显示为空，
  按类型 / 区域汇总不受影响。
- **超大模型**：`>100 MB` 的 IFC 解析会占用较多内存（实体表 + 文本），建议先按楼层/区域拆分导出；
  在 Connect 里则建议用视口选择，只取当前范围。
- **单位**：长度支持 mm/m 换算；重量默认按 kg，其它质量单位不做换算。
- **不写回**：扩展不会修改 Connect 里的模型、属性或组织关系，只读视口数据。
- **同名属性**：不同 Pset 下同名的属性（如 `Reference`）在表格里靠列提示区分，
  在「属性列」弹窗里会带 Pset 前缀。

## 隐私

所有解析、筛选、导出都在浏览器本地完成。页面不发送任何网络请求
（唯一的例外是：在 Connect 里运行时加载官方 Workspace API 脚本）。
