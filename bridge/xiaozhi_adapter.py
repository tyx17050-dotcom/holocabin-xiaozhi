#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小智协议 → 全息舱显示事件 适配器（纯函数 + 可选 HTTP 推送）

小智(xiaozhi-esp32) 服务端 ↔ 设备之间的 WebSocket/MQTT 文本消息（见官方 docs/websocket.md）：
  stt   {"type":"stt","text":"..."}
  llm   {"type":"llm","emotion":"happy","text":"😀"}
  tts   {"type":"tts","state":"start"} / {"state":"sentence_start","text":"..."} / {"state":"stop"}
  mcp   {"type":"mcp","payload":{"jsonrpc":"2.0","method":"tools/call","params":{"name":"cabin.set_scene","arguments":{...}},"id":1}}

本文件把它们统一成渲染端事件（与 bridge/server.py、prototype/app.js 约定一致）：
  {"type":"state","value":"listening|thinking|speaking|idle|sleeping"}
  {"type":"stt","text":"..."}
  {"type":"emotion","value":"happy"}
  {"type":"tool","name":"cabin.set_scene","args":{...}}
  {"type":"tts","state":"start|sentence_start|stop","text":"..."}

两种接法：
  A. 自建服务端 hook（推荐）：在 xiaozhi-esp32-server 的 ASR/LLM/TTS 回调里调用 push_events(...)
     或启动一个旁路脚本读取服务端事件日志后调用 forward_xiaozhi_message(...)
  B. 设备端 MCP 工具：小智固件注册 cabin.* 工具，回调里直接向 bridge 的 /tool POST
     （见 firmware/cabin_mcp_tools.cc.example）

自测：
  python bridge/xiaozhi_adapter.py --selftest
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from typing import Any, Dict, List

# 小智情绪 → 全息舱表情（小智侧常见值：neutral/happy/sad/angry/surprised/sleepy/thinking/love/funny/cool…）
EMOTION_MAP = {
    "neutral": "neutral",
    "happy": "happy",
    "funny": "happy",
    "laughing": "happy",
    "love": "happy",
    "excited": "happy",
    "sad": "sad",
    "angry": "sad",
    "crying": "sad",
    "surprised": "surprised",
    "shocked": "surprised",
    "thinking": "thinking",
    "confused": "thinking",
    "sleepy": "sleepy",
    "tired": "sleepy",
}

CABIN_TOOL_PREFIX = "cabin."


def normalize_emotion(emotion: Any) -> str:
    if not emotion:
        return "neutral"
    return EMOTION_MAP.get(str(emotion).strip().lower(), "neutral")


def normalize_xiaozhi_message(msg: Dict[str, Any]) -> List[Dict[str, Any]]:
    """把一条小智协议消息转成 0..n 条全息舱显示事件。"""
    if not isinstance(msg, dict):
        return []
    mtype = msg.get("type")
    events: List[Dict[str, Any]] = []

    if mtype == "stt":
        text = str(msg.get("text") or "").strip()
        if text:
            events.append({"type": "stt", "text": text})
            events.append({"type": "state", "value": "thinking"})

    elif mtype == "llm":
        events.append({"type": "emotion", "value": normalize_emotion(msg.get("emotion"))})

    elif mtype == "tts":
        state = msg.get("state")
        if state == "start":
            events.append({"type": "tts", "state": "start"})
        elif state == "sentence_start":
            events.append({"type": "tts", "state": "sentence_start", "text": str(msg.get("text") or "")})
        elif state == "stop":
            events.append({"type": "tts", "state": "stop"})

    elif mtype == "mcp":
        payload = msg.get("payload") or {}
        if payload.get("method") == "tools/call":
            params = payload.get("params") or {}
            name = str(params.get("name") or "")
            if name.startswith(CABIN_TOOL_PREFIX):
                events.append({"type": "tool", "name": name, "args": params.get("arguments") or {}})

    elif mtype == "alert":
        events.append({"type": "emotion", "value": normalize_emotion(msg.get("emotion") or "surprised")})
        if msg.get("message"):
            events.append({"type": "tts", "state": "sentence_start", "text": str(msg["message"])})

    return events


def post_json(bridge_http: str, path: str, payload: Any, timeout: float = 3.0) -> Dict[str, Any]:
    url = bridge_http.rstrip("/") + path
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST",
                                 headers={"Content-Type": "application/json; charset=utf-8"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8") or "{}")


def forward_xiaozhi_message(bridge_http: str, msg: Dict[str, Any]) -> int:
    """转换一条小智消息并推送给渲染端，返回事件条数。"""
    events = normalize_xiaozhi_message(msg)
    for ev in events:
        post_json(bridge_http, "/event", ev)
    return len(events)


def push_events(bridge_http: str, events: List[Dict[str, Any]]) -> Dict[str, Any]:
    """批量推送已转换好的显示事件（服务端 hook 可直接构造事件后调用）。"""
    return post_json(bridge_http, "/event", events)


def _selftest() -> None:
    samples = [
        {"type": "stt", "text": "放一首玻璃海"},
        {"type": "llm", "emotion": "happy", "text": "😀"},
        {"type": "tts", "state": "start"},
        {"type": "tts", "state": "sentence_start", "text": "好呀，为你播放《玻璃海》。"},
        {"type": "tts", "state": "stop"},
        {"type": "mcp", "payload": {"jsonrpc": "2.0", "id": 7, "method": "tools/call",
                                    "params": {"name": "cabin.set_scene", "arguments": {"scene": "moon"}}}},
        {"type": "mcp", "payload": {"jsonrpc": "2.0", "id": 8, "method": "tools/call",
                                    "params": {"name": "self.light.set_rgb", "arguments": {"r": 1}}}},
    ]
    for s in samples:
        out = normalize_xiaozhi_message(s)
        print(json.dumps({"in": s, "out": out}, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="小智协议 → 全息舱显示事件 适配器")
    parser.add_argument("--selftest", action="store_true", help="打印示例转换结果")
    parser.add_argument("--bridge", default="http://127.0.0.1:8766")
    parser.add_argument("--stdin", action="store_true", help="从 stdin 逐行读取小智协议 JSON 并转发到 bridge")
    args = parser.parse_args()

    if args.selftest:
        _selftest()
        return
    if args.stdin:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception as exc:
                print(f"[adapter] skip bad json: {exc}", file=sys.stderr)
                continue
            n = forward_xiaozhi_message(args.bridge, msg)
            print(f"[adapter] forwarded {n} event(s)", file=sys.stderr)
        return
    parser.print_help()


if __name__ == "__main__":
    main()
