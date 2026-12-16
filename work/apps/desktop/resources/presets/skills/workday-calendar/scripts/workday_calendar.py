#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
智能周历系统 - 工作日计算核心模块
版本: v2.5.0
功能：
- 法定假日区间管理、补班日管理、周末规则配置
- 年度工作日计算、周历生成
- 日程管理（CRUD + 冲突检测）
- 轮休系统（跳过法定假/不跳过法定假）
- 特殊休息系统（公休/临修）
- 所有休息类型在 day-type 判定中统一处理，数据文件分离
"""

import argparse
import json
import os
import uuid
import base64
import re
import html
import tempfile
import time
import sys
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from html.parser import HTMLParser
from typing import List, Dict, Set, Optional, Tuple
from pathlib import Path
from collections import defaultdict

VERSION = "2.6.0"

# R-12 审计锚点：数据目录字面量声明
DEFAULT_DATA_DIR_RAW = "skills/.standardization/workday-calendar/data/"
DATA_DIR = "skills/.standardization/workday-calendar/data/"

# 运行时绝对路径
SKILL_DIR = Path(__file__).resolve().parent.parent
_data_dir_abs = (SKILL_DIR.parent / ".standardization" / "workday-calendar" / "data").resolve()


# ============================================================
# 数据路径配置
# ============================================================

def get_skill_data_dir() -> Path:
    """获取skill数据目录路径"""
    return _data_dir_abs


def ensure_parent_dir(filepath: Path) -> Path:
    """确保输出文件的父目录存在，并返回原路径。"""
    filepath.parent.mkdir(parents=True, exist_ok=True)
    return filepath

def get_holiday_file(year: int = None) -> Path:
    """获取法定假日数据文件路径"""
    if year is None:
        year = datetime.now().year
    return get_skill_data_dir() / f"holiday_intervals_{year}.json"

def get_compensatory_file(year: int = None) -> Path:
    """获取补班日数据文件路径"""
    if year is None:
        year = datetime.now().year
    return get_skill_data_dir() / f"compensatory_days_{year}.json"

def get_weekend_config_file() -> Path:
    """获取周末规则配置文件路径"""
    return get_skill_data_dir() / "weekend_config.json"

def get_rotation_config_file() -> Path:
    """获取轮休配置文件路径"""
    return get_skill_data_dir() / "rotation_config.json"

def get_rotation_days_file(year: int) -> Path:
    """获取轮休日缓存文件路径"""
    return get_skill_data_dir() / f"rotation_days_{year}.json"

def get_special_rests_file() -> Path:
    """获取特殊休息（公休/临修）数据文件路径"""
    return get_skill_data_dir() / "special_rests.json"


# ============================================================
# 基础数据模型
# ============================================================

class HolidayInterval:
    """法定假日区间"""
    def __init__(self, name: str, start: str, end: str, note: str = ""):
        self.name = name
        self.start = start
        self.end = end
        self.note = note

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "start": self.start,
            "end": self.end,
            "note": self.note
        }

    @classmethod
    def from_dict(cls, data: dict) -> 'HolidayInterval':
        return cls(
            name=data.get("name", ""),
            start=data.get("start", ""),
            end=data.get("end", ""),
            note=data.get("note", "")
        )


class CompensatoryDay:
    """补班日"""
    def __init__(self, date: str, note: str = ""):
        self.date = date
        self.note = note

    def to_dict(self) -> dict:
        return {"date": self.date, "note": self.note}

    @classmethod
    def from_dict(cls, data: dict) -> 'CompensatoryDay':
        return cls(
            date=data.get("date", ""),
            note=data.get("note", "")
        )


class WeekendConfig:
    """周末规则配置 (0=周日, 1=周一, ..., 6=周六)"""
    DEFAULT_WEEKENDS = [0, 6]

    def __init__(self, weekends: List[int] = None):
        self.weekends = weekends if weekends is not None else self.DEFAULT_WEEKENDS.copy()

    def to_dict(self) -> dict:
        return {"weekends": self.weekends}

    @classmethod
    def from_dict(cls, data: dict) -> 'WeekendConfig':
        return cls(weekends=data.get("weekends", cls.DEFAULT_WEEKENDS.copy()))


class RotationConfig:
    """轮休配置

    skip_holidays 模式:
      - skip:   轮休日若落在法定假日内则跳过（法定假优先）
      - add:    轮休日正常生成，不受法定假影响（轮休在 day_type 中优先级高于假日）
    """
    def __init__(self, id: str = None, name: str = "",
                 start_date: str = "", cycle_days: int = 7,
                 work_days: int = 5, skip_holidays: bool = True,
                 enabled: bool = True):
        self.id = id or f"rot_{uuid.uuid4().hex[:6]}"
        self.name = name
        self.start_date = start_date
        self.cycle_days = cycle_days
        self.work_days = work_days
        self.rest_days = cycle_days - work_days
        self.skip_holidays = skip_holidays
        self.enabled = enabled
        now = datetime.now().isoformat()
        self.created_at = now
        self.updated_at = now

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "start_date": self.start_date,
            "cycle_days": self.cycle_days,
            "work_days": self.work_days,
            "rest_days": self.rest_days,
            "skip_holidays": self.skip_holidays,
            "enabled": self.enabled,
            "created_at": self.created_at,
            "updated_at": self.updated_at
        }

    @classmethod
    def from_dict(cls, data: dict) -> 'RotationConfig':
        obj = cls(
            id=data.get("id"),
            name=data.get("name", ""),
            start_date=data.get("start_date", ""),
            cycle_days=data.get("cycle_days", 7),
            work_days=data.get("work_days", 5),
            skip_holidays=data.get("skip_holidays", True),
            enabled=data.get("enabled", True)
        )
        obj.created_at = data.get("created_at", obj.created_at)
        obj.updated_at = data.get("updated_at", obj.updated_at)
        return obj


class SpecialRestEvent:
    """特殊休息事件（公休/临修）
    
    支持两种格式:
      - 单日: date 字段
      - 区间: start_date + end_date 字段
    """
    def __init__(self, id: str = None, type: str = "公休",
                 date: str = None, start_date: str = None, end_date: str = None,
                 reason: str = ""):
        self.id = id or f"sr_{uuid.uuid4().hex[:6]}"
        if type not in ("公休", "临修"):
            type = "公休"
        self.type = type
        self.date = date if date else None       # 单日
        self.start_date = start_date if start_date else None  # 区间开始
        self.end_date = end_date if end_date else None        # 区间结束
        self.reason = reason
        now = datetime.now().isoformat()
        self.created_at = now
        self.updated_at = now

    def get_all_dates(self) -> Set[str]:
        """展开该特殊休息包含的所有日期"""
        result = set()
        if self.date:
            result.add(self.date)
        elif self.start_date and self.end_date:
            start = parse_date(self.start_date)
            end = parse_date(self.end_date)
            if start and end:
                current = start
                while current <= end:
                    result.add(format_date(current))
                    current += timedelta(days=1)
        return result

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "type": self.type,
            "date": self.date,
            "start_date": self.start_date,
            "end_date": self.end_date,
            "reason": self.reason,
            "created_at": self.created_at,
            "updated_at": self.updated_at
        }

    @classmethod
    def from_dict(cls, data: dict) -> 'SpecialRestEvent':
        obj = cls(
            id=data.get("id"),
            type=data.get("type", "公休"),
            date=data.get("date"),
            start_date=data.get("start_date"),
            end_date=data.get("end_date"),
            reason=data.get("reason", "")
        )
        obj.created_at = data.get("created_at", obj.created_at)
        obj.updated_at = data.get("updated_at", obj.updated_at)
        return obj


# ============================================================
# 排班规则模型（B 层 — 工作日时段规则）
# ============================================================

class WorkSlot:
    """单个时段定义，支持多个岗位/人员"""
    def __init__(self, start="08:00", end="12:00", label="工作", is_work=True,
                 color="#3498db", persons="", position="", assignments=None):
        self.start = start
        self.end = end
        self.label = label        # 班次名称
        self.is_work = is_work
        self.color = color
        # assignments: [{"position": "收银台", "persons": "张三,李四"}, ...]
        if assignments is not None:
            self.assignments = assignments
        else:
            self.assignments = []
            if position or persons:
                self.assignments.append({"position": position, "persons": persons})

    @property
    def positions_display(self) -> str:
        """显示用：岗位 | 人员 的列表"""
        if not self.assignments:
            return ""
        return " | ".join(
            (a.get("position", "") + (" " + a.get("persons", "") if a.get("persons") else "")).strip()
            for a in self.assignments
        )

    def to_dict(self):
        d = {"start": self.start, "end": self.end, "label": self.label,
             "is_work": self.is_work, "color": self.color}
        if self.assignments:
            d["assignments"] = self.assignments
        return d

    @classmethod
    def from_dict(cls, d):
        assignments = d.get("assignments")
        if assignments:
            return cls(d.get("start"), d.get("end"), d.get("label"),
                       d.get("is_work", True), d.get("color", "#3498db"),
                       assignments=assignments)
        # 旧格式兼容
        return cls(d.get("start"), d.get("end"), d.get("label"),
                   d.get("is_work", True), d.get("color", "#3498db"),
                   d.get("persons", ""), d.get("position", ""))


SCHEDULING_RULES_FILE = "scheduling_rules.json"


def get_scheduling_rules_file() -> Path:
    return get_skill_data_dir() / SCHEDULING_RULES_FILE


def save_scheduling_rules(rules: dict) -> str:
    """保存排班规则 { weekday: [WorkSlot, ...] }"""
    data = {
        "rules": {str(k): [s.to_dict() for s in v] for k, v in rules.items()},
        "updated_at": datetime.now().isoformat()
    }
    fp = ensure_parent_dir(get_scheduling_rules_file())
    with open(fp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(fp)


def load_scheduling_rules() -> dict:
    """加载排班规则，返回 { int_weekday: [WorkSlot, ...] }"""
    fp = get_scheduling_rules_file()
    if not fp.exists():
        return {}
    with open(fp, 'r', encoding='utf-8') as f:
        data = json.load(f)
    raw = data.get("rules", {})
    return {int(k): [WorkSlot.from_dict(s) for s in v] for k, v in raw.items()}


DEFAULT_SCHEDULING = {
    0: [WorkSlot("00:00","08:30","休息",False,"#95a5a6"),
        WorkSlot("08:30","11:30","上午班",True,"#3498db"),
        WorkSlot("11:30","13:30","午休",False,"#95a5a6"),
        WorkSlot("13:30","17:30","下午班",True,"#3498db"),
        WorkSlot("17:30","23:59","休息",False,"#95a5a6")],
    1: None, 2: None, 3: None, 4: None,  # 复用周一(0)
    5: [WorkSlot("00:00","23:59","周末休息",False,"#95a5a6")],
    6: [WorkSlot("00:00","23:59","周末休息",False,"#95a5a6")],
}


def get_slots_for_weekday(weekday: int, rules: dict = None) -> List[WorkSlot]:
    """获取某天的排班时段（复制周一规则到二~五）"""
    if rules is None:
        rules = load_scheduling_rules()
    if weekday in rules and rules[weekday] is not None:
        return rules[weekday]
    if rules.get(0) and weekday in (1,2,3,4):
        return rules[0]
    # fallback
    defs = DEFAULT_SCHEDULING.get(weekday, [])
    return defs if defs is not None else DEFAULT_SCHEDULING.get(0, [])


def get_slot_color_for_time(weekday: int, time_str: str, rules: dict = None) -> str:
    """返回给定时间点所属时段的颜色"""
    slots = get_slots_for_weekday(weekday, rules)
    for s in slots:
        if s.start <= time_str < s.end:
            return s.color
    return "#95a5a6"


# ============================================================
# 定时任务（自动化）配置
# ============================================================

AUTO_CONFIG_FILE = "automation_config.json"


def get_auto_config_file() -> Path:
    return get_skill_data_dir() / AUTO_CONFIG_FILE


def load_auto_configs() -> list:
    """加载自动化规则列表"""
    fp = get_auto_config_file()
    if not fp.exists():
        return []
    with open(fp, 'r', encoding='utf-8') as f:
        data = json.load(f)
    return data.get("rules", [])


def save_auto_configs(rules: list) -> str:
    data = {"rules": rules, "updated_at": datetime.now().isoformat()}
    fp = ensure_parent_dir(get_auto_config_file())
    with open(fp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(fp)


def add_auto_rule(name: str, hour: int, minute: int, days_ahead: int = 3,
                  show_shifts: bool = True, show_schedule: bool = True,
                  weekdays: list = None, active: bool = True) -> tuple:
    """添加自动化规则"""
    if not (0 <= hour <= 23) or not (0 <= minute <= 59):
        return None, "时间格式错误"
    if days_ahead < 1 or days_ahead > 30:
        return None, "天数应在 1-30 之间"
    rules = load_auto_configs()
    rule = {
        "id": f"auto_{uuid.uuid4().hex[:6]}",
        "name": name,
        "hour": hour,
        "minute": minute,
        "days_ahead": days_ahead,
        "show_shifts": show_shifts,
        "show_schedule": show_schedule,
        "weekdays": weekdays,  # None=每天, [0-6]=仅这些天
        "active": active
    }
    rules.append(rule)
    save_auto_configs(rules)
    return rule, f"自动化规则已添加: {name}"


def delete_auto_rule(rule_id: str) -> str:
    rules = load_auto_configs()
    for i, r in enumerate(rules):
        if r["id"] == rule_id:
            rules.pop(i)
            save_auto_configs(rules)
            return f"已删除: {r['name']}"
    return "未找到该规则"


def list_auto_rules() -> str:
    rules = load_auto_configs()
    if not rules:
        return "暂无自动化规则"
    lines = ["自动化规则:"]
    lines.append("-" * 60)
    wd_names = ["周一","周二","周三","周四","周五","周六","周日"]
    for r in rules:
        status = "启用" if r.get("active", True) else "停用"
        wd_str = "每天" if r.get("weekdays") is None else "、".join(wd_names[i] for i in r["weekdays"])
        content = []
        if r.get("show_shifts"): content.append("排班")
        if r.get("show_schedule"): content.append("日程")
        lines.append(f"  [{r['id']}] {r['name']} ({status})")
        lines.append(f"      触发: {wd_str} {r['hour']:02d}:{r['minute']:02d} | 显示: {r['days_ahead']}天 {'+'.join(content)}")
    return "\n".join(lines)


def check_automations() -> str:
    """
    检查是否有到时的自动化规则。
    匹配条件：当前时间的hour+minute + (weekdays=None 或 当前周几在列表内)
    返回 markdown 格式的日程表，无匹配时返回空字符串
    """
    rules = load_auto_configs()
    now = datetime.now()
    current_hour = now.hour
    current_minute = now.minute
    current_weekday = now.weekday()

    matched = []
    for r in rules:
        if not r.get("active", True):
            continue
        if r["hour"] != current_hour or r["minute"] != current_minute:
            continue
        wds = r.get("weekdays")
        if wds is not None and current_weekday not in wds:
            continue
        matched.append(r)

    if not matched:
        return ""

    results = []
    for r in matched:
        days = r["days_ahead"]
        show_shifts = r.get("show_shifts", True)
        show_schedule = r.get("show_schedule", True)
        title = r["name"]
        md = generate_schedule_markdown(days, show_shifts, show_schedule, title)
        results.append(md)

    return "\n\n---\n\n".join(results)


def generate_schedule_markdown(days: int = 3, show_shifts: bool = True,
                                show_schedule: bool = True, title: str = "日程预览") -> str:
    """生成 markdown 日程表"""
    today = datetime.now().strftime("%Y-%m-%d")
    weekday_names = ["周一","周二","周三","周四","周五","周六","周日"]

    lines = [f"## {title}", ""]

    # 加载排班数据
    if show_shifts:
        lines.append("### 排班时段")
        lines.append("")
        lines.append("| 日期 | 星期 | 时段 | 班次 |")
        lines.append("|------|------|------|------|")

    scheduling_rules = load_scheduling_rules() if show_shifts else None
    schedule_events = load_schedule_events()[0] if show_schedule else []

    # 生成每天数据
    start = parse_date(today)
    for i in range(days):
        current = start + timedelta(days=i)
        date_str = format_date(current)
        wd = current.weekday()
        wd_name = weekday_names[wd]

        if show_shifts:
            slots = get_slots_for_weekday(wd, scheduling_rules)
            if i == 0:
                first_row = True
                for s in slots:
                    label = f"{s.label}{' (' + s.positions_display + ')' if s.positions_display else ''}"
                    if first_row:
                        lines.append(f"| {date_str} | {wd_name} | {s.start}-{s.end} | {label} |")
                        first_row = False
                    else:
                        lines.append(f"| | | {s.start}-{s.end} | {label} |")
            else:
                first_row = True
                for s in slots:
                    label = f"{s.label}{' (' + s.positions_display + ')' if s.positions_display else ''}"
                    if first_row:
                        lines.append(f"| {date_str} | {wd_name} | {s.start}-{s.end} | {label} |")
                        first_row = False
                    else:
                        lines.append(f"| | | {s.start}-{s.end} | {label} |")

        if show_schedule:
            if show_shifts:
                lines.append("")
            lines.append(f"### {date_str} ({wd_name}) — 个人日程")
            lines.append("")
            day_events = [e for e in schedule_events if e.date == date_str and e.status != "cancelled"]
            day_events.sort(key=lambda x: x.start_time)
            if not day_events:
                lines.append("_无安排_")
            else:
                lines.append("| 时间 | 标题 | 描述 | 状态 |")
                lines.append("|------|------|------|------|")
                for e in day_events:
                    status_map = {"pending": "待完成", "completed": "已完成", "cancelled": "已取消", "missed": "已错过"}
                    st = status_map.get(e.status, e.status)
                    desc = e.description if e.description else "-"
                    lines.append(f"| {e.start_time}-{e.end_time} | {e.title} | {desc} | {st} |")
            lines.append("")

    return "\n".join(lines)

def get_config_file() -> Path:
    """获取配置文件路径"""
    return get_skill_data_dir() / "config.json"


DEFAULT_CONFIG = {
    "use_scheduling_as_base": False,
    "auto_mark_missed_as_completed": False,
    "description": "日历底板: False=法定假日+补班+周末，并叠加轮休；True=法定假日+补班+启用的轮休取代普通周末"
}


def load_config() -> dict:
    """加载配置，缺失字段用默认值补齐"""
    filepath = get_config_file()
    cfg = dict(DEFAULT_CONFIG)
    if filepath.exists():
        with open(filepath, 'r', encoding='utf-8') as f:
            stored = json.load(f)
        cfg.update(stored)
    return cfg


def save_config(cfg: dict) -> str:
    """保存配置"""
    filepath = ensure_parent_dir(get_config_file())
    data = {**cfg, "updated_at": datetime.now().isoformat()}
    with open(filepath, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(filepath)


# ============================================================
# 日程管理模型
# ============================================================

class ScheduleEvent:
    """日程事件"""
    def __init__(
        self,
        id: str = None,
        title: str = "",
        date: str = "",
        start_time: str = "09:00",
        end_time: str = "10:00",
        description: str = "",
        category: str = "工作",
        status: str = "pending",
        created_at: str = None,
        updated_at: str = None
    ):
        self.id = id or str(uuid.uuid4())[:8]
        self.title = title
        self.date = date
        self.start_time = start_time
        self.end_time = end_time
        self.description = description
        self.category = category
        if status not in ("pending", "completed", "cancelled", "missed"):
            status = "pending"
        self.status = status
        now = datetime.now().isoformat()
        self.created_at = created_at or now
        self.updated_at = updated_at or now

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "title": self.title,
            "date": self.date,
            "start_time": self.start_time,
            "end_time": self.end_time,
            "description": self.description,
            "category": self.category,
            "status": self.status,
            "created_at": self.created_at,
            "updated_at": self.updated_at
        }

    @classmethod
    def from_dict(cls, data: dict) -> 'ScheduleEvent':
        return cls(
            id=data.get("id"),
            title=data.get("title", ""),
            date=data.get("date", ""),
            start_time=data.get("start_time", "09:00"),
            end_time=data.get("end_time", "10:00"),
            description=data.get("description", ""),
            category=data.get("category", "工作"),
            status=data.get("status", "pending"),
            created_at=data.get("created_at"),
            updated_at=data.get("updated_at")
        )

    def overlaps(self, other_start: str, other_end: str) -> bool:
        """检查是否与指定时间段重叠"""
        return not (self.end_time <= other_start or self.start_time >= other_end)


# ============================================================
# 基础数据持久化
# ============================================================

def save_holiday_intervals(
    year: int,
    intervals: List[HolidayInterval],
    source: dict = None
) -> str:
    data = {
        "year": year,
        "intervals": [i.to_dict() for i in intervals],
        "updated_at": datetime.now().isoformat()
    }
    if source:
        data["source"] = source
    filepath = ensure_parent_dir(get_holiday_file(year))
    with open(filepath, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(filepath)


def load_holiday_intervals(year: int) -> Tuple[List[HolidayInterval], dict]:
    filepath = get_holiday_file(year)
    if not filepath.exists():
        return [], {"year": year, "intervals": [], "updated_at": None}
    with open(filepath, 'r', encoding='utf-8') as f:
        data = json.load(f)
    intervals = [HolidayInterval.from_dict(i) for i in data.get("intervals", [])]
    metadata = {
        "year": data.get("year"),
        "updated_at": data.get("updated_at"),
        "source": data.get("source")
    }
    return intervals, metadata


def save_compensatory_days(year: int, days: List[CompensatoryDay]) -> str:
    data = {
        "year": year,
        "days": [d.to_dict() for d in days],
        "updated_at": datetime.now().isoformat()
    }
    filepath = ensure_parent_dir(get_compensatory_file(year))
    with open(filepath, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(filepath)


def load_compensatory_days(year: int) -> Tuple[List[CompensatoryDay], dict]:
    filepath = get_compensatory_file(year)
    if not filepath.exists():
        return [], {"year": year, "days": [], "updated_at": None}
    with open(filepath, 'r', encoding='utf-8') as f:
        data = json.load(f)
    days = [CompensatoryDay.from_dict(d) for d in data.get("days", [])]
    metadata = {"year": data.get("year"), "updated_at": data.get("updated_at")}
    return days, metadata


def save_weekend_config(config: WeekendConfig) -> str:
    filepath = ensure_parent_dir(get_weekend_config_file())
    data = {**config.to_dict(), "updated_at": datetime.now().isoformat()}
    with open(filepath, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(filepath)


def load_weekend_config() -> WeekendConfig:
    filepath = get_weekend_config_file()
    if not filepath.exists():
        return WeekendConfig()
    with open(filepath, 'r', encoding='utf-8') as f:
        data = json.load(f)
    return WeekendConfig.from_dict(data)


# ============================================================
# 轮休持久化
# ============================================================

def save_rotation_configs(configs: List[RotationConfig]) -> str:
    """保存轮休配置"""
    data = {
        "configs": [c.to_dict() for c in configs],
        "updated_at": datetime.now().isoformat()
    }
    filepath = ensure_parent_dir(get_rotation_config_file())
    with open(filepath, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(filepath)


def load_rotation_configs() -> Tuple[List[RotationConfig], dict]:
    """加载轮休配置，返回 (列表, 元数据)"""
    filepath = get_rotation_config_file()
    if not filepath.exists():
        return [], {"configs": [], "updated_at": None}
    with open(filepath, 'r', encoding='utf-8') as f:
        data = json.load(f)
    configs = [RotationConfig.from_dict(c) for c in data.get("configs", [])]
    metadata = {"updated_at": data.get("updated_at")}
    return configs, metadata


def save_rotation_days(year: int, skip_set: Set[str], noskip_set: Set[str]) -> str:
    """缓存轮休日计算结果"""
    data = {
        "year": year,
        "skip_mode_days": sorted(skip_set),
        "noskip_mode_days": sorted(noskip_set),
        "generated_at": datetime.now().isoformat()
    }
    filepath = ensure_parent_dir(get_rotation_days_file(year))
    with open(filepath, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(filepath)


def load_rotation_days(year: int) -> Tuple[Set[str], Set[str], dict]:
    """加载轮休日缓存，返回 (skip_days, noskip_days, 元数据)"""
    filepath = get_rotation_days_file(year)
    if not filepath.exists():
        return set(), set(), {"year": year, "generated_at": None}
    with open(filepath, 'r', encoding='utf-8') as f:
        data = json.load(f)
    skip_set = set(data.get("skip_mode_days", []))
    noskip_set = set(data.get("noskip_mode_days", []))
    metadata = {"year": data.get("year"), "generated_at": data.get("generated_at")}
    return skip_set, noskip_set, metadata


# ============================================================
# 特殊休息持久化
# ============================================================

def save_special_rests(rests: List[SpecialRestEvent]) -> str:
    """保存特殊休息数据"""
    data = {
        "rests": [r.to_dict() for r in rests],
        "updated_at": datetime.now().isoformat()
    }
    filepath = ensure_parent_dir(get_special_rests_file())
    with open(filepath, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(filepath)


def load_special_rests() -> Tuple[List[SpecialRestEvent], dict]:
    """加载特殊休息数据"""
    filepath = get_special_rests_file()
    if not filepath.exists():
        return [], {"rests": [], "updated_at": None}
    with open(filepath, 'r', encoding='utf-8') as f:
        data = json.load(f)
    rests = [SpecialRestEvent.from_dict(r) for r in data.get("rests", [])]
    metadata = {"updated_at": data.get("updated_at")}
    return rests, metadata


# ============================================================
# 日程数据持久化
# ============================================================

def get_schedule_file() -> Path:
    return get_skill_data_dir() / "schedule_events.json"


def _chunk_base64(data: str, width: int = 64) -> str:
    return "\n".join(data[i:i+width] for i in range(0, len(data), width))


def _create_backup_bat() -> str:
    """创建日程数据的 .bat 容灾备份文件（最多9个，循环覆盖）"""
    schedule_file = get_schedule_file()
    if not schedule_file.exists():
        return None

    backup_dir = get_skill_data_dir() / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)

    with open(schedule_file, 'r', encoding='utf-8') as f:
        json_data = f.read()

    encoded = base64.b64encode(json_data.encode('utf-8')).decode('ascii')

    index_file = backup_dir / "_backup_index.txt"
    current_index = 1
    if index_file.exists():
        with open(index_file, 'r', encoding='utf-8') as f:
            try:
                current_index = int(f.read().strip())
            except (ValueError, TypeError):
                current_index = 1

    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    event_count = len(json.loads(json_data).get("events", []))

    bat_content = f"""@echo off
chcp 65001 >nul
echo ============================================
echo   workday-calendar 容灾恢复
echo   备份编号: {current_index:02d}
echo   备份时间: {timestamp}
echo   包含日程: {event_count} 条
echo ============================================
echo.
echo 正在恢复日程数据...
certutil -decode "%~f0" "%TEMP%\\wc_restore.json" >nul 2>&1
if %errorlevel% neq 0 (
    echo [错误] 数据解码失败！
    pause
    exit /b 1
)
move /Y "%TEMP%\\wc_restore.json" "%~dp0..\\schedule_events.json" >nul 2>&1
if %errorlevel% neq 0 (
    echo [错误] 文件写入失败！请检查目录权限。
    pause
    exit /b 1
)
echo.
echo [成功] 日程数据已从备份 {current_index:02d} 恢复！
echo 备份时间: {timestamp}
echo 包含日程: {event_count} 条
echo.
echo 按任意键退出...
pause >nul
exit /b 0
-----BEGIN CERTIFICATE-----
{_chunk_base64(encoded)}
-----END CERTIFICATE-----
"""

    bat_path = backup_dir / f"schedule_backup_{current_index:02d}.bat"
    with open(bat_path, 'w', encoding='utf-8') as f:
        f.write(bat_content)

    next_index = current_index + 1
    if next_index > 9:
        next_index = 1
    with open(index_file, 'w', encoding='utf-8') as f:
        f.write(str(next_index))

    return str(bat_path)


def save_schedule_events(events: List[ScheduleEvent]) -> str:
    data = {
        "events": [e.to_dict() for e in events],
        "updated_at": datetime.now().isoformat()
    }
    filepath = ensure_parent_dir(get_schedule_file())
    with open(filepath, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return str(filepath)


def auto_update_event_statuses(events: List[ScheduleEvent]) -> bool:
    """
    自动更新日程状态：
    - pending 且已过结束时间 → 根据 config 标记 missed 或 completed
    - missed 且 config 改为完成 → 重新标记为 completed
    返回是否有变更
    """
    cfg = load_config()
    mark_as_completed = cfg.get("auto_mark_missed_as_completed", False)

    now = datetime.now()
    changed = False
    for e in events:
        dt = parse_date(e.date)
        if not dt:
            continue
        try:
            end_h, end_m = e.end_time.split(":")
            event_end = dt.replace(hour=int(end_h), minute=int(end_m))
        except (ValueError, AttributeError):
            continue
        if event_end >= now:
            continue

        # pending → missed/completed
        if e.status == "pending":
            e.status = "completed" if mark_as_completed else "missed"
            e.updated_at = now.isoformat()
            changed = True
        # missed → completed (配置变更后重评)
        elif e.status == "missed" and mark_as_completed:
            e.status = "completed"
            e.updated_at = now.isoformat()
            changed = True

    return changed


def load_schedule_events() -> Tuple[List[ScheduleEvent], dict]:
    filepath = get_schedule_file()
    if not filepath.exists():
        return [], {"events": [], "updated_at": None}
    with open(filepath, 'r', encoding='utf-8') as f:
        data = json.load(f)
    events = [ScheduleEvent.from_dict(e) for e in data.get("events", [])]
    metadata = {"updated_at": data.get("updated_at")}
    if auto_update_event_statuses(events):
        save_schedule_events(events)
    return events, metadata


# ============================================================
# 工具函数
# ============================================================

def parse_date(date_str: str) -> Optional[datetime]:
    if not date_str:
        return None
    try:
        return datetime.strptime(date_str, "%Y-%m-%d")
    except ValueError:
        return None


def format_date(d: datetime) -> str:
    return d.strftime("%Y-%m-%d")


def time_diff_minutes(time1: str, time2: str) -> int:
    t1 = datetime.strptime(time1, "%H:%M")
    t2 = datetime.strptime(time2, "%H:%M")
    return int((t2 - t1).total_seconds() / 60)


def get_all_dates_of_year(year: int) -> List[datetime]:
    dates = []
    start = datetime(year, 1, 1)
    end = datetime(year, 12, 31)
    current = start
    while current <= end:
        dates.append(current)
        current += timedelta(days=1)
    return dates


def get_week_number(date: datetime) -> int:
    """获取ISO周数"""
    return date.isocalendar()[1]


def config_weekends_to_python(config_weekends: List[int]) -> Set[int]:
    """
    将 WeekendConfig 的周末约定转为 Python datetime.weekday() 值。

    WeekendConfig 约定: 0=周日, 1=周一, ..., 6=周六
    Python weekday():   0=周一, 1=周二, ..., 6=周日

    转换: python_wd = (config_w + 6) % 7
    """
    return set((w + 6) % 7 for w in config_weekends)


# ============================================================
# 核心计算：集合生成
# ============================================================

def generate_holiday_set(intervals: List[HolidayInterval]) -> Set[str]:
    """根据节假日区间生成日期集合"""
    holiday_set = set()
    for interval in intervals:
        start = parse_date(interval.start)
        end = parse_date(interval.end)
        if not start or not end:
            continue
        current = start
        while current <= end:
            holiday_set.add(format_date(current))
            current += timedelta(days=1)
    return holiday_set


def generate_compensatory_set(days: List[CompensatoryDay]) -> Set[str]:
    """生成补班日集合"""
    return set(d.date for d in days if d.date)


def generate_rotation_days_for_config(
    config: RotationConfig, year: int, holidays_set: Set[str]
) -> Set[str]:
    """为单个轮休配置生成指定年份的轮休日集合

    轮休模式:
      - skip: 轮休日若落在法定假日内则跳过
      - add:  轮休日正常生成
    """
    start_dt = parse_date(config.start_date)
    if not start_dt:
        return set()

    year_start = datetime(year, 1, 1)
    year_end = datetime(year, 12, 31)

    # 轮休从 start_date 开始，或从年初开始（如果 start_date 早于年初）
    current = max(start_dt, year_start)
    end = year_end

    rest_days_per_cycle = config.cycle_days - config.work_days
    if rest_days_per_cycle <= 0:
        return set()

    result = set()

    while current <= end:
        # 当前周期内的休息日 = 周期最后 rest_days_per_cycle 天
        # 周期内工作日索引: [0, work_days)
        # 周期内休息日索引: [work_days, cycle_days)
        cycle_rest_start = current
        # 找到这个周期的起点
        day_diff = (current - start_dt).days
        pos_in_cycle = day_diff % config.cycle_days

        # 回退到周期起点
        cycle_start = current - timedelta(days=pos_in_cycle)

        for i in range(config.work_days, config.cycle_days):
            rest_day = cycle_start + timedelta(days=i)
            if rest_day > end:
                break
            if rest_day < year_start:
                continue
            rest_date_str = format_date(rest_day)

            if config.skip_holidays and rest_date_str in holidays_set:
                continue  # skip 模式：节假日不生成轮休

            result.add(rest_date_str)

        # 前进到下一个周期起点
        current = cycle_start + timedelta(days=config.cycle_days)

    return result


def generate_all_rotation_days(
    year: int, configs: List[RotationConfig], holidays_set: Set[str]
) -> Tuple[Set[str], Set[str]]:
    """
    生成所有启用轮休配置的轮休日集合。
    返回: (skip_days, noskip_days)
    """
    skip_all = set()
    noskip_all = set()

    for config in configs:
        if not config.enabled:
            continue
        days = generate_rotation_days_for_config(config, year, holidays_set)
        if config.skip_holidays:
            skip_all |= days
        else:
            noskip_all |= days

    # skip 模式生成的轮休日不应出现在 noskip 集合中（避免同一天类型冲突）
    noskip_all -= skip_all

    return skip_all, noskip_all


def get_effective_weekend_set(
    weekend_config: WeekendConfig,
    rotation_configs: List[RotationConfig]
) -> Tuple[Set[int], bool]:
    """返回实际周末集合，以及轮休是否已取代普通周末。"""
    cfg = load_config()
    has_enabled_rotation = any(config.enabled for config in rotation_configs)
    rotation_is_base = bool(cfg.get("use_scheduling_as_base") and has_enabled_rotation)
    if rotation_is_base:
        return set(), True
    return config_weekends_to_python(weekend_config.weekends), False


def get_special_rest_dates(rests: List[SpecialRestEvent]) -> Tuple[Set[str], Set[str]]:
    """展开特殊休息的日期集合

    返回: (公休_dates, 临修_dates)
    """
    gongxiu = set()
    linxiu = set()
    for r in rests:
        dates = r.get_all_dates()
        if r.type == "公休":
            gongxiu |= dates
        elif r.type == "临修":
            linxiu |= dates
    return gongxiu, linxiu


# ============================================================
# 核心判定函数（统一 day-type 系统）
# ============================================================
#
# Day-type 优先级（高 → 低）:
#   1. 补班 → "补班" (work)
#   2. 临修 → "临修" (rest)
#   3. 公休 → "公休" (rest)
#   4. 轮休 → "轮休" (rest)
#   5. 法定假日 → "假日" (rest)
#   6. 周末 → "周末" (rest)
#   7. 其他 → "工作" (work)
#
# 此优先级确保：具体指派（临修/公休）> 轮休配置 > 法定假日 > 周末

def is_workday(
    date: datetime,
    holidays_set: Set[str],
    compensatory_set: Set[str],
    weekend_set: Set[int],
    gongxiu_set: Set[str] = None,
    linxiu_set: Set[str] = None,
    rotation_skip_set: Set[str] = None,
    rotation_noskip_set: Set[str] = None
) -> bool:
    """
    判断某天是否为工作日
    优先级: 补班 > 临修/公休 > 轮休 > 法定假日 > 周末
    """
    date_str = format_date(date)

    # 補班日 -> 工作
    if date_str in compensatory_set:
        return True

    # 臨修/公休/轮休 -> 休息
    if linxiu_set and date_str in linxiu_set:
        return False
    if gongxiu_set and date_str in gongxiu_set:
        return False
    if rotation_noskip_set and date_str in rotation_noskip_set:
        return False
    if rotation_skip_set and date_str in rotation_skip_set:
        return False

    # 法定节假日 -> 休息
    if date_str in holidays_set:
        return False

    # 周末 -> 休息
    if date.weekday() in weekend_set:
        return False

    return True


def get_day_type(
    date: datetime,
    holidays_set: Set[str],
    compensatory_set: Set[str],
    weekend_set: Set[int],
    gongxiu_set: Set[str] = None,
    linxiu_set: Set[str] = None,
    rotation_skip_set: Set[str] = None,
    rotation_noskip_set: Set[str] = None,
    holiday_names: Dict[str, str] = None
) -> str:
    """
    获取日期类型显示名称
    优先级: 补班 > 临修 > 公休 > 轮休 > 假日 > 周末 > 工作
    """
    date_str = format_date(date)
    weekday = date.weekday()

    if date_str in compensatory_set:
        return "补班"
    if linxiu_set and date_str in linxiu_set:
        return "临修"
    if gongxiu_set and date_str in gongxiu_set:
        return "公休"
    if rotation_noskip_set and date_str in rotation_noskip_set:
        return "轮休"
    if rotation_skip_set and date_str in rotation_skip_set:
        return "轮休"
    if date_str in holidays_set:
        return "假日"
    if weekday in weekend_set:
        return "周末"
    return "工作"


# ============================================================
# 年度统计与周历生成
# ============================================================

def calculate_total_workdays(
    year: int,
    holiday_intervals: List[HolidayInterval] = None,
    compensatory_days: List[CompensatoryDay] = None,
    weekend_config: WeekendConfig = None,
    rotation_configs: List[RotationConfig] = None,
    special_rests: List[SpecialRestEvent] = None
) -> Dict:
    """计算年度总工日，包含所有休息类型"""
    # 加载基础数据
    if holiday_intervals is None:
        holiday_intervals, _ = load_holiday_intervals(year)
    if compensatory_days is None:
        compensatory_days, _ = load_compensatory_days(year)
    if weekend_config is None:
        weekend_config = load_weekend_config()

    holidays_set = generate_holiday_set(holiday_intervals)
    compensatory_set = generate_compensatory_set(compensatory_days)
    # 加载轮休配置
    if rotation_configs is None:
        rotation_configs, _ = load_rotation_configs()
    weekend_set, rotation_is_base = get_effective_weekend_set(
        weekend_config, rotation_configs
    )
    rotation_skip, rotation_noskip = generate_all_rotation_days(year, rotation_configs, holidays_set)

    # 加载特殊休息
    if special_rests is None:
        special_rests, _ = load_special_rests()
    gongxiu_set, linxiu_set = get_special_rest_dates(special_rests)

    dates = get_all_dates_of_year(year)
    workdays = sum(
        1 for d in dates
        if is_workday(d, holidays_set, compensatory_set, weekend_set,
                     gongxiu_set, linxiu_set, rotation_skip, rotation_noskip)
    )
    holidays = len(dates) - workdays

    return {
        "year": year,
        "total_workdays": workdays,
        "total_holidays": holidays,
        "total_days": len(dates),
        "holiday_count": len(holidays_set),
        "compensatory_count": len(compensatory_set),
        "rotation_count": len(rotation_skip | rotation_noskip),
        "gongxiu_count": len(gongxiu_set),
        "linxiu_count": len(linxiu_set),
        "weekend_config": weekend_config.weekends,
        "effective_weekends": sorted(weekend_set),
        "base_type": "scheduling" if rotation_is_base else "holiday"
    }


def generate_weekly_calendar(
    year: int,
    holiday_intervals: List[HolidayInterval] = None,
    compensatory_days: List[CompensatoryDay] = None,
    weekend_config: WeekendConfig = None,
    rotation_configs: List[RotationConfig] = None,
    special_rests: List[SpecialRestEvent] = None,
    include_empty_days: bool = True
) -> List[Dict]:
    """生成年度周历"""
    weekday_names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]

    # 加载基础数据
    if holiday_intervals is None:
        holiday_intervals, _ = load_holiday_intervals(year)
    if compensatory_days is None:
        compensatory_days, _ = load_compensatory_days(year)
    if weekend_config is None:
        weekend_config = load_weekend_config()

    holidays_set = generate_holiday_set(holiday_intervals)
    compensatory_set = generate_compensatory_set(compensatory_days)
    # 加载轮休配置
    if rotation_configs is None:
        rotation_configs, _ = load_rotation_configs()
    weekend_set, _ = get_effective_weekend_set(weekend_config, rotation_configs)
    rotation_skip, rotation_noskip = generate_all_rotation_days(year, rotation_configs, holidays_set)

    # 加载特殊休息
    if special_rests is None:
        special_rests, _ = load_special_rests()
    gongxiu_set, linxiu_set = get_special_rest_dates(special_rests)

    # 构建节假日名称映射
    holiday_names_map = {}
    for interval in holiday_intervals:
        start = parse_date(interval.start)
        end = parse_date(interval.end)
        if not start or not end:
            continue
        current = start
        while current <= end:
            holiday_names_map[format_date(current)] = interval.name
            current += timedelta(days=1)

    dates = get_all_dates_of_year(year)

    # 按周分组
    weeks = []
    current_week = []
    first_weekday = dates[0].weekday()

    for _ in range(first_weekday):
        if include_empty_days:
            current_week.append(None)
        else:
            continue

    for date in dates:
        current_week.append(date)
        if date.weekday() == 6:
            weeks.append(current_week)
            current_week = []

    if current_week:
        while include_empty_days and len(current_week) < 7:
            current_week.append(None)
        if current_week:
            weeks.append(current_week)

    # 生成周数据
    calendar = []
    for week in weeks:
        real_days = [d for d in week if d is not None]
        if not real_days:
            continue

        week_info = {
            "week_number": get_week_number(real_days[0]),
            "week_start": format_date(real_days[0]),
            "week_end": format_date(real_days[-1]),
            "days": [],
            "week_workdays": 0,
            "week_holidays": 0
        }

        for day in week:
            if day is None:
                week_info["days"].append({
                    "date": None, "weekday": None, "weekday_name": None,
                    "day_type": "空", "is_workday": None,
                    "holiday_name": None, "month": None, "day": None
                })
                continue

            date_str = format_date(day)
            weekday = day.weekday()
            day_type = get_day_type(
                day, holidays_set, compensatory_set, weekend_set,
                gongxiu_set, linxiu_set, rotation_skip, rotation_noskip,
                holiday_names_map
            )
            is_work = is_workday(
                day, holidays_set, compensatory_set, weekend_set,
                gongxiu_set, linxiu_set, rotation_skip, rotation_noskip
            )

            if is_work:
                week_info["week_workdays"] += 1
            else:
                week_info["week_holidays"] += 1

            week_info["days"].append({
                "date": date_str,
                "weekday": weekday,
                "weekday_name": weekday_names[weekday],
                "day_type": day_type,
                "is_workday": is_work,
                "holiday_name": holiday_names_map.get(date_str, ""),
                "month": day.month,
                "day": day.day
            })

        calendar.append(week_info)

    return calendar


def filter_weekly_calendar(
    calendar: List[Dict],
    date_from: str,
    date_to: str
) -> List[Dict]:
    """筛出与日期区间相交的完整周（周一至周日）。"""
    start = parse_date(date_from)
    end = parse_date(date_to)
    if not start or not end or start > end:
        raise ValueError("日期范围无效，应为 YYYY-MM-DD 且起始日期不晚于结束日期")

    result = []
    for week in calendar:
        real_dates = [
            parse_date(day.get("date"))
            for day in week.get("days", [])
            if day.get("date")
        ]
        if any(start <= day <= end for day in real_dates if day):
            result.append(week)
    return result


def generate_calendar_range(
    year: int,
    date_from: str,
    date_to: str,
    holiday_intervals: List[HolidayInterval] = None,
    compensatory_days: List[CompensatoryDay] = None,
    weekend_config: WeekendConfig = None,
    rotation_configs: List[RotationConfig] = None,
    special_rests: List[SpecialRestEvent] = None
) -> List[Dict]:
    """生成与指定日期范围相交的完整周历。"""
    calendar = generate_weekly_calendar(
        year,
        holiday_intervals,
        compensatory_days,
        weekend_config,
        rotation_configs,
        special_rests,
    )
    return filter_weekly_calendar(calendar, date_from, date_to)


def generate_monthly_calendar(
    year: int,
    month: int,
    holiday_intervals: List[HolidayInterval] = None,
    compensatory_days: List[CompensatoryDay] = None,
    weekend_config: WeekendConfig = None,
    rotation_configs: List[RotationConfig] = None,
    special_rests: List[SpecialRestEvent] = None
) -> List[Dict]:
    """生成某月周历，保留与该月相交的完整周。"""
    if month < 1 or month > 12:
        raise ValueError("月份必须在 1 到 12 之间")
    start = datetime(year, month, 1)
    if month == 12:
        end = datetime(year, 12, 31)
    else:
        end = datetime(year, month + 1, 1) - timedelta(days=1)
    return generate_calendar_range(
        year,
        format_date(start),
        format_date(end),
        holiday_intervals,
        compensatory_days,
        weekend_config,
        rotation_configs,
        special_rests,
    )


# ============================================================
# 日程 CRUD
# ============================================================

def add_schedule_event(
    title: str,
    date: str,
    start_time: str,
    end_time: str,
    description: str = "",
    category: str = "工作"
) -> Tuple[ScheduleEvent, str]:
    """添加日程事件（含冲突检测 + 自动容灾备份）"""
    if not parse_date(date):
        return None, f"日期格式错误: {date}，应为 YYYY-MM-DD"

    try:
        datetime.strptime(start_time, "%H:%M")
        datetime.strptime(end_time, "%H:%M")
    except ValueError:
        return None, "时间格式错误，应为 HH:MM 格式"

    if start_time >= end_time:
        return None, "开始时间必须早于结束时间"

    events, _ = load_schedule_events()

    # 检查时间冲突
    for e in events:
        if e.date == date and e.status != "cancelled":
            if e.overlaps(start_time, end_time):
                return None, f"与现有日程冲突: {e.title} ({e.start_time}-{e.end_time})"

    new_event = ScheduleEvent(
        title=title, date=date, start_time=start_time, end_time=end_time,
        description=description, category=category
    )

    backup_path = _create_backup_bat()

    events.append(new_event)
    save_schedule_events(events)

    backup_info = f"\n  [备份: {Path(backup_path).name}]" if backup_path else "\n  [备份: 无(首次创建)]"
    return new_event, f"日程已添加: {title} ({date} {start_time}-{end_time}){backup_info}"


def delete_schedule_event(event_id: str) -> str:
    """删除日程事件"""
    events, _ = load_schedule_events()
    for i, e in enumerate(events):
        if e.id == event_id:
            events.pop(i)
            save_schedule_events(events)
            return f"已删除日程: {e.title}"
    return f"未找到日程ID: {event_id}"


def update_schedule_event(
    event_id: str,
    title: str = None,
    date: str = None,
    start_time: str = None,
    end_time: str = None,
    description: str = None,
    category: str = None,
    status: str = None
) -> str:
    """更新日程事件（更新后重新检查冲突）"""
    events, _ = load_schedule_events()

    target = None
    target_idx = -1
    for i, e in enumerate(events):
        if e.id == event_id:
            target = e
            target_idx = i
            break

    if not target:
        return f"未找到日程ID: {event_id}"

    # 暂存原值用于冲突检测
    new_date = target.date
    new_start = target.start_time
    new_end = target.end_time
    new_status = target.status

    if title is not None:
        target.title = title
    if date is not None:
        if not parse_date(date):
            return f"日期格式错误: {date}"
        new_date = date
        target.date = date
    if start_time is not None:
        try:
            datetime.strptime(start_time, "%H:%M")
            new_start = start_time
            target.start_time = start_time
        except ValueError:
            return f"开始时间格式错误: {start_time}"
    if end_time is not None:
        try:
            datetime.strptime(end_time, "%H:%M")
            new_end = end_time
            target.end_time = end_time
        except ValueError:
            return f"结束时间格式错误: {end_time}"
    if description is not None:
        target.description = description
    if category is not None:
        target.category = category
    if status is not None:
        new_status = status
        target.status = status

    target.updated_at = datetime.now().isoformat()

    # 验证时间段
    if target.start_time >= target.end_time:
        return "开始时间必须早于结束时间"

    # ═══ 冲突检测（排除自身）═══
    for i, e in enumerate(events):
        if i == target_idx:
            continue
        if e.date == target.date and e.status != "cancelled":
            if e.overlaps(target.start_time, target.end_time):
                # 还原
                target.date = new_date if date is None else target.date
                target.start_time = new_start if start_time is None else target.start_time
                target.end_time = new_end if end_time is None else target.end_time
                target.status = new_status if status is None else target.status
                return f"更新冲突: 与现有日程冲突 {e.title} ({e.start_time}-{e.end_time})"

    save_schedule_events(events)
    return f"已更新日程: {target.title}"


IMPORT_SCHEDULE_MAX_EVENTS = 200


def _validate_import_event(raw: dict, index: int) -> Tuple[Optional[ScheduleEvent], Optional[str]]:
    """校验单条导入事件，返回 (事件, None) 或 (None, 错误信息)。"""
    if not isinstance(raw, dict):
        return None, f"events[{index}]: 必须是 JSON 对象"

    title = str(raw.get("title") or "").strip()
    if not title:
        return None, f"events[{index}]: title 不能为空"

    date = str(raw.get("date") or "").strip()
    if not parse_date(date):
        return None, f"events[{index}]: 日期格式错误 {date!r}，应为 YYYY-MM-DD"

    start_time = str(raw.get("start_time") or "").strip()
    end_time = str(raw.get("end_time") or "").strip()
    try:
        datetime.strptime(start_time, "%H:%M")
    except ValueError:
        return None, f"events[{index}]: start_time 格式错误 {start_time!r}，应为 HH:MM"
    try:
        datetime.strptime(end_time, "%H:%M")
    except ValueError:
        return None, f"events[{index}]: end_time 格式错误 {end_time!r}，应为 HH:MM"
    if start_time >= end_time:
        return None, f"events[{index}]: 开始时间必须早于结束时间 ({start_time} >= {end_time})"

    description = str(raw.get("description") or "").strip()
    category = str(raw.get("category") or "").strip() or "工作"

    return ScheduleEvent(
        title=title,
        date=date,
        start_time=start_time,
        end_time=end_time,
        description=description,
        category=category,
    ), None


def import_schedule_from_template(
    template: dict,
    dry_run: bool = False,
) -> dict:
    """
    从标准 JSON 模板批量导入个人日程。

    模板格式: {"events": [{"title","date","start_time","end_time",
    "description?","category?"}, ...]}。

    逐条校验；与现有日程重复（同日期+同时间+同标题）跳过；与现有日程
    时间冲突跳过；批量内互相冲突的条目只保留首条。dry_run=True 时只
    预检不写入。返回机读汇总，summary 字段是用户可读文本。
    """
    if not isinstance(template, dict):
        raise ValueError("模板必须是 JSON 对象，格式: {\"events\": [...]}")
    raw_events = template.get("events")
    if not isinstance(raw_events, list):
        raise ValueError("模板缺少 events 数组，格式: {\"events\": [...]}")
    if len(raw_events) > IMPORT_SCHEDULE_MAX_EVENTS:
        raise ValueError(
            f"单次导入最多 {IMPORT_SCHEDULE_MAX_EVENTS} 条，实际 {len(raw_events)} 条"
        )

    existing, _ = load_schedule_events()

    def _event_key(event: ScheduleEvent) -> Tuple[str, str, str, str]:
        return (event.date, event.start_time, event.end_time, event.title)

    written: List[dict] = []
    conflicts: List[dict] = []
    duplicates: List[dict] = []
    invalid: List[dict] = []
    pending: List[ScheduleEvent] = []
    pending_keys: Set[Tuple[str, str, str, str]] = set()

    for index, raw in enumerate(raw_events):
        event, error = _validate_import_event(raw, index)
        if error:
            invalid.append({"index": index, "reason": error})
            continue

        key = _event_key(event)
        duplicate = any(_event_key(e) == key for e in existing) or key in pending_keys
        if duplicate:
            duplicates.append({"index": index, "title": event.title, "date": event.date})
            continue

        clash = next(
            (
                e for e in existing
                if e.date == event.date
                and e.status != "cancelled"
                and e.overlaps(event.start_time, event.end_time)
            ),
            None,
        )
        if clash is None:
            clash = next(
                (
                    p for p in pending
                    if p.date == event.date
                    and p.overlaps(event.start_time, event.end_time)
                ),
                None,
            )
        if clash:
            conflicts.append({
                "index": index,
                "title": event.title,
                "date": event.date,
                "start_time": event.start_time,
                "end_time": event.end_time,
                "with_event": f"{clash.title} ({clash.start_time}-{clash.end_time})",
            })
            continue

        pending.append(event)
        pending_keys.add(key)

    if pending and not dry_run:
        backup_path = _create_backup_bat()
        existing.extend(pending)
        save_schedule_events(existing)
        written = [e.to_dict() for e in pending]
    else:
        backup_path = None

    summary = (
        f"导入完成: 成功 {len(written)} 条"
        f"，冲突跳过 {len(conflicts)} 条"
        f"，重复跳过 {len(duplicates)} 条"
        f"，无效 {len(invalid)} 条"
    )
    if dry_run:
        summary = f"[预检] {summary}（未写入）"

    return {
        "status": "dry-run" if dry_run else "written",
        "summary": summary,
        "total": len(raw_events),
        "written": written,
        "conflicts": conflicts,
        "duplicates": duplicates,
        "invalid": invalid,
        "backup": backup_path,
    }


def get_schedule_by_date(date: str) -> List[ScheduleEvent]:
    """获取指定日期的所有日程"""
    events, _ = load_schedule_events()
    return [e for e in events if e.date == date and e.status != "cancelled"]


def get_schedules_by_date_range(start_date: str, end_date: str) -> List[ScheduleEvent]:
    """获取指定日期范围内的所有日程"""
    events, _ = load_schedule_events()
    start = parse_date(start_date)
    end = parse_date(end_date)
    if not start or not end:
        return []
    return [
        e for e in events
        if e.status != "cancelled"
        and start <= parse_date(e.date) <= end
    ]


def find_free_slots(
    date: str,
    start_search: str = "09:00",
    end_search: str = "18:00",
    min_duration: int = 30
) -> List[Dict]:
    """查找指定日期的空闲时间段"""
    events = get_schedule_by_date(date)
    events.sort(key=lambda x: x.start_time)

    free_slots = []
    current_time = start_search

    for event in events:
        if event.start_time > current_time:
            gap = time_diff_minutes(current_time, event.start_time)
            if gap >= min_duration:
                free_slots.append({
                    "start": current_time,
                    "end": event.start_time,
                    "duration": gap
                })
        current_time = max(current_time, event.end_time)

    if current_time < end_search:
        gap = time_diff_minutes(current_time, end_search)
        if gap >= min_duration:
            free_slots.append({
                "start": current_time,
                "end": end_search,
                "duration": gap
            })

    return free_slots


def generate_daily_schedule(date: str = None, days: int = 7) -> str:
    """生成指定天数内的日程列表"""
    if date is None:
        date = datetime.now().strftime("%Y-%m-%d")

    start = parse_date(date)
    if not start:
        return f"日期格式错误: {date}"

    output = []
    weekday_names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]

    for i in range(days):
        current_date = start + timedelta(days=i)
        date_str = current_date.strftime("%Y-%m-%d")
        weekday = weekday_names[current_date.weekday()]

        events = get_schedule_by_date(date_str)

        if events:
            output.append(f"\n📅 {date_str} ({weekday})")
            events.sort(key=lambda x: x.start_time)
            for e in events:
                status_icon = "✅" if e.status == "completed" else "🔄" if e.status == "pending" else "❌" if e.status == "cancelled" else "⏰"
                output.append(f"  {status_icon} {e.start_time}-{e.end_time} {e.title}")
        else:
            output.append(f"\n📅 {date_str} ({weekday}) - 无安排")

    return "\n".join(output)


def generate_today_schedule() -> str:
    """生成今天及后续7天的日程列表"""
    today = datetime.now().strftime("%Y-%m-%d")
    return generate_daily_schedule(today, 7)


# ============================================================
# 轮休 CRUD
# ============================================================

def add_rotation_config(
    name: str, start_date: str, cycle_days: int = 7,
    work_days: int = 5, skip_holidays: bool = True
) -> Tuple[RotationConfig, str]:
    """添加轮休配置"""
    if not parse_date(start_date):
        return None, f"日期格式错误: {start_date}"

    if cycle_days <= work_days:
        return None, f"周期天数({cycle_days})必须大于工作天数({work_days})"

    configs, _ = load_rotation_configs()
    new_config = RotationConfig(
        name=name, start_date=start_date,
        cycle_days=cycle_days, work_days=work_days,
        skip_holidays=skip_holidays
    )
    configs.append(new_config)
    save_rotation_configs(configs)
    return new_config, f"轮休配置已添加: {name} (ID: {new_config.id})"


def delete_rotation_config(config_id: str) -> str:
    """删除轮休配置"""
    configs, _ = load_rotation_configs()
    for i, c in enumerate(configs):
        if c.id == config_id:
            removed = configs.pop(i)
            save_rotation_configs(configs)
            return f"已删除轮休配置: {removed.name}"
    return f"未找到轮休配置ID: {config_id}"


def list_rotation_configs() -> str:
    """列出所有轮休配置"""
    configs, _ = load_rotation_configs()
    if not configs:
        return "暂无轮休配置"

    lines = []
    lines.append("📋 轮休配置列表:")
    lines.append("-" * 60)
    for c in configs:
        status_icon = "✅" if c.enabled else "⏸"
        mode_text = "跳过法定假" if c.skip_holidays else "不跳过法定假"
        lines.append(
            f"  [{c.id}] {status_icon} {c.name}"
        )
        lines.append(f"      起始: {c.start_date} | 周期: {c.cycle_days}天 | 工作: {c.work_days}天 | 休息: {c.rest_days}天")
        lines.append(f"      模式: {mode_text}")
    lines.append("-" * 60)
    return "\n".join(lines)


def rotate_generate(year: int = None) -> str:
    """生成指定年份的轮休日并缓存"""
    if year is None:
        year = datetime.now().year

    configs, _ = load_rotation_configs()
    enabled = [c for c in configs if c.enabled]
    if not enabled:
        return "没有启用的轮休配置可供生成"

    holidays_set = set()
    holiday_intervals, _ = load_holiday_intervals(year)
    if holiday_intervals:
        holidays_set = generate_holiday_set(holiday_intervals)

    skip_set, noskip_set = generate_all_rotation_days(year, enabled, holidays_set)

    # 缓存到文件
    save_rotation_days(year, skip_set, noskip_set)

    lines = []
    lines.append(f"📊 {year}年 轮休日生成结果:")
    lines.append(f"  skip模式轮休日: {len(skip_set)} 天")
    lines.append(f"  noskip模式轮休日: {len(noskip_set)} 天")
    lines.append(f"  合计: {len(skip_set | noskip_set)} 天")
    lines.append(f"  生成配置数: {len(enabled)}")
    return "\n".join(lines)


# ============================================================
# 特殊休息 CRUD
# ============================================================

def add_special_rest(
    rest_type: str, date: str = None,
    start_date: str = None, end_date: str = None,
    reason: str = ""
) -> Tuple[SpecialRestEvent, str]:
    """添加特殊休息（公休/临修）

    支持单日和区间两种格式
    """
    if rest_type not in ("公休", "临修"):
        return None, f"类型错误: {rest_type}，应为 公休 或 临修"

    if date and start_date:
        return None, "不能同时指定 date 和 start_date，请选择单日或区间格式"
    if not date and not start_date:
        return None, "必须指定 date (单日) 或 start_date/end_date (区间)"

    # 单日
    if date:
        if not parse_date(date):
            return None, f"日期格式错误: {date}"
    # 区间
    if start_date:
        if not parse_date(start_date):
            return None, f"开始日期格式错误: {start_date}"
        if not end_date:
            end_date = start_date
        if not parse_date(end_date):
            return None, f"结束日期格式错误: {end_date}"
        if parse_date(start_date) > parse_date(end_date):
            return None, "开始日期不能晚于结束日期"

    rests, _ = load_special_rests()
    new_rest = SpecialRestEvent(
        type=rest_type, date=date,
        start_date=start_date, end_date=end_date,
        reason=reason
    )
    rests.append(new_rest)
    save_special_rests(rests)

    # 构建显示信息
    if date:
        range_info = date
    else:
        range_info = f"{start_date} ~ {end_date}"

    return new_rest, f"{rest_type}已添加: {range_info} (ID: {new_rest.id})"


def delete_special_rest(rest_id: str) -> str:
    """删除特殊休息"""
    rests, _ = load_special_rests()
    for i, r in enumerate(rests):
        if r.id == rest_id:
            removed = rests.pop(i)
            save_special_rests(rests)
            return f"已删除{removed.type}: {removed.id}"
    return f"未找到特殊休息ID: {rest_id}"


def list_special_rests(filter_type: str = None) -> str:
    """列出特殊休息"""
    rests, _ = load_special_rests()
    if filter_type:
        rests = [r for r in rests if r.type == filter_type]

    if not rests:
        return "暂无特殊休息"

    lines = []
    lines.append("📋 特殊休息列表:")
    lines.append("-" * 60)
    for r in rests:
        if r.date:
            range_info = r.date
        else:
            range_info = f"{r.start_date} ~ {r.end_date}"
        lines.append(f"  [{r.id}] {r.type} | {range_info}")
        if r.reason:
            lines.append(f"        原因: {r.reason}")
    lines.append("-" * 60)
    return "\n".join(lines)


# ============================================================
# 中国法定节假日官方同步
# ============================================================

CN_HOLIDAY_NAMES = (
    "元旦", "春节", "清明节", "劳动节", "端午节", "中秋节", "国庆节"
)
CN_POLICY_SEARCH_API = "https://sousuo.www.gov.cn/search-gov/data"
CN_OFFICIAL_HOSTS = {"sousuo.www.gov.cn", "www.gov.cn"}
CN_HTTP_MAX_BYTES = 2 * 1024 * 1024


class HolidaySyncError(RuntimeError):
    """官方节假日同步失败，且不得写入部分数据。"""


class HolidayNoticeNotPublished(HolidaySyncError):
    """目标年份的国务院放假通知尚未发布。"""


class _VisibleTextParser(HTMLParser):
    """提取 HTML 可见文字，忽略脚本和样式内容。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self._ignored_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag.lower() in {"script", "style", "noscript", "svg"}:
            self._ignored_depth += 1

    def handle_endtag(self, tag):
        if tag.lower() in {"script", "style", "noscript", "svg"}:
            self._ignored_depth = max(0, self._ignored_depth - 1)

    def handle_data(self, data):
        if self._ignored_depth == 0 and data:
            self.parts.append(data)


def _compact_text(value: str) -> str:
    value = html.unescape(value or "")
    value = value.replace("\u3000", " ").replace("\xa0", " ")
    return re.sub(r"\s+", "", value)


def _strip_markup(value: str) -> str:
    return _compact_text(re.sub(r"<[^>]+>", "", value or ""))


def _html_to_compact_text(content: str) -> str:
    parser = _VisibleTextParser()
    try:
        parser.feed(content or "")
        parser.close()
    except Exception as exc:
        raise HolidaySyncError(f"官方通知 HTML 解析失败: {exc}") from exc
    return _compact_text(" ".join(parser.parts))


def _is_allowed_official_url(url: str) -> bool:
    parsed = urllib.parse.urlparse(url)
    return parsed.scheme == "https" and (parsed.hostname or "").lower() in CN_OFFICIAL_HOSTS


def _decode_http_body(body: bytes, headers) -> str:
    declared = headers.get_content_charset() if headers else None
    encodings = [declared, "utf-8", "gb18030"]
    for encoding in encodings:
        if not encoding:
            continue
        try:
            return body.decode(encoding)
        except (LookupError, UnicodeDecodeError):
            continue
    raise HolidaySyncError("官方页面编码无法识别")


def _http_get_text(url: str, timeout: int = 15, retries: int = 2) -> str:
    """仅访问允许列表内的中国政府网 HTTPS 地址。"""
    if not _is_allowed_official_url(url):
        raise HolidaySyncError(f"拒绝访问非官方来源: {url}")

    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 Chrome/131 Safari/537.36"
        ),
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Referer": "https://sousuo.www.gov.cn/zcwjk/policyDocumentLibrary",
    }
    last_error = None
    for attempt in range(max(1, retries)):
        try:
            request = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(request, timeout=timeout) as response:
                final_url = response.geturl()
                if not _is_allowed_official_url(final_url):
                    raise HolidaySyncError(f"官方页面重定向到非允许来源: {final_url}")
                body = response.read(CN_HTTP_MAX_BYTES + 1)
                if len(body) > CN_HTTP_MAX_BYTES:
                    raise HolidaySyncError("官方页面超过 2 MiB 安全上限")
                return _decode_http_body(body, response.headers)
        except HolidaySyncError:
            raise
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = exc
            if attempt + 1 < max(1, retries):
                time.sleep(0.5 * (attempt + 1))

    raise HolidaySyncError(f"官方页面访问失败: {url} ({last_error})")


def _http_get_json(url: str) -> dict:
    try:
        value = json.loads(_http_get_text(url))
    except json.JSONDecodeError as exc:
        raise HolidaySyncError("国务院政策检索接口返回了无效 JSON") from exc
    if not isinstance(value, dict):
        raise HolidaySyncError("国务院政策检索接口返回格式异常")
    return value


def _notice_title(year: int) -> str:
    return f"国务院办公厅关于{year}年部分节假日安排的通知"


def discover_cn_holiday_notice(year: int) -> dict:
    """从国务院政策文件库发现原文和国务院公报，不保存任何数据。"""
    if not isinstance(year, int) or year < 2000 or year > 2200:
        raise ValueError("年份必须是 2000 到 2200 之间的整数")

    title = _notice_title(year)
    params = {
        "t": "zhengcelibrary",
        "q": title,
        "sort": "score",
        "sortType": 1,
        "searchfield": "title:content:summary",
        "p": 1,
        "n": 10,
    }
    discovery_url = CN_POLICY_SEARCH_API + "?" + urllib.parse.urlencode(params)
    payload = _http_get_json(discovery_url)
    if payload.get("code") not in (200, "200"):
        raise HolidaySyncError(f"国务院政策检索接口返回错误: {payload.get('code')}")

    cat_map = (payload.get("searchVO") or {}).get("catMap") or {}

    def exact_matches(category: str) -> list:
        values = (cat_map.get(category) or {}).get("listVO") or []
        matches = []
        for item in values:
            if not isinstance(item, dict):
                continue
            if _strip_markup(item.get("title", "")) != _compact_text(title):
                continue
            url = item.get("url", "")
            if _is_allowed_official_url(url):
                matches.append(item)
        return matches

    policy_matches = exact_matches("gongwen")
    if not policy_matches:
        raise HolidayNoticeNotPublished(
            f"{year} 年国务院节假日安排尚未在政策文件库发布，未修改任何数据"
        )

    policy = policy_matches[0]
    document_number = _compact_text(policy.get("pcode", ""))
    if not document_number:
        number_match = re.search(
            r"国办发明电〔\d{4}〕\d+号",
            _strip_markup(policy.get("summary", "")),
        )
        document_number = number_match.group(0) if number_match else ""
    if not document_number:
        raise HolidaySyncError("政策文件库结果缺少国务院通知文号")

    documents = [{
        "role": "policy",
        "url": policy["url"],
        "title": title,
        "document_number": document_number,
    }]
    gazette_matches = exact_matches("gongbao")
    if gazette_matches:
        documents.append({
            "role": "gazette",
            "url": gazette_matches[0]["url"],
            "title": title,
            "document_number": document_number,
        })

    return {
        "year": year,
        "title": title,
        "document_number": document_number,
        "discovery_url": discovery_url,
        "documents": documents,
    }


def _parse_month_day(year: int, month: int, day: int) -> str:
    try:
        return datetime(year, month, day).strftime("%Y-%m-%d")
    except ValueError as exc:
        raise HolidaySyncError(f"通知中含无效日期: {month}月{day}日") from exc


def parse_cn_holiday_notice(content: str, year: int) -> dict:
    """解析国务院放假通知；兼容单日假期和中秋/国庆合并区间。"""
    text = _html_to_compact_text(content)
    title = _notice_title(year)
    if _compact_text(title) not in text:
        raise HolidaySyncError(f"页面标题与 {year} 年国务院节假日通知不匹配")

    number_match = re.search(r"国办发明电〔\d{4}〕\d+号", text)
    if not number_match:
        raise HolidaySyncError("页面中未找到国务院通知文号")
    document_number = number_match.group(0)

    intro = text.find(f"现将{year}年元旦")
    body = text[intro if intro >= 0 else text.find(_compact_text(title)):]
    marker_pattern = re.compile(r"[一二三四五六七八九十]、([^：:。]{1,30})[：:]")
    markers = []
    for match in marker_pattern.finditer(body):
        names = [name for name in CN_HOLIDAY_NAMES if name in match.group(1)]
        if names:
            markers.append((match, names))
    if not markers:
        raise HolidaySyncError("页面中未找到节假日安排条目")

    intervals = []
    compensatory = []
    covered_names = set()
    seen_intervals = set()
    seen_workdays = set()

    for index, (marker, names) in enumerate(markers):
        end_pos = markers[index + 1][0].start() if index + 1 < len(markers) else len(body)
        section = body[marker.start():end_pos]
        display_name = "、".join(names)
        covered_names.update(names)

        before_leave = section.split("放假", 1)[0]
        range_match = re.search(
            r"(\d{1,2})月(\d{1,2})日[^。；;]{0,40}?至(?:(\d{1,2})月)?(\d{1,2})日",
            before_leave,
        )
        if range_match:
            start_month = int(range_match.group(1))
            start_day = int(range_match.group(2))
            end_month = int(range_match.group(3) or start_month)
            end_day = int(range_match.group(4))
        else:
            single_match = re.search(r"(\d{1,2})月(\d{1,2})日", before_leave)
            if not single_match:
                raise HolidaySyncError(f"未能解析 {display_name} 的放假日期")
            start_month = end_month = int(single_match.group(1))
            start_day = end_day = int(single_match.group(2))

        start = _parse_month_day(year, start_month, start_day)
        end = _parse_month_day(year, end_month, end_day)
        if start > end:
            raise HolidaySyncError(f"{display_name} 的开始日期晚于结束日期")

        declared_count = re.search(r"共(\d+)天", section)
        actual_count = (datetime.strptime(end, "%Y-%m-%d") - datetime.strptime(start, "%Y-%m-%d")).days + 1
        if declared_count and int(declared_count.group(1)) != actual_count:
            raise HolidaySyncError(
                f"{display_name} 日期跨度与通知声明天数不一致"
            )

        interval_key = (display_name, start, end)
        if interval_key not in seen_intervals:
            intervals.append(HolidayInterval(
                display_name,
                start,
                end,
                f"国务院办公厅{year}年放假安排",
            ))
            seen_intervals.add(interval_key)

        for sentence in re.split(r"[。；;]", section):
            if "上班" not in sentence:
                continue
            date_part = sentence.split("上班", 1)[0]
            last_month = None
            for date_match in re.finditer(r"(?:(\d{1,2})月)?(\d{1,2})日", date_part):
                if date_match.group(1):
                    last_month = int(date_match.group(1))
                if last_month is None:
                    continue
                workday = _parse_month_day(year, last_month, int(date_match.group(2)))
                if workday not in seen_workdays:
                    compensatory.append(CompensatoryDay(
                        workday, f"{display_name}调休补班"
                    ))
                    seen_workdays.add(workday)

    missing = sorted(set(CN_HOLIDAY_NAMES) - covered_names)
    if missing:
        raise HolidaySyncError(f"通知缺少法定节日: {', '.join(missing)}")
    holiday_dates = generate_holiday_set(intervals)
    overlap = sorted(holiday_dates & seen_workdays)
    if overlap:
        raise HolidaySyncError(f"假期与补班日期冲突: {', '.join(overlap)}")

    return {
        "year": year,
        "title": title,
        "document_number": document_number,
        "holiday_intervals": intervals,
        "compensatory_days": sorted(compensatory, key=lambda item: item.date),
    }


def _holiday_result_signature(parsed: dict) -> tuple:
    return (
        tuple((item.name, item.start, item.end) for item in parsed["holiday_intervals"]),
        tuple(item.date for item in parsed["compensatory_days"]),
    )


def _fetch_official_documents(documents: list) -> Tuple[dict, dict]:
    contents = {}
    errors = {}
    with ThreadPoolExecutor(max_workers=min(3, max(1, len(documents)))) as pool:
        futures = {
            pool.submit(_http_get_text, item["url"]): item
            for item in documents
        }
        for future in as_completed(futures):
            item = futures[future]
            try:
                contents[item["url"]] = future.result()
            except Exception as exc:
                errors[item["url"]] = str(exc)
    return contents, errors


def _atomic_write_json_batch(payloads: dict) -> None:
    """同目录暂存并带回滚地替换多个 JSON，避免只更新一半。"""
    staged = {}
    backups = {}
    replaced = []
    try:
        for raw_path, payload in payloads.items():
            path = ensure_parent_dir(Path(raw_path))
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=path.parent,
                prefix=f".{path.name}.",
                suffix=".tmp",
                delete=False,
            ) as handle:
                json.dump(payload, handle, ensure_ascii=False, indent=2)
                handle.flush()
                os.fsync(handle.fileno())
                staged[path] = Path(handle.name)

        for path, temporary in staged.items():
            if path.exists():
                backup = path.with_name(f".{path.name}.{uuid.uuid4().hex}.bak")
                os.replace(path, backup)
                backups[path] = backup
            os.replace(temporary, path)
            replaced.append(path)
    except Exception:
        for path in replaced:
            try:
                if path.exists():
                    path.unlink()
            except OSError:
                pass
        for path, backup in backups.items():
            try:
                if backup.exists():
                    os.replace(backup, path)
            except OSError:
                pass
        raise
    finally:
        for temporary in staged.values():
            try:
                if temporary.exists():
                    temporary.unlink()
            except OSError:
                pass
        for backup in backups.values():
            try:
                if backup.exists():
                    backup.unlink()
            except OSError:
                pass


def sync_cn_holidays(
    year: int,
    discovery_func=None,
    fetch_documents_func=None,
) -> dict:
    """动态获取、交叉核验并原子导入指定年份法定假日。"""
    discovery_func = discovery_func or discover_cn_holiday_notice
    fetch_documents_func = fetch_documents_func or _fetch_official_documents
    discovery = discovery_func(year)
    documents = discovery.get("documents") or []
    if not documents:
        raise HolidaySyncError("未发现可用的中国政府网通知页面")

    contents, fetch_errors = fetch_documents_func(documents)
    parsed_documents = []
    parse_errors = {}
    for document in documents:
        url = document["url"]
        content = contents.get(url)
        if not content:
            continue
        try:
            parsed = parse_cn_holiday_notice(content, year)
            if parsed["document_number"] != discovery["document_number"]:
                raise HolidaySyncError("页面文号与国务院政策文件库不一致")
            parsed_documents.append((document, parsed))
        except HolidaySyncError as exc:
            parse_errors[url] = str(exc)

    if not parsed_documents:
        details = list(fetch_errors.values()) + list(parse_errors.values())
        suffix = f": {'; '.join(details)}" if details else ""
        raise HolidaySyncError(f"官方通知正文均不可用，未修改任何数据{suffix}")

    reference = parsed_documents[0][1]
    reference_signature = _holiday_result_signature(reference)
    for document, parsed in parsed_documents[1:]:
        if _holiday_result_signature(parsed) != reference_signature:
            raise HolidaySyncError(
                f"官方来源内容不一致 ({document['url']})，未修改任何数据"
            )

    verified_urls = [item[0]["url"] for item in parsed_documents]
    warnings = []
    if len(verified_urls) == 1:
        warnings.append("仅一个通知正文可访问；已使用国务院政策文件库元数据交叉核验")
    warnings.extend(fetch_errors.values())
    warnings.extend(parse_errors.values())

    source = {
        "title": discovery["title"],
        "document_number": discovery["document_number"],
        "url": documents[0]["url"],
        "verified_at": datetime.now().strftime("%Y-%m-%d"),
        "discovery_url": discovery["discovery_url"],
        "verification_urls": verified_urls,
        "verification_level": (
            "official_catalog+multiple_documents"
            if len(verified_urls) > 1
            else "official_catalog+single_document"
        ),
    }
    updated_at = datetime.now().isoformat()
    holiday_payload = {
        "year": year,
        "intervals": [item.to_dict() for item in reference["holiday_intervals"]],
        "updated_at": updated_at,
        "source": source,
    }
    compensatory_payload = {
        "year": year,
        "days": [item.to_dict() for item in reference["compensatory_days"]],
        "updated_at": updated_at,
    }
    _atomic_write_json_batch({
        get_holiday_file(year): holiday_payload,
        get_compensatory_file(year): compensatory_payload,
    })

    return {
        "status": "synced",
        "year": year,
        "holiday_intervals": len(reference["holiday_intervals"]),
        "holiday_days": len(generate_holiday_set(reference["holiday_intervals"])),
        "compensatory_days": len(reference["compensatory_days"]),
        "source": source,
        "warnings": warnings,
    }


# ============================================================
# 数据导入/导出（供AI调用）
# ============================================================

def import_holidays_from_ai(year: int, holiday_data: List[Dict]) -> str:
    """AI导入法定假日数据"""
    intervals = []
    for item in holiday_data:
        intervals.append(HolidayInterval(
            name=item.get("name", ""),
            start=item.get("start", ""),
            end=item.get("end", item.get("start", "")),
            note=item.get("note", "")
        ))
    return save_holiday_intervals(year, intervals)


def import_compensatory_from_ai(year: int, comp_data: List[Dict]) -> str:
    """AI导入补班日数据"""
    days = []
    for item in comp_data:
        days.append(CompensatoryDay(
            date=item.get("date", ""),
            note=item.get("note", "")
        ))
    return save_compensatory_days(year, days)


def export_year_summary(year: int) -> Dict:
    """导出年度汇总数据（供AI调用）"""
    holiday_intervals, holiday_metadata = load_holiday_intervals(year)
    compensatory_days, _ = load_compensatory_days(year)
    weekend_config = load_weekend_config()
    rotation_configs, _ = load_rotation_configs()
    special_rests, _ = load_special_rests()

    summary = calculate_total_workdays(
        year, holiday_intervals, compensatory_days, weekend_config,
        rotation_configs, special_rests
    )

    summary["holiday_intervals"] = [i.to_dict() for i in holiday_intervals]
    summary["compensatory_days"] = [d.to_dict() for d in compensatory_days]
    summary["weekend_config"] = weekend_config.to_dict()
    summary["rotation_configs"] = [c.to_dict() for c in rotation_configs]
    summary["special_rests"] = [r.to_dict() for r in special_rests]
    summary["source"] = holiday_metadata.get("source")

    return summary


# ============================================================
# 规则模板导出/导入
# ============================================================

def export_rules_template(year: int = None) -> dict:
    """
    导出标准化规则模板（JSON 格式，供用户编辑后重新导入）

    模板结构:
    {
        "version": "1.0",
        "year": 2026,
        "base_type": "holiday|scheduling",
        "rules": {
            "weekend_config": {...},
            "holiday_intervals": [...],
            "compensatory_days": [...],
            "rotation_configs": [...],
            "special_rests": [...]
        }
    }
    """
    if year is None:
        year = datetime.now().year

    cfg = load_config()
    base_type = "scheduling" if cfg.get("use_scheduling_as_base") else "holiday"

    holiday_intervals, holiday_metadata = load_holiday_intervals(year)
    compensatory_days, _ = load_compensatory_days(year)
    weekend_config = load_weekend_config()
    rotation_configs, _ = load_rotation_configs()
    special_rests, _ = load_special_rests()

    template = {
        "version": "1.1",
        "year": year,
        "base_type": base_type,
        "source": holiday_metadata.get("source"),
        "rules": {
            "weekend_config": weekend_config.to_dict(),
            "holiday_intervals": [i.to_dict() for i in holiday_intervals],
            "compensatory_days": [d.to_dict() for d in compensatory_days],
            "rotation_configs": [c.to_dict() for c in rotation_configs],
            "special_rests": [r.to_dict() for r in special_rests]
        }
    }
    return template


def validate_rules_template(template: dict) -> None:
    """在任何写入前验证规则模板，避免部分导入和静默字段丢失。"""
    if not isinstance(template, dict):
        raise ValueError("规则模板必须是 JSON 对象")
    rules = template.get("rules", {})
    if not isinstance(rules, dict):
        raise ValueError("rules 必须是 JSON 对象")

    for index, item in enumerate(rules.get("holiday_intervals") or []):
        start = parse_date(item.get("start")) if isinstance(item, dict) else None
        end = parse_date(item.get("end")) if isinstance(item, dict) else None
        if not start or not end or start > end:
            raise ValueError(f"holiday_intervals[{index}] 日期区间无效")

    for index, item in enumerate(rules.get("compensatory_days") or []):
        date_value = item.get("date") if isinstance(item, dict) else None
        if not parse_date(date_value):
            raise ValueError(f"compensatory_days[{index}].date 无效")

    rotation_fields = {
        "id", "name", "start_date", "cycle_days", "work_days", "rest_days",
        "skip_holidays", "enabled", "created_at", "updated_at"
    }
    for index, item in enumerate(rules.get("rotation_configs") or []):
        if not isinstance(item, dict):
            raise ValueError(f"rotation_configs[{index}] 必须是 JSON 对象")
        if "anchor" in item:
            raise ValueError(
                f"rotation_configs[{index}] 字段 anchor 无效，请使用 start_date"
            )
        unknown = sorted(set(item) - rotation_fields)
        if unknown:
            raise ValueError(
                f"rotation_configs[{index}] 含未知字段: {', '.join(unknown)}"
            )
        start_date = item.get("start_date")
        if not parse_date(start_date):
            raise ValueError(f"rotation_configs[{index}].start_date 无效或缺失")
        cycle_days = item.get("cycle_days", 7)
        work_days = item.get("work_days", 5)
        if not isinstance(cycle_days, int) or cycle_days < 1:
            raise ValueError(f"rotation_configs[{index}].cycle_days 必须是正整数")
        if not isinstance(work_days, int) or not 0 <= work_days <= cycle_days:
            raise ValueError(
                f"rotation_configs[{index}].work_days 必须在 0 到 cycle_days 之间"
            )


def import_rules_from_template(template: dict) -> str:
    """
    从规则模板导入数据

    模板中出现的每个规则层都会被导入；base_type 只决定普通周末是否
    被启用的轮休取代，不再决定哪些字段被忽略。
    """
    validate_rules_template(template)
    year = template.get("year", datetime.now().year)
    rules = template.get("rules", {})
    base_type = template.get("base_type", "holiday")
    source = template.get("source")
    result_lines = []

    if base_type not in ("holiday", "scheduling"):
        raise ValueError("base_type 必须是 holiday 或 scheduling")

    cfg = load_config()
    cfg["use_scheduling_as_base"] = base_type == "scheduling"
    save_config(cfg)
    result_lines.append(f"日历底板已设置: {base_type}")

    if "weekend_config" in rules:
        wc = WeekendConfig.from_dict(rules.get("weekend_config") or {})
        save_weekend_config(wc)
        result_lines.append(f"周末规则已导入 (休息日: {wc.weekends})")

    if "holiday_intervals" in rules:
        intervals = [
            HolidayInterval.from_dict(item)
            for item in (rules.get("holiday_intervals") or [])
        ]
        save_holiday_intervals(year, intervals, source=source)
        result_lines.append(f"法定假日已导入: {len(intervals)} 个假期")

    if "compensatory_days" in rules:
        days = [
            CompensatoryDay.from_dict(item)
            for item in (rules.get("compensatory_days") or [])
        ]
        save_compensatory_days(year, days)
        result_lines.append(f"补班日已导入: {len(days)} 天")

    if "rotation_configs" in rules:
        configs = [
            RotationConfig.from_dict(item)
            for item in (rules.get("rotation_configs") or [])
        ]
        save_rotation_configs(configs)
        result_lines.append(f"轮休配置已导入: {len(configs)} 个")

    if "special_rests" in rules:
        rests = [
            SpecialRestEvent.from_dict(item)
            for item in (rules.get("special_rests") or [])
        ]
        save_special_rests(rests)
        result_lines.append(f"特殊休息已导入: {len(rests)} 条")

    if not result_lines:
        return "规则模板为空，未导入任何数据"

    return "\n".join(result_lines)


# ============================================================
# HTML 导出
# ============================================================

def _escape_html_text(value) -> str:
    """Escape a dynamic value for HTML text or quoted attribute contexts."""
    return html.escape("" if value is None else str(value), quote=True)


def _safe_css_color(value, fallback: str = "#95a5a6") -> str:
    """Allow only six-digit hex colors in generated inline styles."""
    candidate = value if isinstance(value, str) else ""
    return candidate if re.fullmatch(r"#[0-9A-Fa-f]{6}", candidate) else fallback


def _serialize_json_for_inline_script(value) -> str:
    """Serialize JSON without allowing HTML to terminate the enclosing script."""
    return (
        json.dumps(value, ensure_ascii=False)
        .replace("&", "\\u0026")
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def generate_weekly_board_html(
    year: int = None,
    embed_schedule: bool = True,
    month: int = None,
    date_from: str = None,
    date_to: str = None,
) -> str:
    """
    生成基础周 HTML — 真正的周历视图，每周一行

    根据 config.use_scheduling_as_base 决定基础周类型:
    - False: 节假周（基于法定节假日+周末）
    - True:  排班周（基于轮休+公休+临修）

    embed_schedule=True 时，在每日单元格中嵌入现有日程事件。
    month 或 date_from/date_to 用于只渲染目标范围相交的完整周。
    """
    if year is None:
        year = datetime.now().year

    cfg = load_config()
    use_scheduling = cfg.get("use_scheduling_as_base", False)
    scheduling_rules = load_scheduling_rules()

    # 用统一的周历数据生成器获取目标范围，避免先生成全年 HTML 再筛选。
    if month is not None:
        calendar_data = generate_monthly_calendar(year, month)
        scope_label = f"{year}年{month}月"
    elif date_from or date_to:
        effective_from = date_from or f"{year}-01-01"
        effective_to = date_to or f"{year}-12-31"
        calendar_data = generate_calendar_range(year, effective_from, effective_to)
        scope_label = f"{effective_from} 至 {effective_to}"
    else:
        calendar_data = generate_weekly_calendar(year)
        scope_label = f"{year}年"

    displayed_dates = {
        day["date"]
        for week in calendar_data
        for day in week.get("days", [])
        if day.get("date")
    }

    # 加载日程事件并构建按日期索引
    schedule_by_date = {}
    schedule_json = {}  # 给 JS 用的完整数据
    if embed_schedule:
        events, _ = load_schedule_events()
        active = [e for e in events if e.status != "cancelled"]
        for e in active:
            ed = e.date
            if ed not in displayed_dates:
                continue
            if ed not in schedule_by_date:
                schedule_by_date[ed] = []
                schedule_json[ed] = []
            entry = {
                "start_time": e.start_time,
                "end_time": e.end_time,
                "title": e.title,
                "description": e.description,
                "category": e.category,
                "status": e.status
            }
            schedule_by_date[ed].append(entry)
            schedule_json[ed].append(entry)
        for ed in schedule_by_date:
            schedule_by_date[ed].sort(key=lambda x: x["start_time"])
            schedule_json[ed].sort(key=lambda x: x["start_time"])

    # 统计
    summary = calculate_total_workdays(year)

    schedule_count = sum(len(v) for v in schedule_by_date.values()) if embed_schedule else 0
    base_type_label = "排班叠加" if use_scheduling else "排班不覆盖假休"

    # 颜色映射
    type_colors = {
        "补班": "#e74c3c",
        "临修": "#8e44ad",
        "公休": "#3498db",
        "轮休": "#2ecc71",
        "假日": "#2ecc71",
        "周末": "#2ecc71",
        "工作": "#ffffff",
    }

    weekday_names_short = ["一", "二", "三", "四", "五", "六", "日"]
    # weekday_names_full = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]

    # 按月份分组周
    month_week_groups = {}
    weekday_names_full = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]

    for week in calendar_data:
        days = week.get("days", [])
        # 过滤掉 None
        real_days = [d for d in days if d.get("date")]

        if not real_days:
            continue

        first_date = real_days[0]["date"]
        first_month = parse_date(first_date).month if parse_date(first_date) else 1

        # 构建一周7个格子（可能含空）
        cell_htmls = []
        today_str = format_date(datetime.now())
        for day in days:
            if day.get("date") is None:
                cell_htmls.append('<td class="wd empty"></td>')
                continue

            date_str = day["date"]
            dt_obj = parse_date(date_str)
            day_num = dt_obj.day if dt_obj else "?"
            day_type = day.get("day_type", "工作")
            holiday_name = day.get("holiday_name", "")

            bg = type_colors.get(day_type, "#ffffff")
            text_color = "#333" if bg in ("#ffffff", "#f5f5f5") else "#fff"

            label = day_type
            if holiday_name and day_type == "假日":
                label = holiday_name

            # 排班时段条（周末显示全灰条，补班按工作日时段显示）
            slot_wd = 0 if day_type == "补班" else (dt_obj.weekday() if dt_obj else 0)
            slots = get_slots_for_weekday(slot_wd, scheduling_rules) if dt_obj else []
            timeline_html = ""
            if slots and len(slots) > 0 and day_type not in ("假日", "空"):
                timeline_html = '<div class="tl-bar">'
                # 合并相邻同色段
                merged = []
                for s in slots:
                    if not merged or merged[-1]["color"] != s.color:
                        merged.append({"color": s.color, "start": s.start, "end": s.end, "label": s.label})
                    else:
                        merged[-1]["end"] = s.end
                total_min = 24 * 60
                for seg in merged:
                    start_m = int(seg["start"].split(":")[0]) * 60 + int(seg["start"].split(":")[1])
                    end_m = int(seg["end"].split(":")[0]) * 60 + int(seg["end"].split(":")[1])
                    if end_m <= start_m:
                        end_m += 24 * 60
                    pct = (end_m - start_m) / total_min * 100
                    seg_color = _safe_css_color(seg["color"])
                    seg_title = _escape_html_text(
                        f'{seg["start"]}-{seg["end"]} {seg["label"]}'
                    )
                    timeline_html += f'<div class="tl-seg" style="width:{pct:.1f}%;background:{seg_color}" title="{seg_title}"></div>'
                timeline_html += '</div>'

            # 日程事件（按排班时段染色，补班日按工作日时段）
            day_events = schedule_by_date.get(date_str, [])
            events_html = ""
            if day_events:
                evt_parts = []
                slot_wd = 0 if day_type == "补班" else (dt_obj.weekday() if dt_obj else 0)
                for ev in day_events[:4]:
                    ev_color = get_slot_color_for_time(
                        slot_wd, ev["start_time"], scheduling_rules
                    )
                    ev_color = _safe_css_color(ev_color)
                    evt_parts.append(
                        f'<div class="evt" style="border-left:2px solid {ev_color}">'
                        f'{_escape_html_text(ev["start_time"])}-{_escape_html_text(ev["end_time"])} '
                        f'{_escape_html_text(ev["title"])}</div>'
                    )
                if len(day_events) > 4:
                    evt_parts.append(f'<div class="evt-more">+{len(day_events)-4} 项</div>')
                events_html = "".join(evt_parts)

            cell_htmls.append(
                f'<td class="{"wd-past" if date_str < today_str and day_type != "空" else ""}" style="background:{bg};color:{text_color}" data-date="{date_str}" onclick="showDayDetail(\'{date_str}\')">'
                f'<div class="wd-num">{day_num}</div>'
                f'<div class="wd-type">{_escape_html_text(label)}</div>'
                f'{timeline_html}'
                f'{events_html}'
                f'</td>'
            )

        week_start = week.get("week_start", "")
        week_end = week.get("week_end", "")
        week_number = week.get("week_number", "")

        # 计算该周所在月份分组
        month_key = month if month is not None else first_month
        if month_key not in month_week_groups:
            month_week_groups[month_key] = []

        month_week_groups[month_key].append(
            f'<tr class="wk-row">'
            f'<td class="wk-info"><div class="wk-num">第{week_number}周</div><div class="wk-range">{week_start}~{week_end}</div></td>'
            f'{"".join(cell_htmls)}'
            f'</tr>'
        )

    # 按月份顺序生成每个月的周表
    months_html = []
    wd_header = "".join(f'<th class="wd-hdr">{w}</th>' for w in weekday_names_short)

    for month in sorted(month_week_groups.keys()):
        rows = month_week_groups[month]
        months_html.append(f"""
    <div class="month-section">
      <h3>{year}年{month}月</h3>
      <table class="wk-table">
        <thead><tr><th class="wk-hdr">周次</th>{wd_header}</tr></thead>
        <tbody>{"".join(rows)}</tbody>
      </table>
    </div>""")

    # 预序列化 JS 数据（转义 </script> 防止破坏 HTML 解析）
    # 先构建排班时段数据
    sched_slots_json = {}
    day_labels = ["周一","周二","周三","周四","周五","周六","周日"]
    for wd in range(7):
        slots = get_slots_for_weekday(wd, scheduling_rules)
        sched_slots_json[str(wd)] = {
            "day": day_labels[wd],
            "slots": [{"start": s.start, "end": s.end, "label": s.label,
                       "color": _safe_css_color(s.color),
                       "is_work": s.is_work, "assignments": s.assignments}
                      for s in slots]
        }
    schedule_json_str = _serialize_json_for_inline_script(schedule_json)
    weekday_names_json = _serialize_json_for_inline_script(weekday_names_full)
    status_labels_json = _serialize_json_for_inline_script({"pending": "待完成", "completed": "已完成", "cancelled": "已取消", "missed": "已错过"})
    sched_slots_str = _serialize_json_for_inline_script(sched_slots_json)
    # 补班日期集合（弹窗中按工作日时段展示）
    comp_dates = []
    # 法定假日日期集合（弹窗中不展示排班）
    holiday_dates = []
    for week in calendar_data:
        for d in week.get("days", []):
            if d.get("day_type") == "补班" and d.get("date"):
                comp_dates.append(d["date"])
            elif d.get("day_type") == "假日" and d.get("date"):
                holiday_dates.append(d["date"])
    comp_dates_str = _serialize_json_for_inline_script(comp_dates)
    holiday_dates_str = _serialize_json_for_inline_script(holiday_dates)

    # 构建交互脚本（独立于主 f-string 以避免花括号冲突）
    modal_script = '''
<script>
var scheduleData = SD_PLACEHOLDER;
var weekdayNames = WN_PLACEHOLDER;
var statusLabels = SL_PLACEHOLDER;
var schedSlots = SS_PLACEHOLDER;
var compDates = CD_PLACEHOLDER;
var holidayDates = HD_PLACEHOLDER;

function getWeekday(dateStr) {
  var d = new Date(dateStr);
  var wd = d.getDay();
  var idx = wd === 0 ? 6 : wd - 1;
  if (compDates.indexOf(dateStr) >= 0) { return 0; }  // 补班日按周一算
  return idx;
}

function showDayDetail(dateStr) {
  var modal = document.getElementById("modalOverlay");
  var dateLabel = document.getElementById("modalDate");
  var body = document.getElementById("modalBody");
  var dt = new Date(dateStr);
  var weekday = dt.getDay();
  var wdLabel = weekdayNames[weekday === 0 ? 6 : weekday - 1];
  if (weekday === 0) { wdLabel = weekdayNames[6]; }
  dateLabel.textContent = dateStr + " (" + wdLabel + ")";
  var parts = [];

  // 排班时段表（法定假日不显示）
  var wd = getWeekday(dateStr);
  var isHoliday = holidayDates.indexOf(dateStr) >= 0;
  var sched = schedSlots[wd];
  // 只有当天有上班时段才展示排班表（全休日不显示 "00:00-23:59 休息"）
  var hasWorkSlots = false;
  if (sched && sched.slots) {
    for (var si = 0; si < sched.slots.length; si++) {
      if (sched.slots[si].is_work) { hasWorkSlots = true; break; }
    }
  }
  if (sched && sched.slots && sched.slots.length > 0 && !isHoliday && hasWorkSlots) {
    parts.push('<div class="modal-subtitle">排班时段 (' + escHtml(sched.day) + ')</div>');
    for (var i = 0; i < sched.slots.length; i++) {
      var sl = sched.slots[i];
      var dotColor = sl.is_work ? sl.color : "#95a5a6";
      var subHtml = '';
      if (sl.assignments && sl.assignments.length > 0) {
        var lines = [];
        for (var ai = 0; ai < sl.assignments.length; ai++) {
          var a = sl.assignments[ai];
          var line = '';
          if (a.position) { line += escHtml(a.position); }
          if (a.persons) { line += (line ? '  ' : '') + escHtml(a.persons); }
          if (line) { lines.push(line); }
        }
        subHtml = '<div class="sched-row-sub">' + lines.join('<br>') + '</div>';
      }
      parts.push('<div class="sched-row" style="border-left:3px solid ' + dotColor + '">' +
        '<div class="sched-row-main">' +
        '<span class="sched-time">' + escHtml(sl.start) + '-' + escHtml(sl.end) + '</span>' +
        '<span class="sched-label">' + escHtml(sl.label) + '</span>' +
        '</div>' + subHtml +
        '</div>');
    }
  }
  var events = scheduleData[dateStr];
  if (!events || events.length === 0) {
    if (parts.length === 0) {
      body.innerHTML = '<p class="modal-empty">该日暂无安排</p>';
    } else {
      body.innerHTML = parts.join("");
    }
  } else {
    parts.push('<div class="modal-subtitle">个人日程</div>');
    for (var i = 0; i < events.length; i++) {
      var e = events[i];
      var sl = statusLabels[e.status] || e.status;
      var evColor = "#888";
      if (sched && sched.slots) {
        for (var j = 0; j < sched.slots.length; j++) {
          if (sched.slots[j].start <= e.start_time && e.start_time < sched.slots[j].end) {
            evColor = sched.slots[j].is_work ? sched.slots[j].color : "#95a5a6";
            break;
          }
        }
      }
      var statusTag = '<span class="status-tag-sm status-' + e.status + '">' + escHtml(sl) + '</span>';
      var subHtml = e.description ? '<div class="sched-row-sub">' + escHtml(e.description) + '</div>' : '';
      parts.push('<div class="sched-row" style="border-left:3px solid ' + evColor + '">' +
        '<div class="sched-row-main">' +
        '<span class="sched-time">' + escHtml(e.start_time) + '-' + escHtml(e.end_time) + '</span>' +
        '<span class="sched-label">' + escHtml(e.title) + '</span>' +
        statusTag +
        '</div>' + subHtml +
        '</div>');
    }
    body.innerHTML = parts.join('');
  }
  modal.classList.add("show");
}
function closeModal() {
  document.getElementById("modalOverlay").classList.remove("show");
}
function escHtml(s) { return (s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }
document.addEventListener("keydown", function(e) {
  if (e.key === "Escape") closeModal();
});
</script>'''
    modal_script = modal_script.replace('CD_PLACEHOLDER', comp_dates_str)
    modal_script = modal_script.replace('HD_PLACEHOLDER', holiday_dates_str)
    modal_script = modal_script.replace('SD_PLACEHOLDER', schedule_json_str)
    modal_script = modal_script.replace('WN_PLACEHOLDER', weekday_names_json)
    modal_script = modal_script.replace('SL_PLACEHOLDER', status_labels_json)
    modal_script = modal_script.replace('SS_PLACEHOLDER', sched_slots_str)

    html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{scope_label}排班周历 · {base_type_label}</title>
<style>
* {{ margin:0; padding:0; box-sizing:border-box; }}
body {{
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  background: linear-gradient(135deg, #f5f0ff 0%, #e8f4f8 100%);
  color: #333; padding: 20px;
}}
.header {{
  background: linear-gradient(135deg, #9b59b6 0%, #3498db 100%);
  color: #fff; border-radius: 16px; padding: 24px 30px; margin-bottom: 20px;
  box-shadow: 0 4px 20px rgba(155, 89, 182, 0.3);
}}
.header h1 {{ font-size: 24px; margin-bottom: 6px; }}
.header p {{ opacity: 0.9; font-size: 14px; }}
.stats {{
  display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 20px;
}}
.stat-card {{
  background: #fff; border-radius: 10px; padding: 12px 18px;
  box-shadow: 0 2px 8px rgba(0,0,0,0.06); text-align: center; flex: 1; min-width: 90px;
}}
.stat-card .num {{ font-size: 22px; font-weight: 700; color: #3498db; }}
.stat-card .label {{ font-size: 11px; color: #888; margin-top: 2px; }}
.month-section {{
  background: #fff; border-radius: 12px; padding: 16px; margin-bottom: 16px;
  box-shadow: 0 2px 8px rgba(0,0,0,0.06);
}}
.month-section h3 {{ font-size: 15px; color: #555; margin-bottom: 10px; }}
.wk-table {{ width: 100%; border-collapse: collapse; table-layout: fixed; }}
.wk-table th {{ font-size: 11px; color: #888; padding: 4px; text-align: center; font-weight: 400; }}
.wk-table td {{
  padding: 4px 3px; font-size: 11px; text-align: center; vertical-align: top;
  border: 1px solid #f0f0f0; border-radius: 4px; height: 80px;
}}
.wk-hdr {{ width: 80px; font-size: 11px; text-align: center; color: #888; }}
.wd-hdr {{ font-size: 11px; text-align: center; color: #888; padding: 4px; }}
.wk-info {{ width: 80px; text-align: center; vertical-align: middle; font-size: 10px; color: #888; border: none !important; }}
.wk-num {{ font-weight: 600; color: #555; font-size: 11px; }}
.wk-range {{ font-size: 9px; color: #aaa; margin-top: 2px; }}
.wd-num {{ font-weight: 600; font-size: 12px; }}
.wd-type {{ font-size: 9px; margin-top: 1px; }}
.evt {{ font-size: 9px; text-align: left; padding: 1px 2px; margin-top: 1px;
       background: rgba(255,255,255,0.45); border-radius: 2px;
       white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
.evt-more {{ font-size: 8px; text-align: center; color: #888; margin-top: 1px; }}
.tl-bar {{ display: flex; height: 6px; border-radius: 2px; overflow: hidden; margin: 2px 0; width: 100%; }}
.tl-seg {{ height: 100%; min-width: 1px; flex-shrink: 0; }}
.evt {{ font-size: 9px; text-align: left; padding: 1px 3px; margin-top: 1px;
       background: rgba(255,255,255,0.45); border-radius: 2px;
       white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
td.empty {{ background: #fafafa; border-color: #f5f5f5; }}
td.wd-past {{ opacity: 0.5; }}
td[cursor] {{ cursor: pointer; }}
/* 弹窗 */
.modal-overlay {{
  display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.4);
  z-index: 1000; justify-content: center; align-items: center;
}}
.modal-overlay.show {{ display: flex; }}
.modal-content {{
  background: #fff; border-radius: 16px; width: 90%; max-width: 520px;
  max-height: 80vh; overflow-y: auto; box-shadow: 0 8px 40px rgba(0,0,0,0.15);
}}
.modal-header {{
  display: flex; justify-content: space-between; align-items: center;
  padding: 20px 24px 0; position: sticky; top: 0; background: #fff; z-index: 1;
}}
.modal-header h3 {{ font-size: 18px; color: #444; }}
.modal-close {{
  font-size: 28px; color: #aaa; cursor: pointer; line-height: 1;
}}
.modal-close:hover {{ color: #333; }}
.modal-body {{ padding: 16px 24px 24px; }}
.modal-empty {{ text-align: center; color: #aaa; font-size: 14px; padding: 30px 0; }}
.evt-count {{ font-size: 13px; color: #888; margin-bottom: 12px; }}
.evt-card {{
  background: #f8f6ff; border-radius: 10px; padding: 14px 16px; margin-bottom: 10px;
  border-left: 4px solid #9b59b6;
}}
.evt-card-time {{ font-size: 13px; color: #9b59b6; font-weight: 600; margin-bottom: 4px; }}
.evt-card-title {{ font-size: 15px; font-weight: 600; color: #333; margin-bottom: 4px; }}
.evt-card-desc {{ font-size: 13px; color: #888; margin-bottom: 6px; }}
.evt-card-tags {{ display: flex; gap: 6px; flex-wrap: wrap; }}
.evt-tag {{ display: inline-block; padding: 2px 8px; border-radius: 8px; font-size: 11px; }}
.cat-tag {{ background: #e8f4fd; color: #2980b9; }}
.status-tag {{ background: #fef9e7; color: #f39c12; }}
.status-completed {{ background: #eafaf1; color: #2ecc71; }}
.status-cancelled {{ background: #fdedec; color: #e74c3c; }}
.status-missed {{ background: #fef0e6; color: #d35400; }}
.modal-subtitle {{ font-size: 14px; font-weight: 600; color: #555; margin: 14px 0 6px; }}
.sched-row {{
  margin-bottom: 6px; background: #f8f8fa; border-radius: 6px; padding: 6px 10px; font-size: 13px;
}}
.sched-row-main {{
  display: flex; align-items: center; gap: 8px;
}}
.sched-row-sub {{
  font-size: 12px; color: #999; padding: 2px 0 0 0; margin-left: 10px;
}}
.sched-time {{ color: #555; font-weight: 500; min-width: 105px; }}
.sched-label {{ color: #777; }}
.sched-persons {{ color: #999; font-size: 12px; margin-left: auto; }}
.sched-desc {{ font-size: 12px; color: #999; padding: 2px 10px 6px 13px; }}
.status-tag-sm {{ font-size: 11px; padding: 1px 6px; border-radius: 6px; margin-left: auto; white-space: nowrap; }}
.status-tag-sm.status-pending {{ background: #fef9e7; color: #f39c12; }}
.status-tag-sm.status-completed {{ background: #eafaf1; color: #2ecc71; }}
.status-tag-sm.status-cancelled {{ background: #fdedec; color: #e74c3c; }}
.status-tag-sm.status-missed {{ background: #fef0e6; color: #d35400; }}
.legend {{
  background: #fff; border-radius: 12px; padding: 12px 20px; margin-bottom: 16px;
  box-shadow: 0 2px 8px rgba(0,0,0,0.06);
}}
.legend h3 {{ font-size: 13px; color: #555; margin-bottom: 6px; }}
.legend-items {{ display: flex; flex-wrap: wrap; gap: 10px; }}
.legend-item {{ display: flex; align-items: center; gap: 4px; font-size: 12px; }}
.legend-color {{ width: 14px; height: 14px; border-radius: 3px; display: inline-block; }}
</style>
</head>
<body>
<div class="header">
  <h1>{scope_label} 排班周历 · {base_type_label}</h1>
  <p>显示 {len(calendar_data)} 周 | 全年工作日 {summary['total_workdays']} 天 | 全年休息日 {summary['total_holidays']} 天{f' | 日程 {schedule_count} 项' if embed_schedule else ''}</p>
</div>

<div class="legend">
  <h3>图例</h3>
  <div class="legend-items">
    <span class="legend-item"><span class="legend-color" style="background:#2ecc71"></span> 法定假休</span>
    <span class="legend-item"><span class="legend-color" style="background:#e74c3c"></span> 补班</span>
    <span class="legend-item"><span class="legend-color" style="background:#8e44ad"></span> 临修</span>
    <span class="legend-item"><span class="legend-color" style="background:#3498db"></span> 公休</span>
    <span class="legend-item"><span class="legend-color" style="background:#2ecc71"></span> 法定假休/轮休</span>
    <span class="legend-item"><span class="legend-color" style="background:#95a5a6"></span> 周末</span>
    <span class="legend-item"><span class="legend-color" style="background:#ffffff;border:1px solid #ddd"></span> 工作日</span>
  </div>
</div>

<div class="stats">
  <div class="stat-card"><div class="num">{summary['total_days']}</div><div class="label">全年总天数</div></div>
  <div class="stat-card"><div class="num">{summary['total_workdays']}</div><div class="label">全年工作日</div></div>
  <div class="stat-card"><div class="num">{summary['total_holidays']}</div><div class="label">全年休息日</div></div>
  <div class="stat-card"><div class="num">{summary['holiday_count']}</div><div class="label">法定假日</div></div>
  <div class="stat-card"><div class="num">{summary['compensatory_count']}</div><div class="label">补班日</div></div>
  <div class="stat-card"><div class="num">{summary['rotation_count']}</div><div class="label">轮休日</div></div>
  <div class="stat-card"><div class="num">{summary['gongxiu_count']}</div><div class="label">公休</div></div>
  <div class="stat-card"><div class="num">{summary['linxiu_count']}</div><div class="label">临修</div></div>
</div>

{"".join(months_html)}

<!-- 日程详情弹窗 -->
<div class="modal-overlay" id="modalOverlay" onclick="closeModal()">
  <div class="modal-content" onclick="event.stopPropagation()">
    <div class="modal-header">
      <h3 id="modalDate"></h3>
      <span class="modal-close" onclick="closeModal()">&times;</span>
    </div>
    <div class="modal-body" id="modalBody">
      <p class="modal-empty">点击日期查看日程详情</p>
    </div>
  </div>
</div>

{modal_script}
</body>
</html>"""
    return html


def export_schedule_table(year: int = None, mode: str = "week",
                          date_from: str = None, date_to: str = None) -> str:
    """
    导出排班表 HTML（按周或按月分组，支持日期范围过滤）

    参数:
        year: 年份
        mode: "week" 按周分组 / "month" 按月分组
        date_from: 起始日期 YYYY-MM-DD（可选，默认年初）
        date_to: 结束日期 YYYY-MM-DD（可选，默认年末）
    """
    if year is None:
        year = datetime.now().year

    calendar_data = generate_weekly_calendar(year)
    weekday_names = ["周一","周二","周三","周四","周五","周六","周日"]
    scheduling_rules = load_scheduling_rules()

    from_dt = parse_date(date_from) if date_from else datetime(year, 1, 1)
    to_dt = parse_date(date_to) if date_to else datetime(year, 12, 31)

    # build all rows with week/month info
    all_rows = []  # [(date, wd_label, label, time, pos, per, week_num, month_num)]
    for w in calendar_data:
        wn = w.get("week_number")
        for d in w.get("days", []):
            ds = d.get("date", "")
            if not ds:
                continue
            dt = parse_date(ds)
            if not dt or dt < from_dt or dt > to_dt:
                continue
            wd_label = weekday_names[dt.weekday()]
            day_type = d.get("day_type", "工作")
            slot_wd = 0 if day_type == "补班" else dt.weekday()
            slots = get_slots_for_weekday(slot_wd, scheduling_rules)
            for s in slots:
                if not s.is_work:
                    continue
                time_str = f"{s.start}-{s.end}"
                if s.assignments:
                    for a in s.assignments:
                        pos_display = a.get("position", "") or "—"
                        per_display = a.get("persons", "") or "—"
                        all_rows.append((ds, wd_label, s.label, time_str, pos_display, per_display, wn, dt.month))
                else:
                    all_rows.append((ds, wd_label, s.label, time_str, "—", "—", wn, dt.month))

    all_rows.sort(key=lambda r: r[0])

    # 按 mode 分组
    if mode == "month":
        groups = {}
        for r in all_rows:
            m = r[7]
            groups.setdefault(m, []).append(r)
        group_keys = sorted(groups.keys())
        group_label = lambda k: f"{year}年{k}月"
    else:  # week
        groups = {}
        for r in all_rows:
            w = r[6]
            groups.setdefault(w, []).append(r)
        group_keys = sorted(groups.keys())
        group_label = lambda k: f"{year}年 第{k}周"

    # date range label
    range_label = ""
    if date_from and date_to:
        range_label = f" · {date_from} ~ {date_to}"
    elif date_from:
        range_label = f" · 从 {date_from}"
    elif date_to:
        range_label = f" · 至 {date_to}"

    html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>排班表 · {year}年 · {'按周' if mode=='week' else '按月'}{range_label}</title>
<style>
* {{ margin:0; padding:0; box-sizing:border-box; }}
body {{
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  background: linear-gradient(135deg, #f5f0ff 0%, #e8f4f8 100%);
  padding: 20px; color: #333;
}}
.header {{
  background: linear-gradient(135deg, #9b59b6 0%, #3498db 100%);
  color: #fff; border-radius: 16px; padding: 24px 30px; margin-bottom: 20px;
  box-shadow: 0 4px 20px rgba(155,89,182,0.3);
}}
.header h1 {{ font-size: 24px; margin-bottom: 4px; }}
.header p {{ opacity: 0.9; font-size: 13px; }}
.section {{ margin-bottom: 24px; }}
.section-title {{
  font-size: 16px; font-weight: 600; color: #555; margin-bottom: 8px;
  padding: 8px 14px; background: #f0e6ff; border-radius: 8px;
}}
table {{ width: 100%; border-collapse: collapse; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 12px rgba(0,0,0,0.08); margin-bottom: 16px; }}
th {{ background: #f0e6ff; padding: 10px 10px; font-size: 13px; font-weight: 600; color: #555; text-align: left; }}
td {{ padding: 8px 10px; font-size: 13px; border-bottom: 1px solid #f0f0f0; }}
tr:last-child td {{ border-bottom: none; }}
tr:hover td {{ background: #f8f6ff; }}
.date-cell {{ font-weight: 600; color: #333; }}
.wd-cell {{ color: #888; }}
.shift-cell {{ font-weight: 500; color: #2980b9; }}
.time-cell {{ font-family: monospace; color: #555; }}
.pos-cell {{ color: #666; }}
.per-cell {{ color: #777; }}
.empty-row td {{ color: #aaa; text-align: center; padding: 30px; }}
</style>
</head>
<body>
<div class="header">
  <h1>排班表 · {year}年 · {'按周' if mode=='week' else '按月'}{range_label}</h1>
  <p>共 {len(all_rows)} 条排班记录 · {len(group_keys)} {'周' if mode=='week' else '月'}</p>
</div>
"""
    for gk in group_keys:
        rows = groups[gk]
        label = _escape_html_text(group_label(gk))
        html += f'<div class="section"><div class="section-title">{label}</div>\n'
        html += '<table><thead><tr><th>日期</th><th>星期</th><th>班次</th><th>时段</th><th>岗位</th><th>人员</th></tr></thead><tbody>\n'
        for r in rows:
            date_cell, weekday_cell, shift_cell, time_cell, position_cell, persons_cell = (
                _escape_html_text(value) for value in r[:6]
            )
            html += (
                f'<tr><td class="date-cell">{date_cell}</td>'
                f'<td class="wd-cell">{weekday_cell}</td>'
                f'<td class="shift-cell">{shift_cell}</td>'
                f'<td class="time-cell">{time_cell}</td>'
                f'<td class="pos-cell">{position_cell}</td>'
                f'<td class="per-cell">{persons_cell}</td></tr>\n'
            )
        html += '</tbody></table></div>\n'

    if not group_keys:
        html += '<div class="section"><div class="empty-row">暂无排班记录</div></div>'

    html += '</body>\n</html>'
    return html


def generate_schedule_html() -> str:
    """
    导出个人日程为 HTML

    按日期分组展示所有非已取消日程
    """
    events, _ = load_schedule_events()
    active_events = [e for e in events if e.status != "cancelled"]

    if not active_events:
        return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>个人日程</title>
<style>body{{font-family:'Segoe UI','PingFang SC',sans-serif;background:linear-gradient(135deg,#f5f0ff 0%,#e8f4f8 100%);padding:40px;}}</style>
</head>
<body><h2>暂无日程安排</h2></body></html>"""

    # 按日期分组
    from collections import defaultdict
    by_date = defaultdict(list)
    for e in active_events:
        by_date[e.date].append(e)

    sorted_dates = sorted(by_date.keys())
    weekday_names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]

    status_labels = {"pending": "待完成", "completed": "已完成", "cancelled": "已取消", "missed": "已错过"}
    status_colors = {"pending": "#f39c12", "completed": "#2ecc71", "cancelled": "#e74c3c", "missed": "#d35400"}

    event_rows = []
    for date_str in sorted_dates:
        dt = parse_date(date_str)
        weekday = weekday_names[dt.weekday()] if dt else ""
        display_date = f"{date_str} ({weekday})"

        day_events = sorted(by_date[date_str], key=lambda x: x.start_time)
        for e in day_events:
            sc = status_colors.get(e.status, "#888")
            sl = status_labels.get(e.status, e.status)
            category_class = e.category if e.category in {"工作", "会议", "个人", "其他"} else "其他"
            event_rows.append(f"""
    <tr>
      <td class="date-cell">{_escape_html_text(display_date)}</td>
      <td>{_escape_html_text(e.start_time)}-{_escape_html_text(e.end_time)}</td>
      <td><strong>{_escape_html_text(e.title)}</strong></td>
      <td>{_escape_html_text(e.description)}</td>
      <td><span class="tag cat-{category_class}">{_escape_html_text(e.category)}</span></td>
      <td><span class="tag status-{e.status}" style="background:{sc}20;color:{sc}">{sl}</span></td>
    </tr>""")

    html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>个人日程安排</title>
<style>
* {{ margin:0; padding:0; box-sizing:border-box; }}
body {{
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  background: linear-gradient(135deg, #f5f0ff 0%, #e8f4f8 100%);
  color: #333; padding: 20px;
}}
.header {{
  background: linear-gradient(135deg, #9b59b6 0%, #3498db 100%);
  color: #fff; border-radius: 16px; padding: 24px 30px; margin-bottom: 20px;
  box-shadow: 0 4px 20px rgba(155, 89, 182, 0.3);
}}
.header h1 {{ font-size: 24px; }}
.header p {{ opacity: 0.9; font-size: 14px; margin-top: 4px; }}
table {{ width: 100%; border-collapse: collapse; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,0.08); }}
th {{ background: #f8f4ff; padding: 12px 16px; text-align: left; font-size: 13px; color: #666; font-weight: 600; }}
td {{ padding: 10px 16px; border-bottom: 1px solid #f0f0f0; font-size: 13px; }}
tr:last-child td {{ border-bottom: none; }}
.date-cell {{ white-space: nowrap; color: #555; }}
.tag {{ display: inline-block; padding: 2px 8px; border-radius: 10px; font-size: 12px; }}
.cat-工作 {{ background: #e8f4fd; color: #2980b9; }}
.cat-会议 {{ background: #fef3e2; color: #e67e22; }}
.cat-个人 {{ background: #e8f8e8; color: #27ae60; }}
.cat-其他 {{ background: #f0f0f0; color: #666; }}
.status-pending {{ background: #fef9e7; color: #f39c12; }}
.status-completed {{ background: #eafaf1; color: #2ecc71; }}
.status-cancelled {{ background: #fdedec; color: #e74c3c; }}
.status-missed {{ background: #fef0e6; color: #d35400; }}
</style>
</head>
<body>
<div class="header">
  <h1>个人日程安排</h1>
  <p>共 {len(active_events)} 条日程</p>
</div>
<table>
<thead>
  <tr><th>日期</th><th>时间</th><th>标题</th><th>描述</th><th>分类</th><th>状态</th></tr>
</thead>
<tbody>
{"".join(event_rows)}
</tbody>
</table>
</body>
</html>"""
    return html

def sync_year(year: int, source_year: int = None) -> Dict:
    """将指定年份的假日/补班数据同步到目标年份（保留月日）"""
    if source_year is None:
        source_year = year - 1

    result = {"holidays_synced": 0, "compensatory_synced": 0, "errors": []}

    source_holidays, _ = load_holiday_intervals(source_year)
    new_holidays = []
    for h in source_holidays:
        parts = h.start.split('-')
        if len(parts) == 3:
            new_start = f"{year}-{parts[1]}-{parts[2]}"
        else:
            new_start = h.start
            result["errors"].append(f"日期格式错误: {h.start}")

        parts = h.end.split('-')
        if len(parts) == 3:
            new_end = f"{year}-{parts[1]}-{parts[2]}"
        else:
            new_end = h.end

        new_holidays.append(HolidayInterval(
            name=h.name, start=new_start, end=new_end, note=h.note
        ))
        result["holidays_synced"] += 1

    save_holiday_intervals(year, new_holidays)

    source_comp, _ = load_compensatory_days(source_year)
    new_comp = []
    for c in source_comp:
        parts = c.date.split('-')
        if len(parts) == 3:
            new_date = f"{year}-{parts[1]}-{parts[2]}"
            new_comp.append(CompensatoryDay(date=new_date, note=c.note))
            result["compensatory_synced"] += 1
        else:
            result["errors"].append(f"日期格式错误: {c.date}")

    save_compensatory_days(year, new_comp)

    return result


# ============================================================
# 规则确认表
# ============================================================

def export_rules_table(year: int = None) -> str:
    """
    导出规则确认表（供用户核对配置）

    包含:
    1. 周末规则配置
    2. 法定节假日列表
    3. 补班日列表
    4. 轮休配置
    5. 特殊休息（公休/临修）
    6. 冲突检查
    7. 年度统计摘要（修复 52 周硬编码 + 节假周末重复扣除）
    """
    if year is None:
        year = datetime.now().year

    python_weekday_map = {
        0: "周一", 1: "周二", 2: "周三", 3: "周四",
        4: "周五", 5: "周六", 6: "周日"
    }
    config_weekday_map = {
        0: "周日", 1: "周一", 2: "周二", 3: "周三",
        4: "周四", 5: "周五", 6: "周六"
    }

    # 加载数据
    holiday_intervals, _ = load_holiday_intervals(year)
    compensatory_days, _ = load_compensatory_days(year)
    weekend_config = load_weekend_config()
    rotation_configs, _ = load_rotation_configs()
    special_rests, _ = load_special_rests()

    # 生成所有集合
    holidays_set = generate_holiday_set(holiday_intervals)
    compensatory_set = generate_compensatory_set(compensatory_days)
    weekend_set, rotation_is_base = get_effective_weekend_set(
        weekend_config, rotation_configs
    )
    rotation_skip, rotation_noskip = generate_all_rotation_days(year, rotation_configs, holidays_set)
    gongxiu_set, linxiu_set = get_special_rest_dates(special_rests)

    # 节假日详情
    holidays_detail = []
    total_holiday_days_sum = 0
    for interval in holiday_intervals:
        start_dt = parse_date(interval.start)
        end_dt = parse_date(interval.end)
        if start_dt and end_dt:
            days = (end_dt - start_dt).days + 1
            total_holiday_days_sum += days
            holidays_detail.append({
                "name": interval.name,
                "start": interval.start,
                "end": interval.end,
                "days": days,
                "note": interval.note
            })

    # 补班日详情
    comp_detail = []
    for comp in compensatory_days:
        comp_dt = parse_date(comp.date)
        weekday = python_weekday_map[comp_dt.weekday()] if comp_dt else "未知"
        comp_detail.append({"date": comp.date, "weekday": weekday, "note": comp.note})

    # 轮休概要
    total_rotation = len(rotation_skip | rotation_noskip)

    # 特殊休息概要
    total_gongxiu = len(gongxiu_set)
    total_linxiu = len(linxiu_set)

    # ═══ 修复：遍历实际日期计算周末天数，避免 52 周硬编码和节假日重复扣除 ═══
    actual_weekend_days = 0
    for d in get_all_dates_of_year(year):
        date_str = format_date(d)
        if d.weekday() in weekend_set:
            # 只计既不是假日也不是补班的日子
            if date_str not in holidays_set and date_str not in compensatory_set:
                actual_weekend_days += 1

    # 计算统计
    total = calculate_total_workdays(
        year, holiday_intervals, compensatory_days, weekend_config,
        rotation_configs, special_rests
    )

    # 构建输出
    lines = []
    lines.append("=" * 70)
    lines.append(f"{year}年 规则配置确认表")
    lines.append("=" * 70)

    # 1. 周末规则
    lines.append("\n[周末规则配置]")
    lines.append("-" * 40)
    if weekend_config.weekends == [0, 6]:
        lines.append("  休息日: 周六、周日 (标准双休)")
    elif weekend_config.weekends == [5, 6]:
        lines.append("  休息日: 周五、周六")
    elif weekend_config.weekends == [0, 1]:
        lines.append("  休息日: 周日、周一")
    elif len(weekend_config.weekends) == 1:
        lines.append(f"  休息日: {config_weekday_map.get(weekend_config.weekends[0], '未知')} (单休)")
    else:
        rest_days = [config_weekday_map.get(w, str(w)) for w in weekend_config.weekends]
        lines.append(f"  休息日: {', '.join(rest_days)}")
    if rotation_is_base:
        lines.append("  生效方式: 启用的轮休取代普通周末，法定假日和补班规则仍保留")

    # 2. 法定节假日
    lines.append("\n[法定节假日]")
    lines.append("-" * 40)
    if not holidays_detail:
        lines.append("  - 未配置！请使用 import_holidays() 导入")
    else:
        lines.append(f"  共 {len(holidays_detail)} 个假期，区间总计 {total_holiday_days_sum} 天 (实际 {len(holidays_set)} 天)\n")
        lines.append(f"  {'假期名称':<12} {'开始日期':<12} {'结束日期':<12} {'天数':<6} {'备注'}")
        lines.append("  " + "-" * 52)
        for h in holidays_detail:
            note = h["note"] if h["note"] else "-"
            lines.append(f"  {h['name']:<12} {h['start']:<12} {h['end']:<12} {h['days']:<6} {note}")

    # 3. 补班日
    lines.append("\n[补班日（需要上班）]")
    lines.append("-" * 40)
    if not comp_detail:
        lines.append("  - 无补班日安排")
    else:
        lines.append(f"  共 {len(comp_detail)} 天需要上班\n")
        lines.append(f"  {'日期':<14} {'星期':<8} {'备注'}")
        lines.append("  " + "-" * 40)
        for c in comp_detail:
            note = c["note"] if c["note"] else "-"
            lines.append(f"  {c['date']:<14} {c['weekday']:<8} {note}")

    # 4. 轮休配置
    lines.append("\n[轮休配置]")
    lines.append("-" * 40)
    if not rotation_configs:
        lines.append("  - 未配置轮休")
    else:
        enabled_count = sum(1 for c in rotation_configs if c.enabled)
        lines.append(f"  共 {len(rotation_configs)} 个配置，其中 {enabled_count} 个启用，共 {total_rotation} 个轮休日\n")
        for c in rotation_configs:
            mode_text = "跳过法定假" if c.skip_holidays else "不跳过法定假"
            status_icon = "启用" if c.enabled else "停用"
            lines.append(f"  [{c.id}] {c.name} ({status_icon})")
            lines.append(f"      起始: {c.start_date} | 周期: {c.cycle_days}天 | 工作: {c.work_days}天 | 休息: {c.rest_days}天 | 模式: {mode_text}")

    # 5. 特殊休息
    lines.append("\n[特殊休息]")
    lines.append("-" * 40)
    if not special_rests:
        lines.append("  - 未配置特殊休息")
    else:
        lines.append(f"  公休: {total_gongxiu} 天, 临修: {total_linxiu} 天\n")
        for r in special_rests:
            if r.date:
                range_info = r.date
            else:
                range_info = f"{r.start_date} ~ {r.end_date}"
            reason = f" - {r.reason}" if r.reason else ""
            lines.append(f"  [{r.id}] {r.type} | {range_info}{reason}")

    # 6. 冲突检查
    conflicts_holiday_comp = holidays_set & compensatory_set
    conflicts_rotation_holiday = rotation_noskip & holidays_set
    total_conflicts = len(conflicts_holiday_comp) + len(conflicts_rotation_holiday)

    if total_conflicts > 0:
        lines.append("\n[配置冲突警告]")
        lines.append("-" * 40)
        if conflicts_holiday_comp:
            lines.append("  以下日期同时存在于节假日和补班日中（以补班日为准）：")
            for date in sorted(conflicts_holiday_comp):
                dt = parse_date(date)
                weekday = python_weekday_map.get(dt.weekday(), "") if dt else ""
                lines.append(f"    {date} ({weekday})")
        if conflicts_rotation_holiday:
            lines.append("  以下轮休日(noskip模式)与法定假日重叠：")
            for date in sorted(conflicts_rotation_holiday):
                dt = parse_date(date)
                weekday = python_weekday_map.get(dt.weekday(), "") if dt else ""
                lines.append(f"    {date} ({weekday})")

    # 7. 年度统计摘要
    lines.append("\n[年度统计摘要]")
    lines.append("-" * 40)
    lines.append(f"  年度总天数:         {total.get('total_days', 'N/A')} 天")
    lines.append(f"  工作日天数:         {total.get('total_workdays', 'N/A')} 天")
    lines.append(f"  休息日天数:         {total.get('total_holidays', 'N/A')} 天")
    lines.append(f"  法定假日天数:       {total.get('holiday_count', 'N/A')} 天")
    lines.append(f"  补班日天数:         {total.get('compensatory_count', 'N/A')} 天")
    lines.append(f"  轮休日天数:         {total.get('rotation_count', 'N/A')} 天")
    lines.append(f"  公休天数:           {total.get('gongxiu_count', 'N/A')} 天")
    lines.append(f"  临修天数:           {total.get('linxiu_count', 'N/A')} 天")
    lines.append(f"  有效周末休息天数:   {actual_weekend_days} 天")

    # 8. 核对提示
    lines.append("\n" + "=" * 70)
    lines.append("请核对以上配置是否正确！")
    lines.append("   如有疏漏或错误，请使用相应命令修改配置")
    lines.append("=" * 70)

    return "\n".join(lines)


# ============================================================
# CLI入口
# ============================================================

def _parse_cli_bool(value: str) -> bool:
    normalized = value.strip().lower()
    if normalized in ("true", "1", "yes"):
        return True
    if normalized in ("false", "0", "no"):
        return False
    raise argparse.ArgumentTypeError("应为 true/false、1/0 或 yes/no")


def _write_text_atomic(output: str, content: str) -> dict:
    """将生成内容原子写入目标文件，并返回可供代理核验的元数据。"""
    target = Path(output).expanduser()
    if not target.is_absolute():
        target = Path.cwd() / target
    target = target.resolve()
    target.parent.mkdir(parents=True, exist_ok=True)

    fd, temp_name = tempfile.mkstemp(
        prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent)
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, target)
    except Exception:
        try:
            os.close(fd)
        except OSError:
            pass
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise

    return {
        "status": "written",
        "output": str(target),
        "bytes": len(content.encode("utf-8")),
    }


def build_cli_parser() -> argparse.ArgumentParser:
    """构建实际执行使用的 CLI 解析器。"""
    current_year = datetime.now().year
    parser = argparse.ArgumentParser(
        prog="workday_calendar.py",
        description="管理法定假日、轮休、年度工日和排班周历",
        allow_abbrev=False,
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {VERSION}")
    commands = parser.add_subparsers(dest="command", metavar="COMMAND")

    rules_parser = commands.add_parser("rules", help="导出规则确认表")
    rules_parser.add_argument("year", nargs="?", type=int, default=current_year)

    add_parser = commands.add_parser("add", help="添加个人日程")
    add_parser.add_argument("date")
    add_parser.add_argument("start_time")
    add_parser.add_argument("end_time")
    add_parser.add_argument("title")
    add_parser.add_argument("description", nargs="?", default="")
    add_parser.add_argument("category", nargs="?", default="工作")

    import_schedule = commands.add_parser("import-schedule", help="从标准 JSON 模板批量导入个人日程")
    import_schedule.add_argument("template_json", nargs="?")
    import_schedule.add_argument("--file", help="包含 {\"events\": [...]} 的 JSON 文件路径")
    import_schedule.add_argument("--dry-run", action="store_true", help="只预检（校验/查重/冲突）不写入")

    list_parser = commands.add_parser("list", help="列出某日日程")
    list_parser.add_argument("date", nargs="?")

    delete_parser = commands.add_parser("delete", help="删除个人日程")
    delete_parser.add_argument("event_id")

    update_parser = commands.add_parser("update", help="更新个人日程")
    update_parser.add_argument("event_id")
    update_parser.add_argument("--title")
    update_parser.add_argument("--date")
    update_parser.add_argument("--start", dest="start_time")
    update_parser.add_argument("--end", dest="end_time")
    update_parser.add_argument("--desc", dest="description")
    update_parser.add_argument("--category")
    update_parser.add_argument("--status")

    free_parser = commands.add_parser("free", help="查找空闲时间")
    free_parser.add_argument("date", nargs="?")
    free_parser.add_argument("start_time", nargs="?", default="09:00")
    free_parser.add_argument("end_time", nargs="?", default="18:00")

    schedule_parser = commands.add_parser("schedule", help="生成近期日程列表")
    schedule_parser.add_argument("days", nargs="?", type=int, default=7)
    commands.add_parser("today", help="生成今天及后续七天日程")

    calculate_parser = commands.add_parser("calculate", help="计算年度工日")
    calculate_parser.add_argument("year", nargs="?", type=int, default=current_year)
    calculate_parser.add_argument("--output", help="原子写入 JSON 文件")

    calendar_parser = commands.add_parser("calendar", help="生成全年、单月或日期范围周历")
    calendar_parser.add_argument("year", nargs="?", type=int, default=current_year)
    calendar_parser.add_argument("--month", type=int, choices=range(1, 13))
    calendar_parser.add_argument("--date-from")
    calendar_parser.add_argument("--date-to")
    calendar_parser.add_argument("--format", choices=("json", "html"), default="json")
    calendar_parser.add_argument("--output", help="原子写入目标文件")

    sync_holiday_parser = commands.add_parser("sync-cn-holidays", help="从中国政府网同步法定假日")
    sync_holiday_parser.add_argument("year", type=int)

    sync_parser = commands.add_parser("sync", help="复制其他年份的规则")
    sync_parser.add_argument("year", nargs="?", type=int, default=current_year)
    sync_parser.add_argument("source_year", nargs="?", type=int)

    init_parser = commands.add_parser("init", help="初始化年度法定假日数据")
    init_parser.add_argument("year", nargs="?", type=int, default=current_year)

    rotation_parser = commands.add_parser("rotation", help="管理轮休")
    rotation_commands = rotation_parser.add_subparsers(dest="rotation_command", required=True)
    rotation_add = rotation_commands.add_parser("add", help="添加轮休配置")
    rotation_add.add_argument("name")
    rotation_add.add_argument("start_date")
    rotation_add.add_argument("cycle_days", type=int)
    rotation_add.add_argument("work_days", nargs="?", type=int)
    skip_group = rotation_add.add_mutually_exclusive_group()
    skip_group.add_argument("--skip", dest="skip_holidays", action="store_true")
    skip_group.add_argument("--noskip", dest="skip_holidays", action="store_false")
    rotation_add.set_defaults(skip_holidays=True)
    rotation_commands.add_parser("list", help="列出轮休配置")
    rotation_delete = rotation_commands.add_parser("delete", help="删除轮休配置")
    rotation_delete.add_argument("rotation_id")
    rotation_generate = rotation_commands.add_parser("generate", help="生成轮休日")
    rotation_generate.add_argument("year", nargs="?", type=int, default=current_year)

    special_parser = commands.add_parser("special", help="管理公休和临修")
    special_commands = special_parser.add_subparsers(dest="special_command", required=True)
    special_add = special_commands.add_parser("add", help="添加公休或临修")
    special_add.add_argument("rest_type", choices=("公休", "临修"))
    special_add.add_argument("--date")
    special_add.add_argument("--start-date")
    special_add.add_argument("--end-date")
    special_add.add_argument("--reason", default="")
    special_list = special_commands.add_parser("list", help="列出特殊休息")
    special_list.add_argument("filter_type", nargs="?", choices=("公休", "临修"))
    special_delete = special_commands.add_parser("delete", help="删除特殊休息")
    special_delete.add_argument("rest_id")

    sched_parser = commands.add_parser("sched", help="管理排班时段规则")
    sched_commands = sched_parser.add_subparsers(dest="sched_command", required=True)
    sched_commands.add_parser("view", help="查看排班时段规则")
    sched_set = sched_commands.add_parser("set", help="设置某天排班时段")
    sched_set.add_argument("weekday", type=int, choices=range(0, 7))
    sched_set.add_argument("slots", nargs="+")

    config_parser = commands.add_parser("config", help="查看或更新配置")
    config_commands = config_parser.add_subparsers(dest="config_command")
    config_set = config_commands.add_parser("set", help="更新配置")
    config_set.add_argument("--use-scheduling", type=_parse_cli_bool)
    config_set.add_argument("--auto-complete", type=_parse_cli_bool)

    export_rules = commands.add_parser("export-rules-template", help="导出标准化规则模板")
    export_rules.add_argument("year", nargs="?", type=int, default=current_year)

    import_rules = commands.add_parser("import-rules", help="导入用户提供的规则模板")
    import_rules.add_argument("template_json", nargs="?")
    import_rules.add_argument("--file")

    auto_parser = commands.add_parser("auto", help="管理定时任务")
    auto_commands = auto_parser.add_subparsers(dest="auto_command", required=True)
    auto_commands.add_parser("check")
    auto_commands.add_parser("list")
    auto_preview = auto_commands.add_parser("preview")
    auto_preview.add_argument("days", nargs="?", type=int, default=3)
    auto_preview.add_argument("--nosched", action="store_true")
    auto_preview.add_argument("--noshift", action="store_true")
    auto_add = auto_commands.add_parser("add")
    auto_add.add_argument("name")
    auto_add.add_argument("hour", type=int)
    auto_add.add_argument("minute", type=int)
    auto_add.add_argument("days", nargs="?", type=int, default=3)
    auto_add.add_argument("--nosched", action="store_true")
    auto_add.add_argument("--noshift", action="store_true")
    auto_add.add_argument("--wd")
    auto_delete = auto_commands.add_parser("delete")
    auto_delete.add_argument("auto_id")

    weekly_board = commands.add_parser("export-weekly-board", help="导出排班基板 HTML")
    weekly_board.add_argument("year", nargs="?", type=int, default=current_year)
    weekly_board.add_argument("output", nargs="?")

    schedule_weekly = commands.add_parser("export-schedule-weekly", help="导出排班日程 HTML")
    schedule_weekly.add_argument("year", nargs="?", type=int, default=current_year)
    schedule_weekly.add_argument("output", nargs="?")

    export_schedule_parser = commands.add_parser("export-schedule", help="导出个人日程 HTML")
    export_schedule_parser.add_argument("output", nargs="?")

    schedule_table = commands.add_parser("export-schedule-table", help="导出排班明细表 HTML")
    schedule_table.add_argument("--year", type=int, default=current_year)
    schedule_table.add_argument("--mode", choices=("week", "month"), default="week")
    schedule_table.add_argument("--date-from")
    schedule_table.add_argument("--date-to")
    schedule_table.add_argument("output", nargs="?")

    return parser

if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except (OSError, ValueError):
                pass

    cli_parser = build_cli_parser()
    cli_args = cli_parser.parse_args()
    if cli_args.command is None:
        cli_parser.print_help()
        sys.exit(0)

    command = cli_args.command

    # ========== 规则确认 ==========
    if command == "rules":
        print(export_rules_table(cli_args.year))

    # ========== 日程管理 ==========
    elif command == "add":
        event, msg = add_schedule_event(
            cli_args.title,
            cli_args.date,
            cli_args.start_time,
            cli_args.end_time,
            cli_args.description,
            cli_args.category,
        )
        if event:
            print(json.dumps(event.to_dict(), ensure_ascii=False, indent=2))
        print(msg)

    elif command == "import-schedule":
        if bool(cli_args.file) == bool(cli_args.template_json):
            cli_parser.error("import-schedule: 必须且只能提供 JSON 字符串或 --file=PATH")
        try:
            if cli_args.file:
                with open(cli_args.file, 'r', encoding='utf-8') as f:
                    template = json.load(f)
            else:
                template = json.loads(cli_args.template_json)
            result = import_schedule_from_template(template, dry_run=cli_args.dry_run)
        except (json.JSONDecodeError, ValueError) as exc:
            cli_parser.error(f"import-schedule: {exc}")
        print(json.dumps(result, ensure_ascii=False, indent=2))

    elif command == "list":
        date = cli_args.date or datetime.now().strftime("%Y-%m-%d")
        events = get_schedule_by_date(date)
        if not events:
            print(f"{date} 暂无日程")
        else:
            print(f"{date} 日程列表:")
            events.sort(key=lambda x: x.start_time)
            for e in events:
                status_icon = "✅" if e.status == "completed" else "🔄" if e.status == "pending" else "❌" if e.status == "cancelled" else "⏰"
                print(f"  [{e.id}] {status_icon} {e.start_time}-{e.end_time} {e.title} ({e.category})")

    elif command == "delete":
        print(delete_schedule_event(cli_args.event_id))

    elif command == "update":
        kwargs = {
            key: getattr(cli_args, key)
            for key in (
                "title", "date", "start_time", "end_time",
                "description", "category", "status",
            )
            if getattr(cli_args, key) is not None
        }
        print(update_schedule_event(cli_args.event_id, **kwargs))

    elif command == "free":
        date = cli_args.date or datetime.now().strftime("%Y-%m-%d")
        start_search = cli_args.start_time
        end_search = cli_args.end_time
        slots = find_free_slots(date, start_search, end_search)
        if not slots:
            print(f"{date} {start_search}-{end_search} 无空闲时段")
        else:
            print(f"{date} {start_search}-{end_search} 空闲时段:")
            for slot in slots:
                print(f"  {slot['start']}-{slot['end']} (共{slot['duration']}分钟)")

    elif command == "schedule":
        print(generate_daily_schedule(datetime.now().strftime("%Y-%m-%d"), cli_args.days))

    elif command == "today":
        print(generate_today_schedule())

    # ========== 工作日计算 ==========
    elif command == "calculate":
        started = time.perf_counter()
        year = cli_args.year
        summary = calculate_total_workdays(year)
        content = json.dumps(summary, ensure_ascii=False, indent=2)
        if cli_args.output:
            result = _write_text_atomic(cli_args.output, content + "\n")
            result.update({
                "format": "json",
                "year": year,
                "duration_ms": round((time.perf_counter() - started) * 1000),
            })
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            print(content)

    elif command == "calendar":
        started = time.perf_counter()
        year = cli_args.year
        month = cli_args.month
        date_from = cli_args.date_from
        date_to = cli_args.date_to
        if month is not None and (date_from or date_to):
            cli_parser.error("calendar: --month 不能与 --date-from/--date-to 同时使用")
        if date_from and not parse_date(date_from):
            cli_parser.error("calendar: --date-from 必须为 YYYY-MM-DD")
        if date_to and not parse_date(date_to):
            cli_parser.error("calendar: --date-to 必须为 YYYY-MM-DD")
        if date_from and date_to and parse_date(date_from) > parse_date(date_to):
            cli_parser.error("calendar: --date-from 不能晚于 --date-to")
        if month is not None:
            cal = generate_monthly_calendar(year, month)
        elif date_from or date_to:
            cal = generate_calendar_range(
                year,
                date_from or f"{year}-01-01",
                date_to or f"{year}-12-31",
            )
        else:
            cal = generate_weekly_calendar(year)

        if cli_args.format == "html":
            if not cli_args.output:
                cli_parser.error("calendar: --format=html 必须同时指定 --output")
            content = generate_weekly_board_html(
                year,
                embed_schedule=False,
                month=month,
                date_from=date_from,
                date_to=date_to,
            )
            result = _write_text_atomic(cli_args.output, content)
            result.update({
                "format": "html",
                "year": year,
                "month": month,
                "week_count": len(cal),
                "duration_ms": round((time.perf_counter() - started) * 1000),
            })
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            content = json.dumps(cal, ensure_ascii=False, indent=2)
            if cli_args.output:
                result = _write_text_atomic(cli_args.output, content + "\n")
                result.update({
                    "format": "json",
                    "year": year,
                    "month": month,
                    "week_count": len(cal),
                    "duration_ms": round((time.perf_counter() - started) * 1000),
                })
                print(json.dumps(result, ensure_ascii=False, indent=2))
            else:
                print(content)

    elif command == "sync-cn-holidays":
        year = cli_args.year
        try:
            result = sync_cn_holidays(year)
            print(json.dumps(result, ensure_ascii=False, indent=2))
        except HolidayNoticeNotPublished as exc:
            print(json.dumps({
                "status": "not_published",
                "year": year,
                "message": str(exc),
            }, ensure_ascii=False, indent=2))
            sys.exit(2)
        except HolidaySyncError as exc:
            print(json.dumps({
                "status": "failed",
                "year": year,
                "message": str(exc),
            }, ensure_ascii=False, indent=2))
            sys.exit(3)

    elif command == "sync":
        year = cli_args.year
        source = cli_args.source_year if cli_args.source_year is not None else year - 1
        result = sync_year(year, source)
        print(json.dumps(result, ensure_ascii=False, indent=2))

    elif command == "init":
        year = cli_args.year
        save_holiday_intervals(year, [])
        save_compensatory_days(year, [])
        print(f"已初始化 {year} 年数据文件")

    # ========== 轮休管理 ==========
    elif command == "rotation":
        sub = cli_args.rotation_command

        if sub == "add":
            work_days = (
                cli_args.work_days
                if cli_args.work_days is not None
                else cli_args.cycle_days // 2
            )
            config, msg = add_rotation_config(
                cli_args.name,
                cli_args.start_date,
                cli_args.cycle_days,
                work_days,
                cli_args.skip_holidays,
            )
            if config:
                print(json.dumps(config.to_dict(), ensure_ascii=False, indent=2))
            print(msg)

        elif sub == "list":
            print(list_rotation_configs())

        elif sub == "delete":
            print(delete_rotation_config(cli_args.rotation_id))

        elif sub == "generate":
            print(rotate_generate(cli_args.year))

    # ========== 特殊休息管理 ==========
    elif command == "special":
        sub = cli_args.special_command

        if sub == "add":
            rest, msg = add_special_rest(
                cli_args.rest_type,
                cli_args.date,
                cli_args.start_date,
                cli_args.end_date,
                cli_args.reason,
            )
            if rest:
                print(json.dumps(rest.to_dict(), ensure_ascii=False, indent=2))
            print(msg)

        elif sub == "list":
            print(list_special_rests(cli_args.filter_type))

        elif sub == "delete":
            print(delete_special_rest(cli_args.rest_id))

    # ========== 排版规则管理 ==========
    elif command == "sched":
        sub = cli_args.sched_command
        if sub == "view":
            rules = load_scheduling_rules()
            day_names = ["周一","周二","周三","周四","周五","周六","周日"]
            if not rules:
                print("当前无自定义排版规则（使用默认）")
            for wd in range(7):
                slots = get_slots_for_weekday(wd, rules)
                if slots:
                    segs = " | ".join(
                        f"{s.start}-{s.end}{s.label}"
                        + (f"({s.positions_display})" if s.positions_display else "")
                        for s in slots[:4]
                    )
                    print(f"  {day_names[wd]}: {segs}")
        elif sub == "set":
            wd = cli_args.weekday
            rules = load_scheduling_rules()
            slots = []
            for arg in cli_args.slots:
                # 格式: HH:MM-HH:MM:label[|position:persons]...
                # 例: 08:30-11:30:上午班|收银台:张三,李四|客服:王五
                m = re.match(r'^(\d{2}:\d{2})-(\d{2}:\d{2}):(.+)$', arg)
                if not m:
                    cli_parser.error(f"sched set: 无效时段格式: {arg}")
                start, end, rest = m.group(1), m.group(2), m.group(3)
                # 用 | 分隔: 第一段是label, 后续是 position:persons
                segs = rest.split("|")
                label = segs[0]
                assignments = []
                for s in segs[1:]:
                    parts = s.split(":", 1)
                    pos = parts[0]
                    per = parts[1] if len(parts) > 1 else ""
                    assignments.append({"position": pos, "persons": per})
                is_work = not any(kw in label for kw in ["休息","休","off"])
                color = "#3498db" if is_work else "#95a5a6"
                slots.append(WorkSlot(start, end, label, is_work, color,
                                      assignments=assignments if assignments else None))
            rules[wd] = slots
            save_scheduling_rules(rules)
            day_names = ["周一","周二","周三","周四","周五","周六","周日"]
            print(f"已设置 {day_names[wd]} 排版规则: {len(slots)} 个时段")

    # ========== 配置管理 ==========
    elif command == "config":
        if cli_args.config_command == "set":
            cfg = load_config()
            if cli_args.use_scheduling is not None:
                cfg["use_scheduling_as_base"] = cli_args.use_scheduling
            if cli_args.auto_complete is not None:
                cfg["auto_mark_missed_as_completed"] = cli_args.auto_complete
            save_config(cfg)
            # 重新加载以确保打印的是已保存状态
            cfg = load_config()
            print(json.dumps(cfg, ensure_ascii=False, indent=2))
        else:
            cfg = load_config()
            print(json.dumps(cfg, ensure_ascii=False, indent=2))

    # ========== 规则模板 ==========
    elif command == "export-rules-template":
        template = export_rules_template(cli_args.year)
        print(json.dumps(template, ensure_ascii=False, indent=2))

    elif command == "import-rules":
        if bool(cli_args.file) == bool(cli_args.template_json):
            cli_parser.error("import-rules: 必须且只能提供 JSON 字符串或 --file=PATH")
        if cli_args.file:
            with open(cli_args.file, 'r', encoding='utf-8') as f:
                template = json.load(f)
        else:
            template = json.loads(cli_args.template_json)
        result = import_rules_from_template(template)
        print(result)

    # ========== 自动化(定时任务) ==========
    elif command == "auto":
        sub = cli_args.auto_command
        if sub == "check":
            result = check_automations()
            if result:
                print(result)
            else:
                print("当前无匹配的自动化规则")
        elif sub == "list":
            print(list_auto_rules())
        elif sub == "preview":
            print(generate_schedule_markdown(
                cli_args.days,
                not cli_args.noshift,
                not cli_args.nosched,
                "日程预览",
            ))
        elif sub == "add":
            weekdays = (
                [int(value) for value in cli_args.wd.split(",")]
                if cli_args.wd
                else None
            )
            r, msg = add_auto_rule(
                cli_args.name,
                cli_args.hour,
                cli_args.minute,
                cli_args.days,
                not cli_args.noshift,
                not cli_args.nosched,
                weekdays,
            )
            if r:
                print(msg)
            else:
                print(msg)
        elif sub == "delete":
            print(delete_auto_rule(cli_args.auto_id))

    # ========== HTML 导出 ==========
    elif command == "export-weekly-board":
        year = cli_args.year
        output = cli_args.output
        html = generate_weekly_board_html(year, embed_schedule=False)
        if output:
            _write_text_atomic(output, html)
            print(f"已导出排班基板: {output}")
        else:
            print(html)

    elif command == "export-schedule-weekly":
        year = cli_args.year
        output = cli_args.output
        html = generate_weekly_board_html(year, embed_schedule=True)
        if output:
            _write_text_atomic(output, html)
            print(f"已导出排班日程: {output}")
        else:
            print(html)

    elif command == "export-schedule":
        output = cli_args.output
        html = generate_schedule_html()
        if output:
            _write_text_atomic(output, html)
            print(f"已导出日程: {output}")
        else:
            print(html)

    elif command == "export-schedule-table":
        year = cli_args.year
        mode = cli_args.mode
        date_from = cli_args.date_from
        date_to = cli_args.date_to
        output = cli_args.output
        html = export_schedule_table(year, mode, date_from, date_to)
        if output:
            _write_text_atomic(output, html)
            print(f"已导出排班表: {output}")
        else:
            print(html)
