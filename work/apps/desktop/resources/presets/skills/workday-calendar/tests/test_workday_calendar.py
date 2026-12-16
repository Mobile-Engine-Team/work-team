import importlib.util
import itertools
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path


MODULE_PATH = Path(__file__).resolve().parents[1] / "scripts" / "workday_calendar.py"
WRAPPER_PATH = MODULE_PATH.parent / "run_workday_calendar.ps1"
SPEC = importlib.util.spec_from_file_location("workday_calendar_under_test", MODULE_PATH)
wc = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(wc)


OFFICIAL_2026_HOLIDAYS = [
    wc.HolidayInterval("元旦", "2026-01-01", "2026-01-03"),
    wc.HolidayInterval("春节", "2026-02-15", "2026-02-23"),
    wc.HolidayInterval("清明节", "2026-04-04", "2026-04-06"),
    wc.HolidayInterval("劳动节", "2026-05-01", "2026-05-05"),
    wc.HolidayInterval("端午节", "2026-06-19", "2026-06-21"),
    wc.HolidayInterval("中秋节", "2026-09-25", "2026-09-27"),
    wc.HolidayInterval("国庆节", "2026-10-01", "2026-10-07"),
]

OFFICIAL_2026_COMPENSATORY = [
    wc.CompensatoryDay("2026-01-04", "元旦调休补班"),
    wc.CompensatoryDay("2026-02-14", "春节调休补班"),
    wc.CompensatoryDay("2026-02-28", "春节调休补班"),
    wc.CompensatoryDay("2026-05-09", "劳动节调休补班"),
    wc.CompensatoryDay("2026-09-20", "国庆节调休补班"),
    wc.CompensatoryDay("2026-10-10", "国庆节调休补班"),
]


class WorkdayCalendarTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_data_dir = wc._data_dir_abs
        wc._data_dir_abs = Path(self.temp_dir.name) / "nested" / "data"

    def tearDown(self):
        wc._data_dir_abs = self.original_data_dir
        self.temp_dir.cleanup()

    def test_first_write_creates_data_directory_and_preserves_source(self):
        source = {
            "title": "国务院办公厅关于2026年部分节假日安排的通知",
            "document_number": "国办发明电〔2025〕7号",
            "url": "https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm",
            "verified_at": "2026-08-18",
        }
        wc.save_holiday_intervals(2026, OFFICIAL_2026_HOLIDAYS, source=source)

        intervals, metadata = wc.load_holiday_intervals(2026)
        self.assertTrue(wc.get_holiday_file(2026).exists())
        self.assertEqual(len(intervals), 7)
        self.assertEqual(metadata["source"], source)

    def test_scheduling_template_imports_all_rule_layers(self):
        template = {
            "version": "1.1",
            "year": 2026,
            "base_type": "scheduling",
            "source": {"document_number": "国办发明电〔2025〕7号"},
            "rules": {
                "weekend_config": {"weekends": [0, 6]},
                "holiday_intervals": [item.to_dict() for item in OFFICIAL_2026_HOLIDAYS],
                "compensatory_days": [item.to_dict() for item in OFFICIAL_2026_COMPENSATORY],
                "rotation_configs": [{
                    "id": "rot_duty",
                    "name": "值班组",
                    "start_date": "2026-01-01",
                    "cycle_days": 7,
                    "work_days": 5,
                    "skip_holidays": True,
                    "enabled": True,
                }],
                "special_rests": [],
            },
        }

        message = wc.import_rules_from_template(template)

        holidays, metadata = wc.load_holiday_intervals(2026)
        compensatory, _ = wc.load_compensatory_days(2026)
        rotations, _ = wc.load_rotation_configs()
        self.assertIn("法定假日已导入", message)
        self.assertEqual(len(holidays), 7)
        self.assertEqual(len(compensatory), 6)
        self.assertEqual(len(rotations), 1)
        self.assertEqual(metadata["source"]["document_number"], "国办发明电〔2025〕7号")
        self.assertTrue(wc.load_config()["use_scheduling_as_base"])

    def test_rotation_template_rejects_anchor_alias_before_writing(self):
        template = {
            "year": 2026,
            "base_type": "scheduling",
            "rules": {
                "holiday_intervals": [],
                "rotation_configs": [{
                    "name": "值班组",
                    "anchor": "2026-01-01",
                    "cycle_days": 7,
                    "work_days": 5,
                }],
            },
        }

        with self.assertRaisesRegex(ValueError, "start_date"):
            wc.import_rules_from_template(template)

        self.assertFalse(wc.get_config_file().exists())
        self.assertFalse(wc.get_rotation_config_file().exists())

    def test_rotation_base_replaces_weekends_but_keeps_holiday_and_comp_priority(self):
        wc.save_config({"use_scheduling_as_base": True})
        rotation = wc.RotationConfig(
            id="rot_duty",
            name="值班组",
            start_date="2026-01-01",
            cycle_days=7,
            work_days=5,
            skip_holidays=True,
        )

        summary = wc.calculate_total_workdays(
            2026,
            OFFICIAL_2026_HOLIDAYS,
            OFFICIAL_2026_COMPENSATORY,
            wc.WeekendConfig([0, 6]),
            [rotation],
            [],
        )
        calendar = wc.generate_weekly_calendar(
            2026,
            OFFICIAL_2026_HOLIDAYS,
            OFFICIAL_2026_COMPENSATORY,
            wc.WeekendConfig([0, 6]),
            [rotation],
            [],
        )
        by_date = {
            day["date"]: day
            for week in calendar
            for day in week["days"]
            if day["date"]
        }

        self.assertEqual(summary["base_type"], "scheduling")
        self.assertEqual(summary["effective_weekends"], [])
        self.assertEqual(summary["total_workdays"], 233)
        self.assertEqual(by_date["2026-01-01"]["day_type"], "假日")
        self.assertFalse(by_date["2026-01-01"]["is_workday"])
        self.assertEqual(by_date["2026-01-04"]["day_type"], "补班")
        self.assertTrue(by_date["2026-01-04"]["is_workday"])

    def test_weekday_names_and_month_filter_are_monday_based(self):
        calendar = wc.generate_weekly_calendar(
            2026, [], [], wc.WeekendConfig([0, 6]), [], []
        )
        by_date = {
            day["date"]: day
            for week in calendar
            for day in week["days"]
            if day["date"]
        }
        september = wc.generate_monthly_calendar(
            2026, 9, [], [], wc.WeekendConfig([0, 6]), [], []
        )
        september_dates = {
            day["date"]
            for week in september
            for day in week["days"]
            if day["date"]
        }

        self.assertEqual(by_date["2026-01-01"]["weekday_name"], "周四")
        self.assertEqual(by_date["2026-09-01"]["weekday_name"], "周二")
        self.assertEqual(len(september), 5)
        self.assertIn("2026-08-31", september_dates)
        self.assertIn("2026-10-04", september_dates)
        self.assertNotIn("2026-10-05", september_dates)

    def test_powershell_wrapper_is_ascii_for_windows_powershell_compatibility(self):
        wrapper = WRAPPER_PATH.read_bytes()

        decoded = wrapper.decode("ascii")

        self.assertIn("PYTHONIOENCODING", decoded)
        self.assertIn("workday_calendar.py", decoded)

    def test_cli_help_uses_argparse_without_traceback(self):
        for arguments in (
            ["calendar", "--help"],
            ["calculate", "--help"],
            ["rotation", "add", "--help"],
        ):
            completed = subprocess.run(
                [sys.executable, "-X", "utf8", str(MODULE_PATH), *arguments],
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=False,
            )
            self.assertEqual(completed.returncode, 0, completed.stderr)
            self.assertIn("usage:", completed.stdout)
            self.assertNotIn("Traceback", completed.stderr)

    def test_cli_version_reports_security_patch(self):
        completed = subprocess.run(
            [sys.executable, "-X", "utf8", str(MODULE_PATH), "--version"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )

        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout.strip(), f"workday_calendar.py {wc.VERSION}")

    def test_html_exports_escape_untrusted_event_fields(self):
        title = '<img src=x onerror="globalThis.xss=1">'
        description = '</ScRiPt><script>globalThis.xss=2</script>&\u2028\u2029'
        category = '"><svg onload="globalThis.xss=3">'
        event = wc.ScheduleEvent(
            title=title,
            date="2099-09-01",
            start_time="09:00",
            end_time="10:00",
            description=description,
            category=category,
        )
        wc.save_schedule_events([event])

        weekly_html = wc.generate_weekly_board_html(
            2099, embed_schedule=True, month=9
        )
        personal_html = wc.generate_schedule_html()

        self.assertNotIn(title, weekly_html)
        self.assertNotIn(title, personal_html)
        self.assertNotIn(description, weekly_html)
        self.assertNotIn(description, personal_html)
        self.assertIn(wc._escape_html_text(title), weekly_html)
        self.assertIn(wc._escape_html_text(title), personal_html)
        self.assertIn(wc._escape_html_text(description), personal_html)
        self.assertIn('class="tag cat-其他"', personal_html)
        self.assertIn(wc._escape_html_text(category), personal_html)

        match = re.search(
            r"var scheduleData = (.*?);\nvar weekdayNames =",
            weekly_html,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(match)
        schedule_literal = match.group(1)
        self.assertNotIn("<", schedule_literal)
        self.assertNotIn(">", schedule_literal)
        self.assertNotIn("&", schedule_literal)
        decoded = json.loads(schedule_literal)
        self.assertEqual(decoded["2099-09-01"][0]["title"], title)
        self.assertEqual(decoded["2099-09-01"][0]["description"], description)

    def test_inline_json_blocks_every_script_closing_case_variant(self):
        for letters in itertools.product(*[(c.lower(), c.upper()) for c in "script"]):
            variant = "".join(letters)
            payload = f"</{variant}><script>alert(1)</script>&\u2028\u2029"
            serialized = wc._serialize_json_for_inline_script({"value": payload})

            self.assertNotIn("<", serialized)
            self.assertNotIn(">", serialized)
            self.assertNotIn("&", serialized)
            self.assertNotIn("\u2028", serialized)
            self.assertNotIn("\u2029", serialized)
            self.assertEqual(json.loads(serialized)["value"], payload)

    def test_html_exports_escape_schedule_fields_and_restrict_colors(self):
        label = '"><img src=x onerror="globalThis.xss=4">'
        position = '</td><script>globalThis.xss=5</script>'
        persons = '<svg onload="globalThis.xss=6">'
        color = 'red" onmouseover="globalThis.xss=7'
        slot = wc.WorkSlot(
            "08:00",
            "12:00",
            label,
            True,
            color,
            assignments=[{"position": position, "persons": persons}],
        )
        wc.save_scheduling_rules({0: [slot]})

        weekly_html = wc.generate_weekly_board_html(
            2099, embed_schedule=False, month=9
        )
        table_html = wc.export_schedule_table(
            2099,
            mode="month",
            date_from="2099-09-01",
            date_to="2099-09-30",
        )

        for raw in (label, position, persons, color):
            self.assertNotIn(raw, weekly_html)
            self.assertNotIn(raw, table_html)
        self.assertIn(wc._escape_html_text(label), weekly_html)
        self.assertIn(wc._escape_html_text(label), table_html)
        self.assertIn(wc._escape_html_text(position), table_html)
        self.assertIn(wc._escape_html_text(persons), table_html)
        self.assertIn("background:#95a5a6", weekly_html)

    def test_cli_writes_month_html_and_annual_summary_atomically(self):
        skill_root = Path(self.temp_dir.name) / "copied-skill"
        scripts_dir = skill_root / "scripts"
        scripts_dir.mkdir(parents=True)
        copied_script = scripts_dir / "workday_calendar.py"
        shutil.copy2(MODULE_PATH, copied_script)

        output_dir = Path(self.temp_dir.name) / "deliver files"
        calendar_output = output_dir / "schedule_2026-09.html"
        summary_output = output_dir / "annual_summary_2026.json"

        calendar_run = subprocess.run(
            [
                sys.executable,
                "-X",
                "utf8",
                str(copied_script),
                "calendar",
                "2026",
                "--month=9",
                "--format=html",
                f"--output={calendar_output}",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        summary_run = subprocess.run(
            [
                sys.executable,
                "-X",
                "utf8",
                str(copied_script),
                "calculate",
                "2026",
                f"--output={summary_output}",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )

        self.assertEqual(calendar_run.returncode, 0, calendar_run.stderr)
        self.assertEqual(summary_run.returncode, 0, summary_run.stderr)
        calendar_result = json.loads(calendar_run.stdout)
        summary_result = json.loads(summary_run.stdout)
        html = calendar_output.read_text(encoding="utf-8")
        summary = json.loads(summary_output.read_text(encoding="utf-8"))

        self.assertEqual(calendar_result["status"], "written")
        self.assertEqual(calendar_result["week_count"], 5)
        self.assertEqual(summary_result["status"], "written")
        self.assertEqual(summary["year"], 2026)
        self.assertIn("2026年9月 排班周历", html)
        self.assertIn('data-date="2026-08-31"', html)
        self.assertIn('data-date="2026-10-04"', html)
        self.assertEqual(html.count('class="wk-row"'), 5)
        self.assertFalse(list(output_dir.glob(".*.tmp")))

    def test_rules_table_uses_python_weekday_for_dates(self):
        wc.save_compensatory_days(
            2026, [wc.CompensatoryDay("2026-01-04", "元旦补班")]
        )
        table = wc.export_rules_table(2026)
        matching_line = next(
            line for line in table.splitlines() if "2026-01-04" in line
        )
        self.assertIn("周日", matching_line)

    @staticmethod
    def _notice_html(year=2026, labor_end=5, labor_count=5):
        title = f"国务院办公厅关于{year}年部分节假日安排的通知"
        return f"""
        <html><head><title>{title}</title></head><body>
        <h1>{title}</h1><p>国办发明电〔2025〕7号</p>
        <p>经国务院批准，现将{year}年元旦、春节、清明节、劳动节、端午节、中秋节和国庆节放假调休日期的具体安排通知如下。</p>
        <p>一、元旦：1月1日至3日放假调休，共3天。1月4日上班。</p>
        <p>二、春节：2月15日至23日放假调休，共9天。2月14日、2月28日上班。</p>
        <p>三、清明节：4月4日至6日放假，共3天。</p>
        <p>四、劳动节：5月1日至{labor_end}日放假调休，共{labor_count}天。5月9日上班。</p>
        <p>五、端午节：6月19日至21日放假，共3天。</p>
        <p>六、中秋节：9月25日至27日放假，共3天。</p>
        <p>七、国庆节：10月1日至7日放假调休，共7天。9月20日、10月10日上班。</p>
        </body></html>
        """

    def test_parse_cn_notice_supports_single_day_and_combined_holiday(self):
        content = """
        <html><body>
        <h1>国务院办公厅关于2025年部分节假日安排的通知</h1>
        <p>国办发明电〔2024〕12号</p>
        <p>经国务院批准，现将2025年元旦、春节、清明节、劳动节、端午节、中秋节和国庆节放假调休日期的具体安排通知如下。</p>
        <p>一、元旦：1月1日放假1天，不调休。</p>
        <p>二、春节：1月28日至2月4日放假调休，共8天。1月26日、2月8日上班。</p>
        <p>三、清明节：4月4日至6日放假，共3天。</p>
        <p>四、劳动节：5月1日至5日放假调休，共5天。4月27日上班。</p>
        <p>五、端午节：5月31日至6月2日放假，共3天。</p>
        <p>六、国庆节、中秋节：10月1日至8日放假调休，共8天。9月28日、10月11日上班。</p>
        </body></html>
        """

        parsed = wc.parse_cn_holiday_notice(content, 2025)

        self.assertEqual(len(parsed["holiday_intervals"]), 6)
        self.assertEqual(parsed["holiday_intervals"][0].start, "2025-01-01")
        self.assertEqual(parsed["holiday_intervals"][0].end, "2025-01-01")
        self.assertEqual(parsed["holiday_intervals"][-1].name, "中秋节、国庆节")
        self.assertEqual(len(parsed["compensatory_days"]), 5)

    def test_sync_cn_holidays_validates_sources_and_writes_atomically(self):
        policy_url = "https://www.gov.cn/policy-test"
        gazette_url = "https://www.gov.cn/gazette-test"
        discovery = {
            "year": 2026,
            "title": "国务院办公厅关于2026年部分节假日安排的通知",
            "document_number": "国办发明电〔2025〕7号",
            "discovery_url": "https://sousuo.www.gov.cn/search-gov/data?q=test",
            "documents": [
                {"role": "policy", "url": policy_url},
                {"role": "gazette", "url": gazette_url},
            ],
        }
        content = self._notice_html()

        result = wc.sync_cn_holidays(
            2026,
            discovery_func=lambda year: discovery,
            fetch_documents_func=lambda documents: (
                {policy_url: content, gazette_url: content}, {}
            ),
        )

        holidays, metadata = wc.load_holiday_intervals(2026)
        compensatory, _ = wc.load_compensatory_days(2026)
        self.assertEqual(result["status"], "synced")
        self.assertEqual(len(holidays), 7)
        self.assertEqual(len(compensatory), 6)
        self.assertEqual(metadata["source"]["verification_urls"], [
            policy_url, gazette_url
        ])
        self.assertEqual(
            metadata["source"]["verification_level"],
            "official_catalog+multiple_documents",
        )

    def test_sync_cn_holidays_conflict_leaves_no_partial_files(self):
        policy_url = "https://www.gov.cn/policy-test"
        gazette_url = "https://www.gov.cn/gazette-test"
        discovery = {
            "year": 2026,
            "title": "国务院办公厅关于2026年部分节假日安排的通知",
            "document_number": "国办发明电〔2025〕7号",
            "discovery_url": "https://sousuo.www.gov.cn/search-gov/data?q=test",
            "documents": [
                {"role": "policy", "url": policy_url},
                {"role": "gazette", "url": gazette_url},
            ],
        }

        with self.assertRaisesRegex(wc.HolidaySyncError, "官方来源内容不一致"):
            wc.sync_cn_holidays(
                2026,
                discovery_func=lambda year: discovery,
                fetch_documents_func=lambda documents: ({
                    policy_url: self._notice_html(),
                    gazette_url: self._notice_html(labor_end=4, labor_count=4),
                }, {}),
            )

        self.assertFalse(wc.get_holiday_file(2026).exists())
        self.assertFalse(wc.get_compensatory_file(2026).exists())

    def test_auto_status_update_returns_change_flag(self):
        event = wc.ScheduleEvent(
            title="过期事件",
            date="2000-01-01",
            start_time="09:00",
            end_time="10:00",
            status="pending",
        )
        changed = wc.auto_update_event_statuses([event])
        self.assertTrue(changed)
        self.assertEqual(event.status, "missed")


class ImportScheduleTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_data_dir = wc._data_dir_abs
        wc._data_dir_abs = Path(self.temp_dir.name) / "nested" / "data"

    def tearDown(self):
        wc._data_dir_abs = self.original_data_dir
        self.temp_dir.cleanup()

    @staticmethod
    def _template(*events):
        return {"events": list(events)}

    def test_import_writes_valid_events_and_returns_ids(self):
        result = wc.import_schedule_from_template(self._template(
            {"title": "评审会", "date": "2026-11-05", "start_time": "14:00", "end_time": "15:00", "category": "会议"},
            {"title": "晨会", "date": "2026-11-05", "start_time": "09:00", "end_time": "10:00"},
        ))

        self.assertEqual(result["status"], "written")
        self.assertEqual(len(result["written"]), 2)
        self.assertEqual(result["conflicts"], [])
        self.assertEqual(result["duplicates"], [])
        self.assertEqual(result["invalid"], [])
        for event in result["written"]:
            self.assertTrue(event["id"])
        stored, _ = wc.load_schedule_events()
        self.assertEqual(len(stored), 2)

    def test_import_rejects_invalid_rows_without_partial_write(self):
        result = wc.import_schedule_from_template(self._template(
            {"title": "", "date": "2026-11-05", "start_time": "09:00", "end_time": "10:00"},
            {"title": "坏日期", "date": "11月5日", "start_time": "09:00", "end_time": "10:00"},
            {"title": "坏开始", "date": "2026-11-05", "start_time": "9点", "end_time": "10:00"},
            {"title": "倒置", "date": "2026-11-05", "start_time": "10:00", "end_time": "09:00"},
            {"title": "合法", "date": "2026-11-06", "start_time": "09:00", "end_time": "10:00"},
        ))

        self.assertEqual(result["status"], "written")
        self.assertEqual(len(result["invalid"]), 4)
        self.assertEqual(len(result["written"]), 1)
        stored, _ = wc.load_schedule_events()
        self.assertEqual([e.title for e in stored], ["合法"])

    def test_import_skips_duplicates_and_conflicts(self):
        wc.import_schedule_from_template(self._template(
            {"title": "晨会", "date": "2026-11-05", "start_time": "09:00", "end_time": "10:00"},
        ))
        result = wc.import_schedule_from_template(self._template(
            {"title": "晨会", "date": "2026-11-05", "start_time": "09:00", "end_time": "10:00"},
            {"title": "复盘会", "date": "2026-11-05", "start_time": "09:30", "end_time": "10:30"},
            {"title": "自由时段", "date": "2026-11-05", "start_time": "11:00", "end_time": "12:00"},
        ))

        self.assertEqual(result["status"], "written")
        self.assertEqual(len(result["duplicates"]), 1)
        self.assertEqual(len(result["conflicts"]), 1)
        self.assertIn("晨会", result["conflicts"][0]["with_event"])
        self.assertEqual(len(result["written"]), 1)
        self.assertEqual(result["written"][0]["title"], "自由时段")

    def test_import_batch_internal_conflict_keeps_first(self):
        result = wc.import_schedule_from_template(self._template(
            {"title": "第一场", "date": "2026-11-05", "start_time": "09:00", "end_time": "10:00"},
            {"title": "撞车场", "date": "2026-11-05", "start_time": "09:30", "end_time": "10:30"},
        ))

        self.assertEqual(len(result["written"]), 1)
        self.assertEqual(result["written"][0]["title"], "第一场")
        self.assertEqual(len(result["conflicts"]), 1)
        self.assertEqual(result["conflicts"][0]["index"], 1)

    def test_dry_run_validates_without_writing(self):
        wc.import_schedule_from_template(self._template(
            {"title": "已有", "date": "2026-11-05", "start_time": "09:00", "end_time": "10:00"},
        ))
        result = wc.import_schedule_from_template(self._template(
            {"title": "已有", "date": "2026-11-05", "start_time": "09:00", "end_time": "10:00"},
            {"title": "新增", "date": "2026-11-06", "start_time": "09:00", "end_time": "10:00"},
            {"title": "坏数据", "date": "11月6日", "start_time": "09:00", "end_time": "10:00"},
        ), dry_run=True)

        self.assertEqual(result["status"], "dry-run")
        self.assertIn("预检", result["summary"])
        self.assertEqual(result["written"], [])
        self.assertIsNone(result["backup"])
        self.assertEqual(len(result["duplicates"]), 1)
        self.assertEqual(len(result["invalid"]), 1)
        stored, _ = wc.load_schedule_events()
        self.assertEqual([e.title for e in stored], ["已有"])

    def test_import_enforces_upper_limit(self):
        oversized = self._template(*[
            {"title": f"第{i}条", "date": "2026-11-05", "start_time": "09:00", "end_time": "10:00"}
            for i in range(wc.IMPORT_SCHEDULE_MAX_EVENTS + 1)
        ])

        with self.assertRaisesRegex(ValueError, "单次导入最多"):
            wc.import_schedule_from_template(oversized)

    def test_import_requires_events_array(self):
        for bad in ([], {"events": "no"}, {"items": []}, "text"):
            with self.assertRaises(ValueError):
                wc.import_schedule_from_template(bad)

    def test_cli_import_schedule_writes_and_reports_summary(self):
        skill_root = Path(self.temp_dir.name) / "copied-skill"
        scripts_dir = skill_root / "scripts"
        scripts_dir.mkdir(parents=True)
        copied_script = scripts_dir / "workday_calendar.py"
        shutil.copy2(MODULE_PATH, copied_script)

        template_path = Path(self.temp_dir.name) / "events.json"
        template_path.write_text(json.dumps(self._template(
            {"title": "CLI导入", "date": "2026-11-05", "start_time": "14:00", "end_time": "15:00"},
            {"title": "CLI导入", "date": "2026-11-05", "start_time": "14:00", "end_time": "15:00"},
        ), ensure_ascii=False), encoding="utf-8")

        completed = subprocess.run(
            [sys.executable, "-X", "utf8", str(copied_script),
             "import-schedule", "--file=" + str(template_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )

        self.assertEqual(completed.returncode, 0, completed.stderr)
        payload = json.loads(completed.stdout)
        self.assertEqual(payload["status"], "written")
        self.assertEqual(len(payload["written"]), 1)
        self.assertEqual(len(payload["duplicates"]), 1)
        self.assertNotIn("Traceback", completed.stderr)

        dry = subprocess.run(
            [sys.executable, "-X", "utf8", str(copied_script),
             "import-schedule", "--file=" + str(template_path), "--dry-run"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )

        self.assertEqual(dry.returncode, 0, dry.stderr)
        dry_payload = json.loads(dry.stdout)
        self.assertEqual(dry_payload["status"], "dry-run")

    def test_cli_import_schedule_rejects_missing_input(self):
        completed = subprocess.run(
            [sys.executable, "-X", "utf8", str(MODULE_PATH), "import-schedule"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )

        self.assertNotEqual(completed.returncode, 0)
        self.assertIn("import-schedule", completed.stderr)


if __name__ == "__main__":
    unittest.main()
