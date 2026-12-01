# 保留版式翻译

英文 PDF 可以用 BabelDOC 生成简体中文原版式译文。「对照」和「译文」共用同一份译文 PDF。「对照」单独打开原文，支持同步滚动、独立调宽和切换左右位置。

## Windows 安装版

Windows x64 安装包内置翻译引擎、字体和版面检测模型。打开纸间的 AI 设置，保存一个 **OpenAI 兼容**连接并为「翻译」选择具体模型，即可生成译文。首次使用时，纸间会从安装包准备本地资源。

如果 Windows 缺少兼容的 Microsoft Visual C++ 运行库，阅读器会显示「安装运行库」。点击后，纸间会从微软下载并校验安装程序，再打开微软的安装界面。安装完成后会自动重试翻译。如果微软安装程序要求重启，请在重启后重新打开论文。 [微软官方运行库下载](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist)

## 开发环境与其他平台

本地开发或在其他平台运行时，可在运行纸间后端的同一操作系统创建独立的 Python 环境。以下 Windows PowerShell 命令使用 `uv` 安装配套版本。

```powershell
$engine = Join-Path $env:LOCALAPPDATA 'Interleaf-BabelDOC'
uv venv --python 3.12 $engine
uv pip install --python (Join-Path $engine 'Scripts\python.exe') pdf2zh-next==2.10.2 babeldoc==0.7.1
$env:INTERLEAF_BABELDOC_EXECUTABLE = Join-Path $engine 'Scripts\pdf2zh_next.exe'
& $env:INTERLEAF_BABELDOC_EXECUTABLE --version
```

从同一个 PowerShell 启动纸间，后端会获取该环境变量。引擎查找顺序为显式配置的绝对路径、`PATH` 中的 `pdf2zh_next`、Windows 安装包内置引擎。WSL 后端可指定 WSL 虚拟环境里 `bin/pdf2zh_next` 的绝对路径。

Windows x64 构建机使用 `uv` 和 `pnpm package` 生成安装包。构建会校验固定版本的 Python、引擎依赖和资源，再从重新定位的安装目录检查运行环境。构建复用资源时可将 `INTERLEAF_BABELDOC_BUILD_CACHE` 指向独立的构建缓存目录。 [依赖与许可](../scripts/babeldoc/THIRD-PARTY.md) · [资源与许可](../scripts/babeldoc/ASSETS-NOTICES.md)

## 手动验证

1. 导入英文论文，打开「对照」或「译文」。首次可选择「保留版式翻译」。已有流式译文时，也可从排版菜单选择「保留版式翻译」。确认后才启动生成。
2. 阅读区和「翻译任务」可查看进度。开始生成后可以继续阅读流式译文或返回书库，重新打开论文可查看同一任务。停留在译文页时，生成完成后会直接显示译文。在其他页面会收到一次就绪提示，也可以随时从「翻译任务」打开译文。
3. 生成后滚动原文和译文，检查对应页码，再试调宽和左右换边。
4. 切到「译文」检查同一页，然后切回「对照」。原文、翻译设置和引擎未变化时会复用本地译文。
5. 若要停止生成，使用「取消生成」。离开阅读视图后，可回到同一份 PDF 继续查看进度。

保留版式的译文可按页查看和选中文字。需要联动原文段落的译文批注、引用跳转和原译文对应定位时，可使用「流式翻译排版」。页数或尺寸无法匹配的产物会提示生成失败。
