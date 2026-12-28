#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
全息舱 MCP 工具服务（stdio 版，零第三方依赖）

任何支持 MCP 的宿主（Claude / Codex / 小智服务端的 MCP 客户端 / MCP Inspector …）
都可以通过 stdio 拉起本脚本，把 LLM 的工具调用转成对桥接服务的 HTTP 请求：

    MCP 宿主 ──stdio JSON-RPC──▶ mcp_stdio.py ──HTTP POST /tool──▶ bridge/server.py ──WS──▶ 全息舱渲染端

用法：
    python bridge/mcp_stdio.py                       # 默认转发到 http://127.0.0.1:8766
    python bridge/mcp_stdio.py --bridge http://192.168.1.20:8766

MCP 宿主配置示例（如不支持命令直连，可写进对应的 mcp.json）：
    {
      "mcpServers": {
        "holocabin": {
          "command": "python",
          "args": ["C:/path/to/holocabin-xiaozhi/bridge/mcp_stdio.py"]
        }
      }
    }

自测：
    python bridge/mcp_stdio.py --selftest
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any, Dict, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS_FILE = os.path.join(HERE, "mcp_tools.json")
SERVER_NAME = "holocabin-mcp"
SERVER_VERSION = "1.0.0"
DEFAULT_PROTOCOL = "2024-11-05"


def load_tools() -> list:
    with open(TOOLS_FILE, "r", encoding="utf-8") as f:
        data = json.load(f)
    return data.get("tools", [])


def log(msg: str) -> None:
    # stdio 模式下 stdout 只能输出 JSON-RPC，日志统一走 stderr
    print(f"[holocabin-mcp] {msg}", file=sys.stderr, flush=True)


def post_to_bridge(bridge_http: str, name: str, args: Dict[str, Any]) -> Dict[str, Any]:
    url = bridge_http.rstrip("/") + "/tool"
    body = json.dumps({"name": name, "args": args or {}}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST",
                                 headers={"Content-Type": "application/json; charset=utf-8"})
    with urllib.request.urlopen(req, timeout=3) as resp:
        return json.loads(resp.read().decode("utf-8") or "{}")


class McpServer:
    def __init__(self, bridge_http: str, tools: list):
        self.bridge_http = bridge_http
        self.tools = tools

    # ---- 方法分发 ----
    def handle(self, msg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        method = msg.get("method")
        has_id = "id" in msg
        msg_id = msg.get("id")

        if method == "initialize":
            params = msg.get("params") or {}
            protocol = params.get("protocolVersion") or DEFAULT_PROTOCOL
            return self._ok(msg_id, {
                "protocolVersion": protocol,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                "instructions": "全息舱（透明歌词音箱）× 小智 AI 伴侣的控制工具：可切换场景、表情、亮度、播放/暂停/切歌舱内音乐、待机休眠，切换语音包（15 款真实神经网络发音人：普通话 7 款 + 东北话/陕西话/川渝话/粤语/台湾腔 8 款方言）与全身 3D 形象（机甲/猫耳歌姬/宇航员/团子）。当用户想改变全息舱氛围、播放歌词、换声音或换人物形象时调用 cabin.* 工具。",
            })

        if method in ("notifications/initialized", "notifications/cancelled", "initialized"):
            return None

        if method == "ping":
            return self._ok(msg_id, {}) if has_id else None

        if method == "tools/list":
            return self._ok(msg_id, {"tools": self.tools}) if has_id else None

        if method == "tools/call":
            params = msg.get("params") or {}
            name = params.get("name", "")
            args = params.get("arguments") or {}
            known = {t.get("name") for t in self.tools}
            if name not in known:
                return self._err(msg_id, -32602, f"unknown tool: {name}")
            try:
                result = post_to_bridge(self.bridge_http, name, args)
                text = json.dumps(result, ensure_ascii=False)
                return self._ok(msg_id, {"content": [{"type": "text", "text": text}], "isError": False})
            except Exception as exc:  # 桥接未启动 / 渲染端不在线
                return self._ok(msg_id, {
                    "content": [{"type": "text", "text": f"bridge unavailable: {exc}"}],
                    "isError": True,
                })

        if method == "resources/list":
            return self._ok(msg_id, {"resources": []}) if has_id else None

        if method == "prompts/list":
            return self._ok(msg_id, {"prompts": []}) if has_id else None

        if has_id:
            return self._err(msg_id, -32601, f"method not found: {method}")
        return None

    @staticmethod
    def _ok(msg_id: Any, result: Dict[str, Any]) -> Dict[str, Any]:
        return {"jsonrpc": "2.0", "id": msg_id, "result": result}

    @staticmethod
    def _err(msg_id: Any, code: int, message: str) -> Dict[str, Any]:
        return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}}


def serve_stdio(bridge_http: str, tools: list) -> None:
    server = McpServer(bridge_http, tools)
    log(f"ready on stdio, tools={len(tools)}, bridge={bridge_http}")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception as exc:
            log(f"bad json from host: {exc}")
            continue
        # 兼容 JSON-RPC 批量请求
        batch = msg if isinstance(msg, list) else [msg]
        out: list = []
        for item in batch:
            if not isinstance(item, dict):
                continue
            resp = server.handle(item)
            if resp is not None:
                out.append(resp)
        for resp in out:
            # 直接写 UTF-8 字节，避开 Windows 控制台默认编码(cp936/cp1252)把中文打乱
            sys.stdout.buffer.write((json.dumps(resp, ensure_ascii=False) + "\n").encode("utf-8"))
            sys.stdout.buffer.flush()


def selftest(bridge_http: str) -> None:
    tools = load_tools()
    server = McpServer(bridge_http, tools)
    cases = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "cabin.set_scene", "arguments": {"scene": "aurora"}}},
        {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "cabin.nope", "arguments": {}}},
        {"jsonrpc": "2.0", "id": 5, "method": "unknown/method"},
        {"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": "cabin.set_voice", "arguments": {"voice": "nuan"}}},
        {"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "cabin.set_avatar", "arguments": {"avatar": "cat"}}},
    ]
    for c in cases:
        resp = server.handle(c)
        print(json.dumps(resp, ensure_ascii=False))


def main() -> None:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass
    parser = argparse.ArgumentParser(description="全息舱 MCP 工具服务 (stdio)")
    parser.add_argument("--bridge", default="http://127.0.0.1:8766", help="bridge/server.py 的 HTTP 地址")
    parser.add_argument("--selftest", action="store_true", help="本地跑一遍 JSON-RPC 自测（不需要宿主）")
    args = parser.parse_args()
    tools = load_tools()
    if args.selftest:
        selftest(args.bridge)
        return
    try:
        serve_stdio(args.bridge, tools)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
