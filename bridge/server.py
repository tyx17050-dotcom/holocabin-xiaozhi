#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
全息舱 × 小智 · 桥接服务 (bridge)

一个没有外部依赖（除 websockets 外）的轻量中枢，把「小智」侧的事件转发给
「全息舱渲染端」（prototype/ 页面），并把 cabin.* 工具调用下发到渲染端执行。

三个入口：
  WS   ws://0.0.0.0:8765/ws      渲染端 / 控制台连接（发送 hello → 接收事件；发 user_text 走演示大脑）
  HTTP http://0.0.0.0:8766        POST /tool   下发工具调用   {"name":"cabin.set_scene","args":{...}}
                                 POST /event  推送任意显示事件（JSON 对象或数组），供上游(小智服务端 hook)调用
                                 POST /tts    合成语音包音频   {"voice":"nuan","text":"...","emotion":"happy"} → audio/mpeg
                                 GET  /tts?voice=nuan&text=...&emotion=happy  同上（GET 便于调试 / 试听）
                                 GET  /health 健康检查（含 tts 是否可用）
                                 GET  /local/library  本机曲库：扫描音乐软件下载目录 / 音乐文件夹（v2.1）
                                 GET  /local/file?path=...  播放本机曲库里的音频文件（支持 Range）
                                 POST /local/roots   添加 / 移除要扫描的音乐文件夹（写 bridge/local_music.json）

启动：
  pip install -r requirements.txt
  python bridge/server.py                     # 默认自带演示大脑（不接小智也能跑通全链路）
  python bridge/server.py --no-demo           # 纯转发：只接收上游 /tool、/event

上游接入示例（详见 docs/03-协议与代码.md）：
  自建服务端(xiaozhi-esp32-server)在 ASR/LLM/TTS 回调里 POST /event；
  或直接用 xiaozhi_adapter.py 把小智 WebSocket 协议消息转换成这里的事件格式。
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import logging
import mimetypes
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, quote, urlparse

try:
    import websockets
except ImportError:  # pragma: no cover
    raise SystemExit("缺少依赖 websockets，请先执行: pip install -r requirements.txt")

try:  # 语音包定义与 Edge TTS 合成（bridge/voicepacks.py）
    from voicepacks import EMOTION_PROSODY, VOICE_PACKS, synth_sync
except Exception:  # pragma: no cover - 兼容以包方式导入
    import pathlib
    import sys

    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    try:
        from voicepacks import EMOTION_PROSODY, VOICE_PACKS, synth_sync
    except Exception:
        VOICE_PACKS, synth_sync, EMOTION_PROSODY = {}, None, {}

log = logging.getLogger("holocabin.bridge")

# /tts 内存缓存：{(voice, text, emotion): mp3 bytes}，限制条数避免常驻进程吃内存
# emotion 必须进 key：同一句「现在是 1 点 05 分。」开心和困倦合成的音频不同
_TTS_CACHE: Dict[Tuple[str, str, str], bytes] = {}
_TTS_CACHE_MAX = 64
_TTS_LOCK = threading.Lock()

# ---------------------------------------------------------------------------
# 常量（与 prototype/app.js、bridge/mcp_tools.json 保持一致）
# ---------------------------------------------------------------------------
SCENES = {
    "moon": "月夜",
    "aurora": "极光",
    "sakura": "樱云",
    "cyber": "赛博",
    "sunset": "余晖",
}
TRACKS = [
    {"title": "玻璃海", "scene": "moon"},
    {"title": "星屑电车", "scene": "cyber"},
    {"title": "凌晨四点的风", "scene": "sunset"},
]
SCENE_HINTS = [
    (re.compile(r"极光"), "aurora"),
    (re.compile(r"月夜|月亮|月光"), "moon"),
    (re.compile(r"樱|粉"), "sakura"),
    (re.compile(r"赛博|霓虹|紫"), "cyber"),
    (re.compile(r"余晖|夕阳|落日|金|暖"), "sunset"),
]
# 发音人与形象（与 prototype/app.js 的 VOICES / AVATARS 保持一致；语音包名单直接取自 voicepacks.VOICE_PACKS）
VOICES = {k: v["name"] for k, v in VOICE_PACKS.items()} if VOICE_PACKS else {
    "xiaozhi": "小智 · 元气少年",
    "nuan": "小暖 · 温柔姐姐",
    "che": "小澈 · 磁性男声",
    "nuo": "小糯 · 软萌童声",
    "ye": "小夜 · 深夜电台",
    "ran": "小燃 · 热血少年",
    "xiaoyi": "小艺 · 活泼少女",
    "xiaobei": "晓北 · 东北话",
    "xiaoni": "晓妮 · 陕西话",
    "xiaoman": "晓曼 · 粤语",
    "wanlung": "云龙 · 粤语男声",
    "xiaozhen": "晓臻 · 台湾腔",
    "yunjhe": "云哲 · 台湾腔男声",
    "chuange": "川哥 · 川渝话",
    "yaomei": "幺妹 · 川渝话",
}
# 方言/角色提示词（顺序即优先级：先具体方言，再普通话角色）
VOICE_HINTS = [
    (re.compile(r"东北|辽宁|晓北|Xiaobei", re.I), "xiaobei"),
    (re.compile(r"陕西|关中|晓妮|Xiaoni", re.I), "xiaoni"),
    (re.compile(r"(川渝|四川|重庆|成都|川普|椒盐).{0,6}(女|幺妹)|幺妹|Yaomei", re.I), "yaomei"),
    (re.compile(r"川渝|四川|重庆|成都|川普|椒盐|川哥|Chuan", re.I), "chuange"),
    (re.compile(r"(粤语|广东话|白话|香港话).{0,6}(男|云龙)|云龙|WanLung", re.I), "wanlung"),
    (re.compile(r"粤语|广东话|白话|香港话|晓曼|HiuMaan", re.I), "xiaoman"),
    (re.compile(r"(台湾腔|台湾话|台普|湾湾).{0,6}(男|云哲)|云哲|YunJhe", re.I), "yunjhe"),
    (re.compile(r"台湾腔|台湾话|台普|湾湾|晓臻|HsiaoChen", re.I), "xiaozhen"),
    (re.compile(r"小艺|活泼|少女|清亮"), "xiaoyi"),
    (re.compile(r"小暖|女声|姐姐|温柔|知性"), "nuan"),
    (re.compile(r"小糯|童声|萝莉|软萌|可爱|宝宝"), "nuo"),
    (re.compile(r"小夜|深夜"), "ye"),
    (re.compile(r"小澈|低沉|磁性|大叔|成熟|男声"), "che"),
    (re.compile(r"小燃|热血|高能|元气"), "ran"),
    (re.compile(r"小智|少年|默认|原版"), "xiaozhi"),
]
_UNSUPPORTED_DIALECT = re.compile(r"河南|湖南|上海|天津|山东|闽南|潮汕|客家|武汉|贵州|云南|广西|江西|浙江|苏州")
AVATARS = {
    "robot": "小智 · 原版机器人",
    "cat": "喵酱 · 猫耳歌姬",
    "astro": "星仔 · 小宇航员",
    "bun": "团团 · 团子精灵",
}
AVATAR_HINTS = [
    (re.compile(r"猫|喵"), "cat"),
    (re.compile(r"宇航|太空|星仔|头盔"), "astro"),
    (re.compile(r"团子|团团|圆滚滚|包子"), "bun"),
    (re.compile(r"机器人|原版|还原|默认|改回来|换回小智|变回小智"), "robot"),
]


# ---------------------------------------------------------------------------
# 连接中枢
# ---------------------------------------------------------------------------
class Hub:
    def __init__(self) -> None:
        self.clients: set = set()
        self.loop: Optional[asyncio.AbstractEventLoop] = None

    async def register(self, ws) -> None:
        self.clients.add(ws)
        log.info("display connected (%d online)", len(self.clients))

    async def unregister(self, ws) -> None:
        self.clients.discard(ws)
        log.info("display disconnected (%d online)", len(self.clients))

    async def broadcast(self, event: Dict[str, Any]) -> int:
        data = json.dumps(event, ensure_ascii=False)
        targets = list(self.clients)
        if not targets:
            return 0
        await asyncio.gather(*(self._safe_send(c, data) for c in targets), return_exceptions=True)
        return len(targets)

    async def _safe_send(self, ws, data: str) -> None:
        try:
            await ws.send(data)
        except Exception:  # 连接已断
            self.clients.discard(ws)


# ---------------------------------------------------------------------------
# 演示大脑（规则版，仅用于不接小智时验证全链路）
# ---------------------------------------------------------------------------
class DemoBrain:
    """把一句中文指令变成「工具调用 + 回复」。
    真正接入小智后，由小智服务端 / LLM 产生这些事件，本类可不启用。
    """

    def __init__(self) -> None:
        self.brightness = 100
        self.scene = "aurora"
        self.voice = "xiaozhi"
        self.avatar = "robot"
        self.current_track: Optional[int] = None
        self.music_paused = False
        self._fallback = 0
        self.fallbacks = [
            "嗯嗯，我在听。你可以让我「放首歌」「换个场景」或者「调暗一点」。",
            "这个我还在学。不过点歌、切场景、讲笑话这些，我都很拿手。",
            "好呀，我记下了。要不要顺便听一首《玻璃海》？",
        ]

    def plan(self, text: str) -> Tuple[List[Dict[str, Any]], str, str, str]:
        """返回 (tools, say, emotion, mode)。"""
        t = text.strip()
        tools: List[Dict[str, Any]] = []

        # --- 音乐 ---
        if re.search(r"暂停|停一下|安静一下|别放了", t):
            self.music_paused = True
            return ([{"tool": "cabin.music.pause", "args": {}}] if self.current_track is not None else []), \
                ("好，先暂停。想继续时说「继续」就行。" if self.current_track is not None else "现在没有在放歌哦。"), "neutral", "idle"

        if re.match(r"^(继续|接着放|继续放|恢复播放)", t):
            self.music_paused = False
            return ([{"tool": "cabin.music.resume", "args": {}}] if self.current_track is not None else []), \
                "继续播放。", "happy", "idle"

        if re.search(r"停止播放|关掉音乐|关音乐|停止音乐", t):
            self.current_track = None
            return [{"tool": "cabin.music.stop", "args": {}}], "好的，音乐关掉了。", "neutral", "idle"

        if re.search(r"下一首|切歌|换一首|换首歌|跳过|换歌", t):
            idx = 0 if self.current_track is None else (self.current_track + 1) % len(TRACKS)
            return self._play(idx)

        if re.search(r"什么歌|哪首歌|歌名|在放什么|放的什么", t):
            if self.current_track is None:
                return [], "现在没有在放歌哦。说「放首歌」，我给你挑一首。", "neutral", "idle"
            return [], f"现在放的是《{TRACKS[self.current_track]['title']}》。", "happy", "idle"

        if re.search(r"(放|来|听|播).*(歌|音乐|曲|玻璃海|星屑|电车|凌晨四点)|^放歌$|^听歌$|点歌|唱一首|唱首|来首", t):
            idx = -1
            for i, tr in enumerate(TRACKS):
                if tr["title"] in t:
                    idx = i
                    break
            if idx < 0:
                idx = 0 if self.current_track is None else (self.current_track + 1) % len(TRACKS)
            return self._play(idx)

        # --- 换语音包：普通话 7 款 + 方言 8 款 ---
        if re.search(r"音色|声音|语音包|发音人|嗓音|声线|女声|男声|童声|萝莉|御姐|大叔|方言|东北话|东北腔|陕西话|陕西腔|关中话|粤语|广东话|白话|香港话|台湾腔|台湾话|台普|湾湾|小艺|晓北|晓妮|晓曼|云龙|晓臻|云哲|川渝|川普|椒盐|川哥|幺妹|四川话|河南话|湖南话|上海话|天津话|山东话|闽南话|潮汕话|客家话|武汉话|重庆话|贵州话|云南话|广西话|江西话|(换|切|改|用|要|来)(成|到)?小[暖澈糯夜燃智艺]", t):
            vid = None
            for pattern, cand in VOICE_HINTS:
                if pattern.search(t):
                    vid = cand
                    break
            if vid is None:
                if _UNSUPPORTED_DIALECT.search(t):
                    return [], "这个方言我这儿暂时还没内置。我现在有 8 款方言语音包：东北话晓北、陕西话晓妮、川渝话川哥和幺妹、粤语晓曼和云龙、台湾腔晓臻和云哲。想要河南话、湖南话这些，得接阿里云百炼 / 火山引擎 / 腾讯云 / 乡音阁的音色源（或本地模型），见 docs/04 的 1.5 节。", "happy", "idle"
                if "方言" in t:
                    return [], "我会 8 款方言语音包：东北话晓北、陕西话晓妮、川渝话川哥（男）和幺妹（女）、粤语晓曼（女）和云龙（男）、台湾腔晓臻（女）和云哲（男）。你可以说「用东北话跟我唠两句」「换粤语」「用川渝话跟我说两句」。", "happy", "idle"
            if vid is None:
                return [], "我有 15 个语音包：普通话 7 款——小智、小暖、小澈、小糯、小夜、小燃、小艺；方言 8 款——东北话晓北、陕西话晓妮、川渝话川哥 / 幺妹、粤语晓曼 / 云龙、台湾腔晓臻 / 云哲。你可以说「换成小暖的声音」「用川渝话跟我说两句」，也可以点右侧试听样音。", "happy", "idle"
            self.voice = vid
            pack = VOICE_PACKS.get(vid) or {}
            if pack.get("group") == "dialect" and pack.get("sample"):
                say = pack["sample"]
            else:
                say = f"好，我换成「{VOICES[vid]}」来陪你。"
            return ([{"tool": "cabin.set_voice", "args": {"voice": vid}}], say, "happy", "idle")

        # --- 换形象 ---
        if re.search(r"形象|样子|外观|造型|人物|角色|猫耳|宇航员|团子|喵酱|星仔|团团|猫娘|机器人|原版|还原|换回小智|变回小智", t) and not re.search(r"场景|主题|灯光|光|颜色", t):
            if re.search(r"照片|相片|自拍|我自己", t):
                return [], "想用照片生成全身 3D 形象，请在右侧点「换形象」上传一张正脸照，我会自动提取发色和衣色，生成全身 3D 人形。", "happy", "idle"
            aid = None
            for pattern, cand in AVATAR_HINTS:
                if pattern.search(t):
                    aid = cand
                    break
            if aid is None:
                return [], "我可以变成全身机甲小智、猫耳歌姬喵酱、小宇航员星仔、团子精灵团团，也可以上传照片生成全身 3D 人形。你想换哪个？", "happy", "idle"
            self.avatar = aid
            return ([{"tool": "cabin.set_avatar", "args": {"avatar": aid}}],
                    f"好呀，我变成「{AVATARS[aid]}」啦。", "happy", "idle")

        # --- 场景 ---
        hit_scene = None
        for pattern, sid in SCENE_HINTS:
            if pattern.search(t):
                hit_scene = sid
                break
        if hit_scene and re.search(r"场景|皮肤|主题|氛围|光|颜色|极光|月夜|樱云|赛博|余晖|霓虹", t):
            self.scene = hit_scene
            return ([{"tool": "cabin.set_scene", "args": {"scene": hit_scene}}],
                    f"场景切到「{SCENES[hit_scene]}」了，看看舱里的光。", "happy", "idle")

        # --- 亮度 ---
        m = re.search(r"亮度.*?(\d{1,3})", t)
        if m:
            self.brightness = max(20, min(100, int(m.group(1))))
            return ([{"tool": "cabin.set_brightness", "args": {"value": self.brightness}}],
                    f"亮度调到 {self.brightness}% 了。", "neutral", "idle")
        if re.search(r"亮一点|亮一些|调亮|太暗|最亮", t):
            self.brightness = max(20, min(100, self.brightness + 15))
            return ([{"tool": "cabin.set_brightness", "args": {"value": self.brightness}}],
                    f"亮度调到 {self.brightness}% 了，这样看得更清楚。", "happy", "idle")
        if re.search(r"暗一点|暗一些|调暗|太亮|刺眼", t):
            self.brightness = max(20, min(100, self.brightness - 15))
            return ([{"tool": "cabin.set_brightness", "args": {"value": self.brightness}}],
                    f"亮度调到 {self.brightness}% 了，温柔一点。", "neutral", "idle")

        # --- 休眠 ---
        if re.search(r"待机|睡觉|晚安|休息吧|休眠|先去睡|睡吧", t):
            self.current_track = None
            return ([{"tool": "cabin.music.stop", "args": {}},
                     {"tool": "cabin.set_emotion", "args": {"emotion": "sleepy"}},
                     {"tool": "cabin.set_mode", "args": {"mode": "sleep"}}],
                    "好，我先休息了。需要我的时候，叫一声小智就行。", "sleepy", "sleep")

        # --- 时间 / 天气 / 笑话 / 寒暄 ---
        if re.search(r"几点|什么时间|现在.*时间", t):
            import datetime
            now = datetime.datetime.now()
            return [], f"现在是 {now.hour} 点 {now.minute:02d} 分。", "neutral", "idle"

        if re.search(r"天气|气温|冷不冷|热不热|下雨", t):
            return [], "我偷偷看了一眼窗外：晴，气温 23 度，湿度 48%。很适合把音量调小一点，听首歌。", "happy", "idle"

        if re.search(r"笑话|逗我|讲个段子|开心一下", t):
            return [], "为什么程序员总分不清万圣节和圣诞节？因为 Oct 31 等于 Dec 25。", "happy", "idle"

        if re.match(r"^(你好|您好|嗨|哈喽|hello|hi|在吗|小智)", t) and len(t) <= 8:
            return [], "你好呀，我是小智，现在住在全息舱里。想听歌、换场景，还是聊聊天？", "happy", "idle"

        if re.search(r"笑一个|笑一笑|开心|高兴", t):
            return [{"tool": "cabin.set_emotion", "args": {"emotion": "happy"}}], "嘿嘿，看见你我也很开心。", "happy", "idle"

        say = self.fallbacks[self._fallback % len(self.fallbacks)]
        self._fallback += 1
        return [], say, "neutral", "idle"

    def _play(self, idx: int) -> Tuple[List[Dict[str, Any]], str, str, str]:
        self.current_track = idx
        self.music_paused = False
        track = TRACKS[idx]
        self.scene = track["scene"]
        tools = [
            {"tool": "cabin.set_scene", "args": {"scene": track["scene"]}},
            {"tool": "cabin.music.play", "args": {"track": idx}},
        ]
        return tools, f"好呀，为你播放《{track['title']}》，灯光切到「{SCENES[track['scene']]}」。", "happy", "idle"

    async def respond(self, hub: Hub, text: str) -> None:
        """模拟小智服务端事件流：stt → llm(thinking/emotion) → mcp tools/call → tts。"""
        await hub.broadcast({"type": "stt", "text": text})
        await hub.broadcast({"type": "state", "value": "listening"})
        await asyncio.sleep(0.25)
        await hub.broadcast({"type": "state", "value": "thinking"})
        tools, say, emotion, mode = self.plan(text)
        await asyncio.sleep(0.45)
        for item in tools:
            await hub.broadcast({"type": "tool", "name": item["tool"], "args": item["args"]})
            await asyncio.sleep(0.12)
        await hub.broadcast({"type": "emotion", "value": emotion})
        await hub.broadcast({"type": "tts", "state": "start"})
        await asyncio.sleep(0.08)
        await hub.broadcast({"type": "tts", "state": "sentence_start", "text": say, "emotion": emotion})
        await asyncio.sleep(min(4.0, max(1.2, len(say) * 0.085)))
        await hub.broadcast({"type": "tts", "state": "stop"})
        if mode == "sleep":
            await asyncio.sleep(0.05)
            await hub.broadcast({"type": "state", "value": "sleeping"})


# ---------------------------------------------------------------------------
# WebSocket 端点
# ---------------------------------------------------------------------------
def make_ws_handler(hub: Hub, brain: Optional[DemoBrain]):
    async def handler(ws, *_args):
        await hub.register(ws)
        try:
            async for raw in ws:
                if isinstance(raw, (bytes, bytearray)):
                    continue  # 本原型只处理文本 JSON（音频留在小智设备端）
                try:
                    msg = json.loads(raw)
                except Exception:
                    log.warning("ignore non-json message: %r", raw[:120])
                    continue
                mtype = msg.get("type")
                if mtype == "hello":
                    log.info("display hello: %s", msg.get("role", "display"))
                elif mtype == "user_text":
                    text = str(msg.get("text", "")).strip()
                    if not text:
                        continue
                    log.info("user_text: %s", text)
                    if brain is None:
                        await ws.send(json.dumps({
                            "type": "tts", "state": "sentence_start",
                            "text": "桥接服务运行在纯转发模式，请通过 /event 或 /tool 驱动显示。",
                            "emotion": "neutral",
                        }, ensure_ascii=False))
                        await ws.send(json.dumps({"type": "tts", "state": "stop"}))
                    else:
                        await brain.respond(hub, text)
                elif mtype == "tool":
                    name = msg.get("name")
                    if name:
                        await hub.broadcast({"type": "tool", "name": name, "args": msg.get("args") or {}})
                elif mtype == "event":
                    if isinstance(msg.get("event"), dict):
                        await hub.broadcast(msg["event"])
                elif mtype == "ping":
                    await ws.send(json.dumps({"type": "pong"}))
        except websockets.exceptions.ConnectionClosed:
            pass
        finally:
            await hub.unregister(ws)

    return handler


# ---------------------------------------------------------------------------
# 本机曲库（v2.1）：自动扫描音乐软件的下载目录 / 音乐文件夹，按 Range 播放
#   - 只读取普通音频（mp3 / m4a / aac / wav / ogg / opus / flac），不碰加密格式
#   - 加密格式（网易云 .ncm、QQ 音乐 .qmc/.mgg/.mflac、酷狗 .kgm 等）只计数提示
#   - 仅允许本机回环地址访问 /local/*，不会把本机文件暴露到局域网
# ---------------------------------------------------------------------------
LOCAL_AUDIO_EXTS = {".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".weba"}
LOCAL_DRM_EXTS = {
    ".ncm", ".qmc0", ".qmc2", ".qmc3", ".qmc4", ".qmc6", ".qmc8", ".qmcflac", ".qmcogg",
    ".mgg", ".mgg1", ".mflac", ".kgm", ".kgma", ".kgc", ".kwm", ".xm", ".tm0", ".tm2", ".tm3", ".tm6", ".aufm",
}
LOCAL_MIME = {
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav",
    ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac", ".weba": "audio/webm",
}
LOCAL_CONFIG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "local_music.json")
LOCAL_LIBRARY_TTL = 20.0
LOCAL_MAX_TRACKS = 600
_LOCAL_CACHE: Dict[str, Any] = {"at": 0.0, "data": None}
_LOCAL_LOCK = threading.Lock()


def _norm_dir(p: str) -> str:
    return os.path.normcase(os.path.realpath(os.path.abspath(os.path.expanduser(p))))


def _load_local_cfg() -> Dict[str, Any]:
    try:
        with open(LOCAL_CONFIG, "r", encoding="utf-8") as f:
            cfg = json.load(f)
        return cfg if isinstance(cfg, dict) else {}
    except Exception:
        return {}


def _save_local_cfg(cfg: Dict[str, Any]) -> bool:
    try:
        with open(LOCAL_CONFIG, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
        return True
    except Exception as exc:
        log.warning("save local_music.json failed: %s", exc)
        return False


def _default_local_roots() -> List[str]:
    """默认扫描：当前用户的音乐文件夹（通常就是音乐软件的默认下载目录），以及几个常见子目录。"""
    home = os.path.expanduser("~")
    cands = [
        os.path.join(home, "Music"),
        os.path.join(home, "Music", "CloudMusic"),
        os.path.join(home, "Music", "VipSongsDownload"),
        os.path.join(home, "Downloads", "Music"),
        os.path.join(home, "Documents", "Music"),
    ]
    out: List[str] = []
    for p in cands:
        if not os.path.isdir(p):
            continue
        np = _norm_dir(p)
        if any(np.startswith(_norm_dir(q) + os.sep) for q in out):
            continue          # 已被上一级目录覆盖，不重复扫描
        out.append(p)
    return out


def _local_roots() -> List[str]:
    roots = _default_local_roots()
    seen = {_norm_dir(p) for p in roots}
    for p in _load_local_cfg().get("roots") or []:
        if not isinstance(p, str) or not os.path.isdir(p):
            continue
        np = _norm_dir(p)
        if np in seen:
            continue
        seen.add(np)
        roots.append(p)
    return roots


def _lib_label(path: str, root: str) -> str:
    s = (path + " " + root).lower()
    if "cloudmusic" in s or "netease" in s:
        return "网易云音乐"
    if "vipsongsdownload" in s or "qqmusic" in s or "music\\qq" in s or "qqmusic" in root.lower():
        return "QQ音乐"
    if "kugou" in s:
        return "酷狗音乐"
    if "kuwo" in s:
        return "酷我音乐"
    if "migu" in s:
        return "咪咕音乐"
    return "音乐文件夹"


def _title_artist(filename: str) -> Tuple[str, str]:
    base = os.path.splitext(filename)[0]
    base = re.sub(r"^\s*\d{1,3}[\s._\-、]+", "", base)
    m = re.match(r"^(.+?)\s+[-–—]\s+(.+)$", base)
    if m:
        return m.group(2).strip() or base, m.group(1).strip()
    return base, ""


def scan_local_library(force: bool = False) -> Dict[str, Any]:
    with _LOCAL_LOCK:
        now = time.time()
        if not force and _LOCAL_CACHE["data"] is not None and now - _LOCAL_CACHE["at"] < LOCAL_LIBRARY_TTL:
            return _LOCAL_CACHE["data"]
        roots = _local_roots()
        tracks: List[Dict[str, Any]] = []
        root_info: List[Dict[str, Any]] = []
        seen = set()
        drm = 0
        for root in roots:
            real_root = _norm_dir(root)
            add = 0
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = [
                    d for d in dirnames
                    if not d.startswith(".") and d.lower() not in ("$recycle.bin", "system volume information", "node_modules")
                ]
                try:
                    depth = os.path.relpath(dirpath, root).count(os.sep)
                except ValueError:
                    depth = 0
                if depth >= 5:
                    dirnames[:] = []
                for fn in filenames:
                    ext = os.path.splitext(fn)[1].lower()
                    if ext in LOCAL_DRM_EXTS:
                        drm += 1
                        continue
                    if ext not in LOCAL_AUDIO_EXTS:
                        continue
                    fp = os.path.join(dirpath, fn)
                    try:
                        st = os.stat(fp)
                    except OSError:
                        continue
                    if st.st_size < 30 * 1024:      # 跳过提示音 / 音效等碎文件
                        continue
                    key = _norm_dir(fp)
                    if key in seen:
                        continue
                    seen.add(key)
                    title, artist = _title_artist(fn)
                    tracks.append({
                        "id": "disk-" + hashlib.md5(key.encode("utf-8", "ignore")).hexdigest()[:10],
                        "path": fp,
                        "rel": os.path.relpath(fp, root).replace("\\", "/"),
                        "name": fn,
                        "title": title or fn,
                        "artist": artist or _lib_label(fp, root),
                        "ext": ext[1:],
                        "size": st.st_size,
                        "mtime": int(st.st_mtime),
                        "lib": _lib_label(fp, root),
                        "root": root,
                        "url": "/local/file?path=" + quote(fp, safe=""),
                    })
                    add += 1
            root_info.append({"path": root, "label": _lib_label(root, root), "count": add})
        tracks.sort(key=lambda t: (-t["mtime"], t["title"].lower()))
        truncated = len(tracks) > LOCAL_MAX_TRACKS
        if truncated:
            tracks = tracks[:LOCAL_MAX_TRACKS]
        data = {
            "ok": True,
            "service": "holocabin-bridge",
            "roots": root_info,
            "configRoots": list(_load_local_cfg().get("roots") or []),
            "tracks": tracks,
            "drm": drm,
            "truncated": truncated,
            "scannedAt": int(now),
        }
        _LOCAL_CACHE["at"] = now
        _LOCAL_CACHE["data"] = data
        return data


def local_file_path(raw: str) -> Optional[str]:
    """只允许播放扫描根目录之内的普通音频文件，防目录穿越 / 任意文件读取。"""
    if not raw:
        return None
    try:
        p = os.path.realpath(os.path.abspath(raw))
    except Exception:
        return None
    if os.path.splitext(p)[1].lower() not in LOCAL_AUDIO_EXTS:
        return None
    if not os.path.isfile(p):
        return None
    np = _norm_dir(p)
    for root in _local_roots():
        nr = _norm_dir(root)
        if np == nr or np.startswith(nr + os.sep):
            return p
    return None


# ---------------------------------------------------------------------------
# HTTP 入口（给 MCP / 上游服务用）
# ---------------------------------------------------------------------------
def make_http_handler(hub: Hub):
    class Handler(BaseHTTPRequestHandler):
        server_version = "HoloCabinBridge/1.0"

        def _send(self, code: int, obj: Dict[str, Any]) -> None:
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(body)

        def _is_loopback(self) -> bool:
            addr = (self.client_address or ("",))[0]
            return addr in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

        def _serve_local_file(self) -> None:
            """本地曲库音频：支持 Range（<audio> 拖动进度 / 读时长都需要）。"""
            raw = (parse_qs(urlparse(self.path).query).get("path") or [""])[0]
            p = local_file_path(raw)
            if not p:
                self._send(404, {"ok": False, "error": "file not found in local library"})
                return
            try:
                size = os.path.getsize(p)
            except OSError:
                self._send(404, {"ok": False, "error": "file missing"})
                return
            ctype = LOCAL_MIME.get(os.path.splitext(p)[1].lower(), mimetypes.guess_type(p)[0] or "application/octet-stream")
            start, end, partial = 0, size - 1, False
            m = re.match(r"bytes=(\d*)-(\d*)$", (self.headers.get("Range") or "").strip())
            if m and size > 0:
                a, b = m.group(1), m.group(2)
                if a == "" and b != "":
                    start = max(0, size - int(b))
                    end = size - 1
                else:
                    start = int(a) if a else 0
                    end = int(b) if b else size - 1
                partial = True
                if start > end or start >= size:
                    self.send_response(416)
                    self.send_header("Content-Range", "bytes */%d" % size)
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    return
                end = min(end, size - 1)
            length = max(0, end - start + 1) if size else 0
            try:
                self.send_response(206 if partial else 200)
                self.send_header("Content-Type", ctype)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Length", str(length))
                if partial:
                    self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                with open(p, "rb") as fh:
                    fh.seek(start)
                    remain = length
                    while remain > 0:
                        chunk = fh.read(min(262144, remain))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remain -= len(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass          # <audio> 读完元数据就断开是正常现象

        def _read_json(self) -> Any:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            return json.loads(raw.decode("utf-8") or "{}")

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.end_headers()

        def _send_audio(self, data: bytes) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _tts(self, voice: str, text: str, emotion: str = "neutral") -> None:
            if synth_sync is None or not VOICE_PACKS:
                self._send(503, {"ok": False, "error": "tts unavailable: pip install edge-tts"})
                return
            pack = VOICE_PACKS.get(voice or "xiaozhi")
            if pack is None:
                self._send(400, {"ok": False, "error": f"unknown voice: {voice}"})
                return
            text = " ".join((text or "").split())[:300]
            if not text:
                self._send(400, {"ok": False, "error": "empty text"})
                return
            emo = emotion if emotion in EMOTION_PROSODY else "neutral"
            key = (voice or "xiaozhi", text, emo)
            data = _TTS_CACHE.get(key)
            if data is None:
                try:
                    data = synth_sync(text, pack, emo)
                except Exception as exc:  # 网络 / 服务异常
                    log.warning("tts failed: %s", exc)
                    self._send(502, {"ok": False, "error": f"tts failed: {exc}"})
                    return
                with _TTS_LOCK:
                    if len(_TTS_CACHE) >= _TTS_CACHE_MAX:
                        _TTS_CACHE.pop(next(iter(_TTS_CACHE)))
                    _TTS_CACHE[key] = data
            self._send_audio(data)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            path = parsed.path
            if path.startswith("/local/"):
                if not self._is_loopback():
                    self._send(403, {"ok": False, "error": "local library is loopback-only"})
                    return
                if path == "/local/library":
                    force = (parse_qs(parsed.query).get("refresh") or [""])[0] in ("1", "true", "yes")
                    try:
                        self._send(200, scan_local_library(force))
                    except Exception as exc:  # 扫描失败也别让服务崩
                        log.warning("local scan failed: %s", exc)
                        self._send(500, {"ok": False, "error": "scan failed: %s" % exc})
                elif path == "/local/file":
                    self._serve_local_file()
                else:
                    self._send(404, {"ok": False, "error": "not found"})
                return
            if self.path.startswith("/health"):
                self._send(200, {
                    "ok": True,
                    "clients": len(hub.clients),
                    "service": "holocabin-bridge",
                    "tts": synth_sync is not None and bool(VOICE_PACKS),
                    "voices": list(VOICE_PACKS),
                    "emotions": list(EMOTION_PROSODY),
                    "local": True,
                })
            elif self.path.startswith("/tts"):
                q = parse_qs(urlparse(self.path).query)
                self._tts((q.get("voice") or ["xiaozhi"])[0], (q.get("text") or [""])[0], (q.get("emotion") or ["neutral"])[0])
            else:
                self._send(404, {"ok": False, "error": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            try:
                payload = self._read_json()
            except Exception as exc:
                self._send(400, {"ok": False, "error": f"bad json: {exc}"})
                return

            if self.path.startswith("/local/roots"):
                if not self._is_loopback():
                    self._send(403, {"ok": False, "error": "local library is loopback-only"})
                    return
                cfg = _load_local_cfg()
                roots = [r for r in (cfg.get("roots") or []) if isinstance(r, str)]
                add = payload.get("add")
                remove = payload.get("remove")
                if add:
                    p = str(add).strip().strip('"').strip("'")
                    expand = os.path.expanduser(os.path.expandvars(p))
                    if not os.path.isdir(expand):
                        self._send(400, {"ok": False, "error": "文件夹不存在：" + p})
                        return
                    np = _norm_dir(expand)
                    known = {_norm_dir(r) for r in roots} | {_norm_dir(r) for r in _default_local_roots()}
                    if np not in known:
                        roots.append(os.path.abspath(expand))
                        cfg["roots"] = roots
                        _save_local_cfg(cfg)
                elif remove:
                    nr = _norm_dir(str(remove))
                    roots = [r for r in roots if _norm_dir(r) != nr]
                    cfg["roots"] = roots
                    _save_local_cfg(cfg)
                self._send(200, scan_local_library(force=True))
                return

            if self.path.startswith("/tool"):
                name = payload.get("name")
                args = payload.get("args") or {}
                if not name:
                    self._send(400, {"ok": False, "error": "missing name"})
                    return
                asyncio.run_coroutine_threadsafe(
                    hub.broadcast({"type": "tool", "name": name, "args": args}), hub.loop
                ).result(timeout=3)
                self._send(200, {"ok": True, "delivered": len(hub.clients)})
                return

            if self.path.startswith("/tts"):
                self._tts(str(payload.get("voice") or "xiaozhi"), str(payload.get("text") or ""), str(payload.get("emotion") or "neutral"))
                return

            if self.path.startswith("/event"):
                events = payload if isinstance(payload, list) else [payload]
                for ev in events:
                    if isinstance(ev, dict):
                        asyncio.run_coroutine_threadsafe(hub.broadcast(ev), hub.loop)
                self._send(200, {"ok": True, "count": len(events)})
                return

            self._send(404, {"ok": False, "error": "not found"})

        def log_message(self, fmt: str, *args: Any) -> None:  # 静音默认访问日志
            log.debug("http " + fmt, *args)

    return Handler


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------
async def amain(args: argparse.Namespace) -> None:
    hub = Hub()
    hub.loop = asyncio.get_running_loop()
    brain = None if args.no_demo else DemoBrain()

    http_server = ThreadingHTTPServer((args.host, args.http_port), make_http_handler(hub))
    threading.Thread(target=http_server.serve_forever, name="bridge-http", daemon=True).start()
    log.info("HTTP ready: http://%s:%d  (GET /health, POST /tool, POST /event, POST /tts · 语音包 %s · 本机曲库 on)",
             args.host, args.http_port,
             "on: " + ", ".join(VOICE_PACKS) if (synth_sync is not None and VOICE_PACKS) else "off (pip install edge-tts)")

    handler = make_ws_handler(hub, brain)
    async with websockets.serve(handler, args.host, args.ws_port, max_size=4 * 1024 * 1024):
        log.info("WS   ready: ws://%s:%d/ws  (demo brain: %s)", args.host, args.ws_port, "off" if args.no_demo else "on")
        await asyncio.Future()  # run forever


def main() -> None:
    parser = argparse.ArgumentParser(description="全息舱 × 小智 桥接服务")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--ws-port", type=int, default=8765)
    parser.add_argument("--http-port", type=int, default=8766)
    parser.add_argument("--no-demo", action="store_true", help="关闭内置演示大脑，只做纯转发")
    parser.add_argument("--log-level", default="INFO")
    args = parser.parse_args()
    logging.basicConfig(level=getattr(logging, args.log_level.upper(), logging.INFO),
                        format="%(asctime)s  %(levelname)s  %(name)s  %(message)s")
    try:
        asyncio.run(amain(args))
    except KeyboardInterrupt:
        log.info("bridge stopped")


if __name__ == "__main__":
    main()
