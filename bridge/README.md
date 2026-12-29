# bridge · 桥接服务与 MCP 工具

把「小智」（或任何上游大脑）和「全息舱渲染端」（`prototype/index.html`）连起来的薄薄一层。

## 启动

```bash
pip install -r requirements.txt             # websockets>=12, edge-tts>=7.0（语音包实时合成，免密钥）
python bridge/server.py                    # 默认：WS :8765，HTTP :8766，自带演示大脑 + 语音包引擎
python bridge/server.py --no-demo         # 纯转发：只接受 /tool、/event 推送
python bridge/server.py --ws-port 8765 --http-port 8766 --host 0.0.0.0
python bridge/gen_voices.py               # 重新生成全部 15 个 prototype/voices/*.mp3 试听样音 + manifest.json
python bridge/gen_voices.py xiaobei yue   # 只重生成指定 id
```

### 双击启动 / 停止 / 开机自启（Windows）

不想每次开终端：

| 脚本 | 作用 |
|---|---|
| `bridge/start_engine.vbs` | 双击：**后台启动** `server.py`（隐藏窗口，无黑窗口），等 `127.0.0.1:8766/health` 就绪后弹中文提示；自动挑一个装着 `websockets` + `edge-tts` 的 Python（先扫 WorkBuddy 自带 Python 的 `versions\*`，再试 PATH 里的 `python`）；**已在运行则不会重复启动** |
| `bridge/stop_engine.vbs` | 双击：停掉本项目的 `server.py` 后台进程（只匹配本项目的 `bridge\server.py`，不影响其他 Python 进程）；页面几秒内自动变回「引擎未启动」 |

- **开机自启**：入口是启动文件夹里的 `HoloCabin-Engine-Autostart.vbs`（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\`），登录 Windows 后静默调用 `start_engine.vbs quiet`（不弹窗）。取消自启：删掉启动文件夹里这个文件即可（任务管理器 → 启动应用里也能看到/禁用）；项目目录搬家后，把该文件里指向 `bridge\start_engine.vbs` 的路径改成新位置，或重新放一份。
- **日志 / 本机配置**（均在 `.gitignore` 内，不入库）：`bridge/bridge.log`（引擎输出，追加）、`bridge/launcher.log`（启动器记录：每次检查的 `engineUp`、启动成功/失败）、`bridge/local_music.json`（v2.1 本机曲库自定义扫描目录）。
- **改动注意**：两个 `.vbs` 含中文提示，文件编码是 **UTF-16 LE 带 BOM**（wscript 直接识别）；另存成 UTF-8 无 BOM 会导致中文乱码 / 换行被吞、脚本不执行。

- 渲染端：打开 `prototype/index.html` → 右上「接入」选「桥接服务（WebSocket）」→ 默认地址 `ws://localhost:8765/ws` → 点「连接」。
- HTTP 接口：`GET /health`（含 `tts` / `voices` / `emotions` / `local`）、`POST /tool`、`POST /event`、`POST /tts`、`GET /tts`，以及 **v2.1 本机曲库** `GET /local/library`、`GET /local/file`、`POST /local/roots`（详见 `docs/03-协议与代码.md` 第 4 节）。
- 语音语气（v1.6）：`POST /tts {"voice":"nuan","text":"…","emotion":"happy"}` —— `emotion` 取 `neutral / happy / sad / surprised / thinking / sleepy / angry`（缺省 `neutral`），`voicepacks.prosody()` 在语音包基础 rate/pitch 上叠加情绪增量 × 每包表现力系数 `PACK_DYN` 并调 `volume`；neutral 时按文本里的 `！？……～` 自动补一点起伏。缓存键为 `(voice, text, emotion)`。Edge 免费通道不支持 `mstts:express-as` 风格标签，这是韵律级语气（`docs/04` §1.7）。v1.8 起情绪幅度收小（happy +3%/+3Hz/+5%、sleepy −12%/−4%/−14%），语速与样音同档，播报不再「念稿」；样音已按新表重生成（manifest v1.8）。
- 语音包：`voicepacks.py` 定义 **15 个** Edge 神经发音人——普通话 7 款（`xiaozhi / nuan / che / nuo / ye / ran / xiaoyi`）+ 方言 8 款（`xiaobei` 东北话、`xiaoni` 陕西话、`chuange / yaomei` 川渝话男/女、`xiaoman / wanlung` 粤语女/男、`xiaozhen / yunjhe` 台湾腔女/男）；`/health` 的 `tts` 字段表示 `edge-tts` 是否可用，`voices` 列出全部 15 个语音包；没装 `edge-tts` 时 `/tts` 返回 503 并在启动日志提示，原型会如实显示「缺 edge-tts（仅能听样音）」。每包另有表现力系数 `PACK_DYN`（小燃 1.3 … 小夜 0.5），决定同一情绪下的起伏幅度，随 `manifest.json` 的 `dyn` 字段写进样音清单。川渝两款在 `VOICE_PACKS` 里带 `note` 字段（Edge 暂无成都口音发音人，用川渝台词 + 椒盐川普韵律，走 `zh-CN-YunjianNeural -6%/-4Hz` 与 `zh-CN-XiaoyiNeural +2%/+2Hz`），`manifest.json` 会一并带出，前端在试听状态行提示。
- 代理环境变量干扰 Edge TTS 时，`voicepacks.synth()` 已用 `proxy=""` 绕过系统代理；若你的网络必须走代理才能访问微软语音服务，改成你的代理地址即可。

## 本机曲库接口（v2.1）

给原型页歌单里的「本机曲库」用：扫电脑上音乐软件的下载目录，让它们点开就能在舱里放。**只监听本机，`/local/*` 仅接受 loopback 请求**（其他来源一律 403）。

| 接口 | 说明 |
|---|---|
| `GET /local/library` | 扫描并返回曲库 `{ok, roots:[{path,label,count}], configRoots, tracks:[{id,path,rel,name,title,artist,ext,size,mtime,lib,root,url}], drm, truncated, scannedAt}`；扫描结果缓存 20 秒，`?refresh=1` 强制重扫。上限 600 首，按文件修改时间倒序 |
| `GET /local/file?path=<urlencoded 绝对路径>` | 流式返回音频文件（`Accept-Ranges`，支持 `Range` → 206，分块 256KB）；路径经 `realpath` 后必须在已扫描根目录内且扩展名在白名单，否则 404/400 |
| `POST /local/roots` | 请求体 `{"add":"D:\\Music"}` 或 `{"remove":"D:\\Music"}`：添加前校验目录存在（不存在 400 带中文原因）、与默认目录去重；修改落盘到 `bridge/local_music.json` 并返回最新曲库 |

- **默认扫描目录**（存在才扫，相对当前用户）：`~/Music`、`~/Music/CloudMusic`（网易云）、`~/Music/VipSongsDownload`（QQ 音乐）、`~/Downloads/Music`、`~/Documents/Music`。路径里含 `cloudmusic` / `netease` →「网易云音乐」，`vipsongsdownload` / `qqmusic` →「QQ音乐」，`kugou` →「酷狗音乐」，`kuwo` →「酷我音乐」，`migu` →「咪咕音乐」，其余 →「音乐文件夹」。扫描深度 ≤ 5，跳过隐藏目录、`$RECYCLE.BIN`、`System Volume Information`、`node_modules`，跳过 < 30KB 的碎文件。
- **文件名解析**：去 `01.` / `1_` 之类序号前缀；`歌手 - 歌名` 拆成 `artist` / `title`（支持 `-` `–` `—` 分隔），否则歌名取文件名、歌手留空（前端显示「本机文件」）。
- **可播扩展名**：`.mp3 .m4a .aac .wav .ogg .oga .opus .flac .weba`；**加密格式只计数不解析**：`.ncm .qmc0/2/3/4/6/8 .qmcflac .qmcogg .mgg .mgg1 .mflac .kgm .kgma .kgc .kwm .xm .tm0/2/3/6 .aufm`，返回里 `drm` 是数量。
- **配置**：`bridge/local_music.json`（`{"roots":[…]}`，已在 `.gitignore` 内，不随仓库走；删掉即恢复默认目录）。`/health` 增 `"local": true` 表示进程带本机曲库能力，原型据此判断是否去扫描。
- **自测**：`curl http://127.0.0.1:8766/local/library`；`curl -H "Range: bytes=0-99" -D - -o /dev/null "http://127.0.0.1:8766/local/file?path=<urlencoded>"` 应返回 `206` 与 `Content-Range`。

## MCP stdio 服务

`mcp_stdio.py` 是零第三方依赖的 MCP 工具服务：宿主通过 stdio 拉起它，`tools/list` 返回 `mcp_tools.json` 里的 17 个 `cabin.*` 工具，`tools/call` 转成 `POST /tool`。

> v1.9 起工具清单新增 `cabin.music.prev`、`cabin.set_volume`（`voice` / `music` 各 0–100）、`cabin.save_fav`、`cabin.memo.add`、`cabin.memo.clear`；渲染端 `TOOL_IMPL` 已实现，`/tool` 直接转发即可。注意：**v1.9 的新语音指令（大声点 / 上一首 / 再来一遍 / 我喜欢… / 老样子 / 提醒我到点播报）目前只写在原型页面的本地演示大脑 `mockThink` 里**；桥接模式下的自然语言由 `server.py` 的 `DemoBrain` 或你接的 LLM 决定，LLM 路径可用上述新工具，`DemoBrain` 规则本身未同步这些口语说法（要体验请用「本地演示」模式，或让 LLM 调工具）。

```json
{
  "mcpServers": {
    "holocabin": {
      "command": "python",
      "args": ["C:/Users/Mr.Tao/WorkBuddy/2026-12-28-23-34-31/holocabin-xiaozhi/bridge/mcp_stdio.py"]
    }
  }
}
```

## 小智协议适配

```bash
python bridge/xiaozhi_adapter.py --selftest      # 看示例转换
python bridge/xiaozhi_adapter.py --stdin         # 从 stdin 读小智协议 JSON 行 → POST /event
```

## 命令速查

```bash
curl http://127.0.0.1:8766/health
curl -X POST http://127.0.0.1:8766/tool  -H "Content-Type: application/json" -d '{"name":"cabin.set_scene","args":{"scene":"sakura"}}'
curl -X POST http://127.0.0.1:8766/event -H "Content-Type: application/json" -d '{"type":"emotion","value":"happy"}'
curl -X POST http://127.0.0.1:8766/tts   -H "Content-Type: application/json" -d '{"voice":"nuan","text":"你好呀，我是小暖","emotion":"happy"}' -o test.mp3
curl "http://127.0.0.1:8766/tts?voice=ran&text=%E5%A5%BD%EF%BC%8C%E5%85%88%E6%9A%82%E5%81%9C%E3%80%82&emotion=sleepy" -o sleepy.mp3
python bridge/gen_voices.py
python bridge/mcp_stdio.py --selftest
```

> 完整协议（事件表、工具表、小智字段映射、扩展指南）见 `docs/03-协议与代码.md`。
