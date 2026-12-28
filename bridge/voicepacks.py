# -*- coding: utf-8 -*-
"""语音包（发音人）定义：一套真实神经网络语音 = 一个「语音包」。

每个语音包对应 Edge TTS（微软神经网络语音，免密钥）里的一个真实发音人 + 韵律参数。
- 试听样音由 gen_voices.py 预先生成到 prototype/voices/<id>.mp3，离线也能听；
- 实时回复由 bridge/server.py 的 /tts 接口按同一个 voice 实时合成。

v1.5 起分两组（共 15 款）：
  - mandarin 普通话 7 款：小智 / 小暖 / 小澈 / 小糯 / 小夜 / 小燃 / 小艺
  - dialect  方言 8 款：东北话晓北 / 陕西话晓妮 / 川渝话川哥、幺妹 / 粤语晓曼、云龙 / 台湾腔晓臻、云哲
    · 川渝话：Edge 通道目前没有成都口音发音人（zh-CN-sichuan-* 仅 Azure 付费通道）；
      内置款用「川渝方言台词 + 椒盐川普韵律」（Yunjian / Xiaoyi 调参），真成都腔见 docs/04 §1.5
  - 河南话、湖南话、上海话等更多方言不在 Edge TTS 里，扩展方式见 docs/04 §1.5

v1.6 起带「语气」：/tts 可传 emotion（happy / sad / surprised / thinking / sleepy / angry），
在语音包基础 rate/pitch 上叠加情绪韵律 + 音量（prosody()），再乘语音包的 dyn 表现力系数；
neutral 时还会按文本里的 ！？……～ 自动补一点起伏，外部 LLM 推来的句子也有语气。
注意：Edge 免费通道不支持 mstts:express-as 风格标签（cheerful / sad 等），这里做的是韵律级语气。

前端 prototype/app.js 里的 VOICES 与此表保持一致（名称 / 引擎 / 分组 / 试听文案）。
"""
from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from typing import Any, Dict, Tuple

VOICE_PACKS: Dict[str, Dict[str, Any]] = {
    # ---------------- 普通话（7 款） ----------------
    "xiaozhi": {
        "name": "小智 · 元气少年", "short": "小智", "emoji": "🤖", "group": "mandarin",
        "desc": "默认 · 清爽有朝气", "engine": "zh-CN-YunxiNeural",
        "rate": "+6%", "pitch": "+2Hz",
        "sample": "你好呀，我是小智！今天的全息舱，想听点什么？我住在这里，随时等你开口。",
    },
    "nuan": {
        "name": "小暖 · 温柔姐姐", "short": "小暖", "emoji": "🌸", "group": "mandarin",
        "desc": "温柔知性 · 语速偏慢", "engine": "zh-CN-XiaoxiaoNeural",
        "rate": "-4%", "pitch": "-2Hz",
        "sample": "晚上好呀，累了一天吧。把灯调暗一点，我陪你听首歌，慢慢说说话。",
    },
    "che": {
        "name": "小澈 · 磁性男声", "short": "小澈", "emoji": "🎙️", "group": "mandarin",
        "desc": "低沉沉稳 · 电台感", "engine": "zh-CN-YunyangNeural",
        "rate": "-10%", "pitch": "-10Hz",
        "sample": "这里是全息舱电台，我是小澈。今晚的夜色很安静，只放你喜欢的歌。",
    },
    "nuo": {
        "name": "小糯 · 软萌童声", "short": "小糯", "emoji": "🍬", "group": "mandarin",
        "desc": "软糯轻快 · 小朋友", "engine": "zh-CN-YunxiaNeural",
        "rate": "+4%", "pitch": "+6Hz",
        "sample": "嘿嘿，我是小糯！今天也要开开心心的呀，要听我唱首歌吗？",
    },
    "ye": {
        "name": "小夜 · 深夜电台", "short": "小夜", "emoji": "🌙", "group": "mandarin",
        "desc": "缓慢低沉 · 气声感", "engine": "zh-CN-YunjianNeural",
        "rate": "-18%", "pitch": "-14Hz",
        "sample": "夜深了，把音量调小一点。剩下的故事，就交给歌词吧。",
    },
    "ran": {
        "name": "小燃 · 热血少年", "short": "小燃", "emoji": "🔥", "group": "mandarin",
        "desc": "高能语速 · 超有精神", "engine": "zh-CN-YunjianNeural",
        "rate": "+14%", "pitch": "+8Hz",
        "sample": "嘿！我是小燃！能量满格！来一首最带劲的歌，把音量开到最大吧！",
    },
    "xiaoyi": {
        "name": "小艺 · 活泼少女", "short": "小艺", "emoji": "✨", "group": "mandarin",
        "desc": "清亮跳脱 · 元气少女", "engine": "zh-CN-XiaoyiNeural",
        "rate": "+2%", "pitch": "+4Hz",
        "sample": "嗨，我是小艺！今天想听歌、聊天，还是让我陪你玩点好玩的？说一声就行～",
    },
    # ---------------- 方言（6 款 / 4 种） ----------------
    "xiaobei": {
        "name": "晓北 · 东北话", "short": "晓北", "emoji": "❄️", "group": "dialect", "region": "东北",
        "desc": "热情幽默 · 辽宁口音", "engine": "zh-CN-liaoning-XiaobeiNeural",
        "rate": "+0%", "pitch": "+0Hz",
        "sample": "哎呀妈呀，你可算来啦！外头贼拉冷，快进屋暖和暖和，咱俩唠会儿嗑呗！",
    },
    "xiaoni": {
        "name": "晓妮 · 陕西话", "short": "晓妮", "emoji": "🍜", "group": "dialect", "region": "陕西",
        "desc": "爽利明亮 · 关中口音", "engine": "zh-CN-shaanxi-XiaoniNeural",
        "rate": "+0%", "pitch": "+0Hz",
        "sample": "你吃咧没？今儿个天儿美得很，咱出去转一圈儿，咥碗面咋样？",
    },
    "xiaoman": {
        "name": "晓曼 · 粤语", "short": "晓曼", "emoji": "🍵", "group": "dialect", "region": "粤语",
        "desc": "亲切温和 · 粤语女声", "engine": "zh-HK-HiuMaanNeural",
        "rate": "+0%", "pitch": "+0Hz",
        "sample": "你好呀，我係曉曼。今日過得點樣呀？想聽首歌，定係同我傾下偈？",
    },
    "wanlung": {
        "name": "云龙 · 粤语男声", "short": "云龙", "emoji": "🎞️", "group": "dialect", "region": "粤语",
        "desc": "沉稳亲切 · 粤语男声", "engine": "zh-HK-WanLungNeural",
        "rate": "-2%", "pitch": "-2Hz",
        "sample": "哈囉，我係雲龍。今晚咁靜，不如我陪你聽首歌，慢慢傾下計。",
    },
    "chuange": {
        "name": "川哥 · 川渝话", "short": "川哥", "emoji": "🫖", "group": "dialect", "region": "川渝",
        "desc": "椒盐川普 · 江湖气", "engine": "zh-CN-YunjianNeural",
        "rate": "-6%", "pitch": "-4Hz",
        "sample": "兄弟，我是川哥！莫慌，有啥子事慢慢说。听歌、换场景、摆龙门阵，我陪你，巴适得板！",
        "note": "Edge 暂无成都口音发音人：本包用川渝方言台词 + 川普韵律",
    },
    "yaomei": {
        "name": "幺妹 · 川渝话", "short": "幺妹", "emoji": "🌶️", "group": "dialect", "region": "川渝",
        "desc": "椒盐川普 · 幺妹儿", "engine": "zh-CN-XiaoyiNeural",
        "rate": "+2%", "pitch": "+2Hz",
        "sample": "哎呀，你啷个才来嘛！我是幺妹，今天想听点啥子？要得，你说一声，我陪你摆龙门阵哈。",
        "note": "Edge 暂无成都口音发音人：本包用川渝方言台词 + 川普韵律",
    },
    "xiaozhen": {
        "name": "晓臻 · 台湾腔", "short": "晓臻", "emoji": "🧋", "group": "dialect", "region": "台湾",
        "desc": "软糯亲切 · 台湾女声", "engine": "zh-TW-HsiaoChenNeural",
        "rate": "+2%", "pitch": "+2Hz",
        "sample": "嗨～我是曉臻！今天過得怎麼樣呀？要不要一起聊聊天、聽首歌呢？",
    },
    "yunjhe": {
        "name": "云哲 · 台湾腔男声", "short": "云哲", "emoji": "🛵", "group": "dialect", "region": "台湾",
        "desc": "温和阳光 · 台湾男声", "engine": "zh-TW-YunJheNeural",
        "rate": "+0%", "pitch": "+0Hz",
        "sample": "哈囉，我是雲哲。今天天氣超好的耶，要不要出去走走呀？",
    },
}

for _k, _v in VOICE_PACKS.items():
    _v.setdefault("id", _k)

DIALECT_IDS = [k for k, v in VOICE_PACKS.items() if v.get("group") == "dialect"]
MANDARIN_IDS = [k for k, v in VOICE_PACKS.items() if v.get("group") != "dialect"]

# ---------------------------------------------------------------------------
# 语气（v1.6）：情绪 → 在语音包基础韵律上再叠加的 (语速 %, 音调 Hz, 音量 %)
# ---------------------------------------------------------------------------
# v1.8：整体收小情绪对语速/音调的叠加幅度——v1.6 的幅度（happy +8%/+4Hz）会让回复比试听样音更快、
# 更像"念稿"，实测语速一快 AI 味就重。现在情绪主要靠音调/音量/句尾口气表达，语速只微调；
# neutral 的标点自动语气也收小，让「带 ！ 的回复」和「试听样音」保持同一语速档位。
EMOTION_PROSODY: Dict[str, Tuple[int, int, int]] = {
    "neutral":   (0, 0, 0),
    "happy":     (3, 3, 5),
    "sad":       (-7, -3, -7),
    "surprised": (5, 4, 7),
    "thinking":  (-5, -1, -3),
    "sleepy":    (-12, -4, -14),
    "angry":     (3, 2, 10),
}

# 语音包「表现力系数」：同样一句开心的话，小燃起伏最大、小夜 / 小澈最克制（保持人设）
PACK_DYN: Dict[str, float] = {
    "xiaozhi": 1.0, "nuan": 0.8, "che": 0.6, "nuo": 1.15, "ye": 0.5, "ran": 1.3, "xiaoyi": 1.15,
    "xiaobei": 1.2, "xiaoni": 1.0, "chuange": 1.1, "yaomei": 1.15,
    "xiaoman": 0.85, "wanlung": 0.75, "xiaozhen": 0.95, "yunjhe": 0.85,
}

_PCT_RE = re.compile(r"^\s*([+-]?\d+)\s*%\s*$")
_HZ_RE = re.compile(r"^\s*([+-]?\d+)\s*Hz\s*$", re.I)


def _num(regex: "re.Pattern[str]", value: Any, default: int = 0) -> int:
    m = regex.match(str(value or ""))
    return int(m.group(1)) if m else default


def prosody(pack: Dict[str, Any], emotion: str = "neutral", text: str = "") -> Dict[str, str]:
    """算出这一句的 (rate, pitch, volume)：语音包底子 + 情绪起伏 + 标点自动语气。

    - 底子：pack["rate"] / pack["pitch"]（决定「这个人是谁」）
    - 情绪：EMOTION_PROSODY[emotion] × PACK_DYN（决定「这句话什么心情」）
    - 标点：neutral 时，文本自带 ！/？/……/～ 也能带出一点起伏（外部 LLM 推来的句子同样吃得到）
    """
    base_r = _num(_PCT_RE, pack.get("rate"), 0)
    base_p = _num(_HZ_RE, pack.get("pitch"), 0)
    emo = emotion if emotion in EMOTION_PROSODY else "neutral"
    dr, dp, dv = EMOTION_PROSODY[emo]
    t = str(text or "")
    if emo == "neutral":
        if "！" in t or "!" in t:
            dr, dp, dv = dr + 2, dp + 1, dv + 2
        elif "？" in t or "?" in t:
            dr, dp, dv = dr + 1, dp + 2, dv + 2
        elif "……" in t:
            dr, dp, dv = dr - 3, dp - 1, dv - 3
        elif t.rstrip().endswith(("～", "~")):
            dr, dp, dv = dr + 1, dp + 1, dv + 2
    dyn = float(PACK_DYN.get(str(pack.get("id") or ""), 1.0))
    r = max(-45, min(45, int(round(base_r + dr * dyn))))
    p = max(-30, min(30, int(round(base_p + dp * dyn))))
    v = max(-35, min(35, int(round(dv * dyn))))
    return {"rate": f"{r:+d}%", "pitch": f"{p:+d}Hz", "volume": f"{v:+d}%"}


async def synth(text: str, pack: Dict[str, Any], emotion: str = "neutral") -> bytes:
    """调用 Edge TTS 合成一段 mp3 字节。proxy="" 用于绕开系统代理环境变量。

    emotion 决定这一句的语气（见 prosody()）；同一 voice + text，不同 emotion 合成的音频不同。
    """
    import edge_tts  # 延迟导入：未安装时 /health 仍可用，只是 tts=false

    pr = prosody(pack, emotion, text)
    comm = edge_tts.Communicate(
        text, pack["engine"], rate=pr["rate"], pitch=pr["pitch"], volume=pr["volume"], proxy="",
    )
    chunks = []
    async for ch in comm.stream():
        if ch.get("type") == "audio":
            chunks.append(ch["data"])
    data = b"".join(chunks)
    if len(data) < 800:
        raise RuntimeError("edge-tts returned empty audio")
    return data


def synth_sync(text: str, pack: Dict[str, Any], emotion: str = "neutral") -> bytes:
    return asyncio.run(synth(text, pack, emotion))


def write_manifest(out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest = {
        "engine": "edge-tts (Microsoft Neural)",
        "version": "v1.8",
        "packs": {
            k: {"name": v["name"], "group": v.get("group", "mandarin"),
                "region": v.get("region", "普通话"),
                "engine": v["engine"], "rate": v["rate"],
                "pitch": v["pitch"], "dyn": PACK_DYN.get(k, 1.0), "sample": v["sample"], "file": k + ".mp3",
                **({"note": v["note"]} if v.get("note") else {})}
            for k, v in VOICE_PACKS.items()
        },
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
