r"""AkShare MCP server for deeptrading-agent-team.

把 9 个 A 股数据工具暴露为 MCP tools，供本包 web-researcher / trading-intake 直接调用结构化数据。

实现说明：
- **直接用 akshare 库**实现；工具签名稳定，web-researcher 调用方式不变。
- 技术指标（MACD/RSI/BOLL/ATR/均线等）基于日线用 pandas 本地计算，口径对齐
  stockstats 常用参数（12/26/9、14 日 RSI、20 日 BOLL、14 日 ATR 等）。

## 依赖
- Python 3.10+
- pip install akshare（自带 pandas / requests / lxml 等依赖）

## 启动方式
由本包 `opencode.json` 的 `mcp.akshare` 配置自动拉起，无需手动运行。
手动测试：`python .opencode/mcp/akshare_server.py`

## 工具清单
- get_stock_data          日线 OHLCV（前复权）
- get_indicators          技术指标（MACD/RSI/BOLL/ATR/均线等，支持逗号分隔多个）
- get_fundamentals        综合基本面（公司概况+主营+财务摘要）
- get_balance_sheet       资产负债表
- get_cashflow            现金流量表
- get_income_statement    利润表
- get_news                公司新闻
- get_market_news         市场/政策/宏观快讯
- get_company_announcements  公司公告
"""

from __future__ import annotations

import datetime as _dt
import os
import sys
import traceback

# ---- 直连数据源：忽略 Windows 系统代理（注册表残留）/ 环境代理 -------------
# 东财等数据源为国内站点，无需代理；用户机器常有代理软件残留的系统代理设置
# （requests 在 Windows 上会读注册表 Internet Settings），导致 ProxyError。
os.environ.pop("HTTP_PROXY", None)
os.environ.pop("HTTPS_PROXY", None)
os.environ.pop("http_proxy", None)
os.environ.pop("https_proxy", None)
import requests  # noqa: E402
import requests.sessions  # noqa: E402
import requests.utils  # noqa: E402

# ---- 数据源走 curl.exe 子进程（绕过 python TLS 指纹被 WAF 拦截）----------
# 实测：东方财富/腾讯网关会断开 python 生态（requests/httpx，含 HTTP/2）的
# 直连请求（RemoteDisconnected，TLS 指纹被 WAF 拦截），但放行 curl；且
# 直连可用（国内站点），代理出口反而可能被风控。因此把 requests.get/post
# patch 成 curl.exe 子进程、**直连不走代理**。
import subprocess  # noqa: E402
import tempfile  # noqa: E402
import urllib.parse  # noqa: E402


class _CurlResponse:
    """最小 requests.Response 兼容壳，覆盖 akshare 用到的属性/方法。"""

    def __init__(self, status_code, content, url, headers_text=""):
        self.status_code = status_code
        self.content = content
        self.text = content.decode("utf-8", errors="replace")
        self.encoding = "utf-8"
        self.url = url
        self.headers = {}
        for line in headers_text.splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                self.headers[k.strip().lower()] = v.strip()
        self._ok = 200 <= status_code < 400

    def json(self, **kwargs):
        import json

        return json.loads(self.text)

    def raise_for_status(self):
        if not self._ok:
            raise requests.HTTPError(f"{self.status_code} for url: {self.url}", response=self)


def _curl_request(method, url, params=None, data=None, json=None, timeout=None, headers=None, **kwargs):
    if params:
        sep = "&" if "?" in url else "?"
        url = url + sep + urllib.parse.urlencode(params)
    # 直连（普通用户环境无代理；东财/腾讯等国内站点直连可用，代理出口反而
    # 可能被风控）。显式 --noproxy "*" 防止 curl 读取环境/注册表代理。
    cmd = ["curl", "-s", "-L", "-m", str(timeout or 25), "--connect-timeout", "6", "--noproxy", "*", "-X", method]
    if headers:
        for k, v in headers.items():
            cmd += ["-H", f"{k}: {v}"]
    if json is not None:
        cmd += ["-H", "Content-Type: application/json", "--data", json if isinstance(json, str) else __import__("json").dumps(json)]
    elif data is not None:
        cmd += ["--data", data if isinstance(data, str) else urllib.parse.urlencode(data)]
    with tempfile.NamedTemporaryFile(delete=False, suffix=".bin") as tmp:
        tmp_path = tmp.name
    cmd += ["-o", tmp_path, "-w", "%{http_code}"]
    cmd.append(url)
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=int(timeout or 25) + 10)
        status = int(proc.stdout.decode().strip() or "0")
        with open(tmp_path, "rb") as fh:
            content = fh.read()
    except Exception:  # noqa: BLE001
        status = 0
        content = b""
    finally:
        try:
            import os

            os.unlink(tmp_path)
        except OSError:
            pass
    return _CurlResponse(status, content, url)


def _curl_get(url, params=None, timeout=None, headers=None, **kwargs):
    return _curl_request("GET", url, params=params, timeout=timeout, headers=headers)


def _curl_post(url, params=None, data=None, json=None, timeout=None, headers=None, **kwargs):
    return _curl_request("POST", url, params=params, data=data, json=json, timeout=timeout, headers=headers)


requests.get = _curl_get
requests.post = _curl_post
# akshare 内部可能直接引用 requests.sessions / requests.api
requests.api.get = _curl_get
requests.api.post = _curl_post
requests.sessions.get = _curl_get
requests.sessions.post = _curl_post

# 腾讯行情走 httpx 长连接（腾讯不拦 python TLS；免每次 spawn curl 子进程）
import httpx  # noqa: E402

_tencent_http = httpx.Client(timeout=15, trust_env=False, follow_redirects=True)

import pandas as pd

# ---- akshare 延迟导入：首次 import 较慢（pandas 就绪后约 1-3 秒），
# 放模块顶部即可，MCP 由 opencode 拉起时一次性承担该开销 ----
import akshare as ak  # noqa: E402


# ---- MCP 服务器 --------------------------------------------------------------
# mcp 2.0.0 SDK：高-level 类是 MCPServer（旧版叫 FastMCP）
try:
    from mcp.server.mcpserver import MCPServer  # type: ignore
except Exception as _mcp_exc:  # pragma: no cover
    sys.stderr.write(
        f"[akshare-mcp] 无法导入 mcp.server.mcpserver.MCPServer: {_mcp_exc}\n"
        "请安装 MCP Python SDK：pip install mcp\n"
    )
    raise

mcp = MCPServer("akshare")


def _safe(callable_, *args, **kwargs) -> str:
    """统一错误兜底：akshare 偶发网络错误时返回可读字符串，不让工具崩溃。"""
    try:
        result = callable_(*args, **kwargs)
        return result if isinstance(result, str) else str(result)
    except Exception as exc:  # noqa: BLE001
        return (
            f"数据获取失败：{type(exc).__name__}: {str(exc)[:300]}\n\n"
            f" traceback:\n{traceback.format_exc()[:800]}"
        )


def _as_yyyymmdd(value: str) -> str:
    """把 YYYY-MM-DD 归一为 akshare 用的 YYYYMMDD。"""
    return str(value).strip().replace("-", "")


def _filter_reported_before(df: pd.DataFrame, date_col: str, curr_date: str) -> pd.DataFrame:
    """只保留 curr_date（含）之前已披露的报告期。"""
    if not curr_date or df is None or df.empty:
        return df
    try:
        cutoff = pd.to_datetime(curr_date)
        dates = pd.to_datetime(df[date_col], errors="coerce")
        return df[dates <= cutoff]
    except Exception:  # noqa: BLE001
        return df


def _sina_symbol(symbol: str) -> str:
    """6 位代码 → 新浪/腾讯风格前缀（sh600519 / sz000001）。"""
    symbol = str(symbol).strip()
    if symbol.startswith(("sh", "sz", "bj")):
        return symbol
    if symbol.startswith(("6", "9")):
        return f"sh{symbol}"
    if symbol.startswith(("0", "3")):
        return f"sz{symbol}"
    return f"sh{symbol}"


def _eastmoney_code(symbol: str) -> str:
    """6 位代码 → 东财带市场前缀大写（SH600519 / SZ000001）。"""
    symbol = str(symbol).strip().upper()
    if symbol.startswith(("SH", "SZ", "BJ")):
        return symbol
    if symbol.startswith(("6", "9")):
        return f"SH{symbol}"
    return f"SZ{symbol}"


def _eastmoney_secid(symbol: str) -> str:
    """6 位代码 → 东财 secid（1.600519 / 0.000001）。"""
    symbol = str(symbol).strip()
    market = "1" if symbol.startswith(("6", "9")) else "0"
    return f"{market}.{symbol}"


def _company_type(symbol: str) -> str:
    """东财财务分析页的 companyType（hidctype），用于三表接口。"""
    import re

    code = _eastmoney_code(symbol).lower()
    r = _curl_request(
        "GET",
        "https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/Index",
        params={"type": "web", "code": code},
    )
    m = re.search(r'hidctype"[^>]*?value="([^"]+)"', r.text)
    return m.group(1) if m else "0"


def _tencent_kline(symbol: str, start_date: str, end_date: str, max_days: int = 640) -> pd.DataFrame:
    """腾讯日 K 线（前复权 qfq），直连可用。

    Returns:
        DataFrame: Date/Open/Close/High/Low/Volume（腾讯返回顺序
        [date, open, close, high, low, volume]）。
    """
    import json as _json

    sec = _sina_symbol(symbol)
    url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"
    params = {"param": f"{sec},day,{start_date},{end_date},{max_days},qfq"}
    resp = _tencent_http.get(url, params=params)
    data = resp.json()
    node = (data.get("data") or {}).get(sec) or {}
    # 前复权日 K 在 qfqday；停牌/异常时也可能落在 day
    rows = node.get("qfqday") or node.get("day") or []
    if not rows:
        return pd.DataFrame()
    # 部分行可能带第 7 列 info 字段（如停牌标记），只取前 6 列
    rows = [row[:6] for row in rows if len(row) >= 6]
    df = pd.DataFrame(rows, columns=["Date", "Open", "Close", "High", "Low", "Volume"])
    df = df[df["Date"] >= start_date]
    for col in ["Open", "Close", "High", "Low", "Volume"]:
        df[col] = pd.to_numeric(df[col], errors="coerce")
    return df


# ---- 9 个工具 ----------------------------------------------------------------

@mcp.tool()
def get_stock_data(symbol: str, start_date: str, end_date: str) -> str:
    """获取 A 股日线 OHLCV 行情数据（前复权，qfq）。

    适用场景：市场技术分析师取价格、成交量、涨跌幅、换手率。

    Args:
        symbol: 6 位 A 股代码，如 "600519"、"000001"、"300750"
        start_date: 起始日期（含），YYYY-MM-DD
        end_date: 结束日期（含），YYYY-MM-DD

    Returns:
        CSV 格式行情表，含 Date/Open/High/Low/Close/Volume/PctChange。
        数据源为腾讯财经，口径前复权（直连，无需代理）。
    """
    df = _tencent_kline(symbol, start_date, end_date)
    if df.empty:
        return "未获取到行情数据（可能停牌或区间无交易日）。"
    df["PctChange"] = (df["Close"].pct_change() * 100).round(4)
    keep = [c for c in ["Date", "Open", "Close", "High", "Low", "Volume", "PctChange"] if c in df.columns]
    return df[keep].to_csv(index=False)


@mcp.tool()
def get_indicators(
    symbol: str,
    indicator: str,
    curr_date: str,
    look_back_days: int = 30,
) -> str:
    """获取 A 股技术指标值（基于日线本地计算，口径统一）。

    适用场景：市场技术分析师取 MACD/RSI/布林带/ATR/均线等指标。
    每次 curr_date 会自动对齐到最近的前一个交易日。

    Args:
        symbol: 6 位 A 股代码
        indicator: 指标名，支持逗号分隔传多个（每次最多 3 个）。
            可选指标：
            - close_50_sma / close_200_sma / close_10_ema（均线）
            - macd / macds / macdh（MACD 系列）
            - rsi（相对强弱，14日）
            - boll / boll_ub / boll_lb（布林带中/上/下轨）
            - atr（平均真实波幅）
            - vwma（成交量加权均线）
            - mfi（资金流量指标）
        curr_date: 当前交易日，YYYY-MM-DD（指标值计算到该日的前一个交易日）
        look_back_days: 回看天数（日历日），默认 30

    Returns:
        每个指标一段，含每日数值 + 指标说明。
    """
    indicators = [i.strip() for i in indicator.split(",") if i.strip()]
    if not indicators:
        return "indicator 参数为空。请传入至少一个指标名。"

    # 拉取足够长的历史窗口（指标 warmup + 回看区间），数据源腾讯（直连）
    start = _dt.date.fromisoformat(curr_date) - _dt.timedelta(days=look_back_days + 400)
    df = _tencent_kline(symbol, start.strftime("%Y-%m-%d"), curr_date, max_days=640)
    if df.empty:
        return "未获取到行情数据，无法计算指标。"

    close = df["Close"]
    high, low = df["High"], df["Low"]

    def _ema(series, span):
        return series.ewm(span=span, adjust=False).mean()

    macd_line = _ema(close, 12) - _ema(close, 26)
    signal_line = _ema(macd_line, 9)
    computed: dict[str, pd.Series] = {
        "close_50_sma": close.rolling(50).mean(),
        "close_200_sma": close.rolling(200).mean(),
        "close_10_ema": _ema(close, 10),
        "macd": macd_line,
        "macds": signal_line,
        "macdh": macd_line - signal_line,
        "boll": close.rolling(20).mean(),
        "boll_ub": close.rolling(20).mean() + 2 * close.rolling(20).std(),
        "boll_lb": close.rolling(20).mean() - 2 * close.rolling(20).std(),
        "vwma": (close * df["Volume"]).rolling(5).sum() / df["Volume"].rolling(5).sum(),
    }

    # RSI（Wilder 14）
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean()
    rs = gain / loss.replace(0, pd.NA)
    computed["rsi"] = 100 - 100 / (1 + rs)

    # ATR（Wilder 14）
    prev_close = close.shift(1)
    tr = pd.concat([high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1).max(axis=1)
    computed["atr"] = tr.ewm(alpha=1 / 14, adjust=False).mean()

    # MFI（14 日）
    tp = (high + low + close) / 3
    raw_mf = tp * df["Volume"]
    pos = raw_mf.where(tp > tp.shift(1), 0.0).rolling(14).sum()
    neg = raw_mf.where(tp < tp.shift(1), 0.0).rolling(14).sum()
    ratio = pos / neg.replace(0, pd.NA)
    computed["mfi"] = 100 - 100 / (1 + ratio)

    # 对齐到 curr_date 之前最近一个交易日
    window = df.tail(look_back_days + 10)
    results = []
    for ind in indicators:
        if ind not in computed:
            results.append(f"{ind}: 不支持的指标（可选：close_50_sma/close_200_sma/close_10_ema/macd/macds/macdh/rsi/boll/boll_ub/boll_lb/atr/vwma/mfi）")
            continue
        series = computed[ind]
        rows = window[["Date"]].copy()
        rows[ind] = series.reindex(window.index).round(4)
        rows = rows.dropna(subset=[ind])
        if rows.empty:
            results.append(f"{ind}: 窗口内无有效值（数据不足或停牌）")
            continue
        rows["Date"] = pd.to_datetime(rows["Date"]).dt.strftime("%Y-%m-%d")
        results.append(f"{ind}（最近 {len(rows)} 个交易日）:\n" + rows.to_csv(index=False))

    return "\n\n".join(results)


@mcp.tool()
def get_fundamentals(ticker: str, curr_date: str) -> str:
    """获取 A 股公司综合基本面（公司概况 + 主营业务 + 主营构成 + 最新财务摘要）。

    适用场景：基本面分析师取公司画像、主营业务、关键财务指标。
    会根据 curr_date 自动取该日之前已披露的最新一期财务摘要。

    Args:
        ticker: 6 位 A 股代码
        curr_date: 当前交易日，YYYY-MM-DD（用于筛选已披露的最新报告期）

    Returns:
        四段：公司概况 / 主营业务简介 / 最新主营构成 / 最新关键财务摘要。
        含归母净利润、扣非净利润、营业总收入、每股收益、毛利率、ROE、资产负债率等。
    """
    parts = []

    # 1. 公司概况（腾讯行情快照 q 接口，直连可用；响应为 GBK 编码）
    try:
        r = _curl_request("GET", "https://qt.gtimg.cn/q=" + _sina_symbol(ticker))
        # 返回形如 v_sh600519="1~贵州茅台~600519~现价~昨收~今开~..."; 字段以 ~ 分隔
        text = r.content.decode("gbk", errors="replace")
        payload = text.split('"', 1)[1].split('"')[0] if '"' in text else ""
        fields = payload.split("~")
        if len(fields) > 46:
            name_map = {
                1: "股票简称", 2: "股票代码", 3: "最新价", 4: "昨收", 5: "今开",
                38: "换手率%", 39: "市盈率", 44: "流通市值", 45: "总市值", 46: "市净率",
                43: "振幅%", 33: "最高", 34: "最低", 37: "成交额(万)",
            }
            kv = {name_map[i]: v for i, v in enumerate(fields) if i in name_map and v not in ("", "0.00")}
            if kv:
                parts.append("【公司概况】\n" + "\n".join(f"{k}: {v}" for k, v in kv.items()))
    except Exception as exc:  # noqa: BLE001
        parts.append(f"【公司概况】获取失败：{type(exc).__name__}: {str(exc)[:200]}")

    # 2. 主营构成（东财 F10 BusinessAnalysis）
    try:
        r = _curl_request(
            "GET",
            "https://emweb.securities.eastmoney.com/PC_HSF10/BusinessAnalysis/PageAjax",
            params={"code": _eastmoney_code(ticker)},
        )
        zygc = (r.json() or {}).get("zygcfx") or []
        if zygc:
            df = pd.DataFrame(zygc)
            if "REPORT_DATE" in df.columns:
                df["REPORT_DATE"] = pd.to_datetime(df["REPORT_DATE"], errors="coerce").dt.strftime("%Y-%m-%d")
                df = _filter_reported_before(df, "REPORT_DATE", curr_date)
            if not df.empty:
                latest = df.sort_values("REPORT_DATE").iloc[-1]["REPORT_DATE"]
                main_items = df[df["REPORT_DATE"] == latest][
                    ["ITEM_NAME", "MAIN_BUSINESS_INCOME", "MBI_RATIO", "MAIN_BUSINESS_RPOFIT", "MBR_RATIO", "GROSS_RPOFIT_RATIO"]
                ].head(8)
                main_items = main_items.rename(columns={
                    "ITEM_NAME": "主营构成", "MAIN_BUSINESS_INCOME": "主营收入(元)",
                    "MBI_RATIO": "收入比例%", "MAIN_BUSINESS_RPOFIT": "主营利润(元)",
                    "MBR_RATIO": "利润比例%", "GROSS_RPOFIT_RATIO": "毛利率%",
                })
                parts.append(f"【最新主营构成】报告期 {latest}\n" + main_items.to_csv(index=False))
    except Exception as exc:  # noqa: BLE001
        parts.append(f"【主营构成】获取失败：{type(exc).__name__}: {str(exc)[:200]}")

    # 3. 财务摘要（新浪关键指标）
    try:
        r = _curl_request(
            "GET",
            "https://quotes.sina.cn/cn/api/openapi.php/CompanyFinanceService.getFinanceReport2022",
            params={"paperCode": _sina_symbol(ticker), "source": "gjzb", "type": "0", "page": "1", "num": "40"},
        )
        result = (r.json() or {}).get("result") or {}
        report_list = ((result.get("data") or {}).get("report_list")) or {}
        if report_list:
            # report_list 按报告期聚合（键为报告期 key），每项含 item_title/item_value
            periods = []
            for key, item in report_list.items():
                rows = (item or {}).get("data") or []
                if not rows:
                    continue
                period_label = str((item or {}).get("date_description") or (item or {}).get("date_value") or key)
                vals = {str(row.get("item_title")): row.get("item_value") for row in rows if isinstance(row, dict)}
                periods.append((period_label, vals))
            # 取 curr_date 前最新的报告期
            def _key(p):
                try:
                    return _dt.date.fromisoformat(str(p[0])[:10])
                except Exception:  # noqa: BLE001
                    return _dt.date.min
            periods = [p for p in periods if _key(p) <= _dt.date.fromisoformat(curr_date)]
            if periods:
                periods.sort(key=_key)
                latest_label, vals = periods[-1]
                wanted = ["报告期", "营业总收入", "营业收入", "归母净利润", "扣非净利润", "基本每股收益", "净资产收益率(加权)", "销售毛利率", "资产负债率", "净利润"]
                picked = {k: v for k, v in vals.items() if any(w in str(k) for w in ("营业总收入", "归母净利润", "扣非", "每股收益", "净资产收益率", "毛利率", "资产负债率", "净利润"))}
                picked["报告期"] = latest_label
                parts.append("【最新财务摘要】\n" + "\n".join(f"{k}: {v}" for k, v in picked.items()))
    except Exception as exc:  # noqa: BLE001
        parts.append(f"【财务摘要】获取失败：{type(exc).__name__}: {str(exc)[:200]}")

    return "\n\n".join(parts) if parts else "未获取到基本面数据。"


def _statement_sheet(ticker: str, freq: str, curr_date: str, sheet: str) -> str:
    """三大报表通用拉取（东财 NewFinanceAnalysis 直连）。
    sheet: balance / cashflow / income。
    """
    table = {"balance": "zcfzb", "cashflow": "xjllb", "income": "lrb"}[sheet]
    code = _eastmoney_code(ticker)
    company_type = _company_type(ticker)
    # 1) 报告期日期列表
    r = _curl_request(
        "GET",
        f"https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/{table}DateAjaxNew",
        params={"companyType": company_type, "reportDateType": "0", "code": code},
    )
    dates = [str(d.get("REPORT_DATE"))[:10] for d in ((r.json() or {}).get("data") or []) if d.get("REPORT_DATE")]
    if not dates:
        return "未获取到报表数据。"
    if freq == "annual":
        dates = [d for d in dates if str(d).endswith("-12-31")]
    if curr_date:
        dates = [d for d in dates if str(d) <= curr_date]
    if not dates:
        return f"{curr_date} 之前无已披露报告。"
    dates = dates[-8:]
    # 2) 按批次（≤5 个日期）拉明细
    rows = []
    for i in range(0, len(dates), 5):
        batch = ",".join(dates[i : i + 5])
        r = _curl_request(
            "GET",
            f"https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/{table}AjaxNew",
            params={"companyType": company_type, "reportDateType": "0", "reportType": "1", "dates": batch, "code": code},
        )
        rows.extend((r.json() or {}).get("data") or [])
    if not rows:
        return "未获取到报表数据。"
    df = pd.DataFrame(rows)
    # 数值列转数字；保留关键字段 + 报告期，去掉空列
    if "REPORT_DATE" in df.columns:
        df["REPORT_DATE"] = pd.to_datetime(df["REPORT_DATE"], errors="coerce").dt.strftime("%Y-%m-%d")
    for col in df.columns:
        if col != "REPORT_DATE" and col != "SECUCODE":
            df[col] = pd.to_numeric(df[col], errors="coerce")
    df = df.dropna(axis=1, how="all")
    return df.tail(8).to_csv(index=False)


@mcp.tool()
def get_balance_sheet(
    ticker: str,
    freq: str = "quarterly",
    curr_date: str = "",
) -> str:
    """获取 A 股资产负债表。

    Args:
        ticker: 6 位 A 股代码
        freq: "quarterly"（按报告期，默认）或 "annual"（年度）
        curr_date: 当前交易日 YYYY-MM-DD（只返回该日之前已披露的报告）

    Returns:
        含 TOTAL_ASSETS / TOTAL_LIABILITIES / TOTAL_PARENT_EQUITY / 货币资金 /
        存货 / 应收账款 / 商誉 等字段，最多 8 期。
    """
    return _safe(_statement_sheet, ticker, freq, curr_date or "", "balance")


@mcp.tool()
def get_cashflow(
    ticker: str,
    freq: str = "quarterly",
    curr_date: str = "",
) -> str:
    """获取 A 股现金流量表。

    Args:
        ticker: 6 位 A 股代码
        freq: "quarterly"（默认）或 "annual"
        curr_date: 当前交易日 YYYY-MM-DD

    Returns:
        含经营/投资/筹资活动现金流净额、现金流增加额、支付职工/税费现金等字段。
    """
    return _safe(_statement_sheet, ticker, freq, curr_date or "", "cashflow")


@mcp.tool()
def get_income_statement(
    ticker: str,
    freq: str = "quarterly",
    curr_date: str = "",
) -> str:
    """获取 A 股利润表。

    Args:
        ticker: 6 位 A 股代码
        freq: "quarterly"（默认）或 "annual"
        curr_date: 当前交易日 YYYY-MM-DD

    Returns:
        含营业总收入、营业利润、利润总额、净利润、归母净利润、扣非归母净利润、基本EPS 等。
    """
    return _safe(_statement_sheet, ticker, freq, curr_date or "", "income")


@mcp.tool()
def get_news(ticker: str, start_date: str, end_date: str) -> str:
    """获取 A 股公司新闻（东方财富源）。

    适用场景：新闻分析师 / 舆情分析师取公司相关报道。

    Args:
        ticker: 6 位 A 股代码
        start_date: 起始日期（含），YYYY-MM-DD
        end_date: 结束日期（含），YYYY-MM-DD

    Returns:
        含发布时间 / 文章来源 / 新闻标题 / 新闻内容（截断）/ 新闻链接，最多 20 条。
        新闻链接是真实可引用的 URL。
    """
    df = ak.stock_news_em(symbol=ticker)
    if df is None or df.empty:
        return "未获取到公司新闻。"
    df = df.rename(columns={"发布时间": "时间", "文章来源": "来源", "新闻标题": "标题", "新闻内容": "内容", "新闻链接": "链接"})
    if "时间" in df.columns:
        df["时间"] = pd.to_datetime(df["时间"], errors="coerce")
        if start_date:
            df = df[df["时间"] >= pd.to_datetime(start_date)]
        if end_date:
            df = df[df["时间"] <= pd.to_datetime(end_date)]
    df = df.sort_values("时间", ascending=False).head(20)
    if df.empty:
        return "区间内无新闻。"
    out = []
    for _, row in df.iterrows():
        content = str(row.get("内容", ""))
        if len(content) > 300:
            content = content[:300] + "…"
        out.append(f"- {row.get('时间')} [{row.get('来源')}] {row.get('标题')}\n  {content}\n  {row.get('链接')}")
    return "\n".join(out)


@mcp.tool()
def get_market_news(
    curr_date: str,
    look_back_days: int = 7,
    limit: int = 10,
) -> str:
    """获取 A 股市场、政策与宏观快讯（东方财富全球资讯）。

    适用场景：新闻分析师取行业政策、监管变化、宏观信号。

    Args:
        curr_date: 当前交易日，YYYY-MM-DD（取该日前 look_back_days 天内的快讯）
        look_back_days: 回看天数，默认 7
        limit: 最多返回条数，默认 10

    Returns:
        含发布时间 / 标题 / 摘要 / 链接。
    """
    df = ak.stock_info_global_em()
    if df is None or df.empty:
        return "未获取到市场快讯。"
    df = df.rename(columns={"发布时间": "时间", "新闻标题": "标题", "新闻内容": "摘要", "新闻链接": "链接"})
    if "时间" in df.columns:
        df["时间"] = pd.to_datetime(df["时间"], errors="coerce")
        cutoff = pd.to_datetime(curr_date) - pd.Timedelta(days=look_back_days)
        df = df[df["时间"] >= cutoff]
    df = df.sort_values("时间", ascending=False).head(limit)
    out = []
    for _, row in df.iterrows():
        summary = str(row.get("摘要", ""))
        if len(summary) > 200:
            summary = summary[:200] + "…"
        out.append(f"- {row.get('时间')} {row.get('标题')}\n  {summary}\n  {row.get('链接')}")
    return "\n".join(out)


@mcp.tool()
def get_company_announcements(
    ticker: str,
    start_date: str,
    end_date: str,
    category: str = "全部",
) -> str:
    """获取 A 股公司公告（东方财富公告接口）。

    适用场景：新闻分析师取业绩预告/快报、重大事项、定期报告等。

    Args:
        ticker: 6 位 A 股代码
        start_date: 起始日期（含），YYYY-MM-DD
        end_date: 结束日期（含），YYYY-MM-DD
        category: 公告分类，默认 "全部"；可选 "财务报告"、"风险提示" 等

    Returns:
        含公告日期 / 公告类型 / 公告标题 / 网址，最多 20 条。
    """
    import urllib.parse as _urlparse

    url = "https://np-anotice-stock.eastmoney.com/api/security/ann"
    params = {
        "sr": "-1",
        "page_size": "20",
        "page_index": "1",
        "ann_type": "A",
        "client_source": "web",
        "stock_list": str(ticker),
    }
    if start_date:
        params["f_node"] = "0"
        params["s_node"] = "0"
        params["begin_time"] = f"{start_date} 00:00:00"
        params["end_time"] = f"{end_date or start_date} 23:59:59"
    r = _curl_request("GET", url, params=params)
    items = (((r.json() or {}).get("data") or {}).get("list")) or []
    if not items:
        return "未获取到公司公告。"
    out = []
    for item in items[:20]:
        title = item.get("title") or item.get("art_title") or ""
        notice_date = item.get("notice_date") or item.get("eiTime") or ""
        art_code = item.get("art_code") or ""
        url_ = f"https://data.eastmoney.com/notices/detail/{ticker}/{art_code}.html" if art_code else ""
        if category and category != "全部" and category not in str(item.get("columns") or ""):
            continue
        out.append(f"- {notice_date} {title}\n  {url_}")
    return "\n".join(out) if out else "区间内无符合条件的公告。"


if __name__ == "__main__":
    mcp.run()
