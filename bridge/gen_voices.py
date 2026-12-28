#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预生成全部语音包的试听样音（prototype/voices/*.mp3 + manifest.json）。

v1.5 共 15 个：普通话 7 款（小智/小暖/小澈/小糯/小夜/小燃/小艺）+ 方言 8 款
（东北话晓北、陕西话晓妮、川渝话川哥/幺妹、粤语晓曼/云龙、台湾腔晓臻/云哲）。

用法：
    pip install edge-tts
    python bridge/gen_voices.py            # 生成全部
    python bridge/gen_voices.py xiaobei yue # 只重生成指定语音包（按 id）
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "prototype" / "voices"

from voicepacks import VOICE_PACKS, synth_sync, write_manifest  # noqa: E402


def main() -> None:
    ids = sys.argv[1:] or list(VOICE_PACKS)
    OUT.mkdir(parents=True, exist_ok=True)
    write_manifest(OUT)
    for vid in ids:
        pack = VOICE_PACKS[vid]
        data = synth_sync(pack["sample"], pack)
        (OUT / f"{vid}.mp3").write_bytes(data)
        print(f"[ok] {vid:8s} {pack['name']}  {pack['engine']}  {len(data)/1024:.1f} KB")


if __name__ == "__main__":
    main()
