# -*- coding: utf-8 -*-
"""
UI 控件树自动化容错状态机、通用弹窗免疫拦截器与 Dry-run 预演引擎：
- 状态流转：INIT -> UNLOCK_CHECK -> LAUNCH_APP -> CLEAR_POPUPS -> DAILY_SIGN
            -> POST_SHARE -> ARCHIVE_AND_NOTIFY -> SLEEP_LOCK；
- 通用弹窗拦截器（PopupInterceptor）：步骤前预清理 + 查找超时先清障再重试 + 白名单防误关
  + 命中截屏记录 + 未识别阻塞弹窗自动 dump XML/截图至 `workspace/ui_dumps/`；
- 自动解锁护栏：接入 `unlock.py`（pin 单次硬限失败立即告警中止 / swipe / abort + 跑完自动息屏）；
- 结果通知直接复用 `src.lynkco.notify.send_notifications`。
"""
from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
import time
from typing import Any

from loguru import logger

from src.lynkco.common import env_value
from src.lynkco.notify import send_notifications

from .config import UIAutoConfig, UIAutoConfigError
from .daily_state import record_daily_done, should_record_daily_done
from .device import DeviceController, DeviceLockedError
from .dump_ui import dump_current_ui
from .selectors import (
    MatchedNode,
    PopupRule,
    SelectorRule,
    collect_all_rules,
    extract_foreground_package,
    find_matching_nodes_in_xml,
    match_rule_in_xml,
    match_rules_in_xml,
    parse_bounds,
    parse_hierarchy_xml,
    parse_popup_rules,
    parse_rule_list,
    render_dry_run_preview,
)
from .unlock import (
    DeviceUnlockFailedError,
    UnlockOutcome,
    lock_screen_if_needed,
    unlock_device_if_needed,
)

_SIGN_GUIDE_DISMISS_RULE = SelectorRule(
    name="dismiss_sign_guide",
    text_regex=r"^sign_guide_i_know_btn",
    clickable_only=False,
)


def _extract_card_fingerprint(
    xml_text: str,
    *,
    resource_id: str,
    bounds: tuple[int, int, int, int],
) -> str:
    """从探索流卡片节点及其子孙节点提取用于去重的文本指纹。"""
    root = parse_hierarchy_xml(xml_text)
    if root is None:
        return f"{resource_id}@{bounds}"

    target_elem = None
    for node in root.iter("node"):
        if resource_id and node.attrib.get("resource-id", "") != resource_id:
            continue
        if parse_bounds(node.attrib.get("bounds", "")) == bounds:
            target_elem = node
            break

    if target_elem is None:
        return f"{resource_id}@{bounds}"

    texts: list[str] = []
    seen: set[str] = set()
    for child in target_elem.iter("node"):
        txt = child.attrib.get("text", "").strip()
        if not txt or txt in ("关注", "已关注") or txt in seen:
            continue
        seen.add(txt)
        texts.append(txt)

    if texts:
        return " | ".join(texts)[:120]
    return f"{resource_id}@{bounds}"


def build_ui_markdown_report(result: dict[str, Any]) -> str:
    """将 UI 自动化运行结果组装为简洁通知正文（适配 Bark GET URL 与多渠道 Markdown）。"""
    status = result.get("status", "unknown")
    serial = result.get("serial", "")
    lines = [
        f"状态：{status}",
        f"设备：{serial}",
    ]

    unlock_info = result.get("unlock") or {}
    if unlock_info.get("detail"):
        lines.append(f"解锁：{unlock_info['detail']}")

    sign_info = result.get("sign") or {}
    if sign_info:
        lines.append(f"签到：{sign_info.get('status', 'unknown')}（{sign_info.get('detail', '')}）")

    share_info = result.get("share") or {}
    if share_info:
        lines.append(f"分享：{share_info.get('status', 'unknown')}（{share_info.get('detail', '')}）")

    metrics = result.get("metrics_after") or {}
    if metrics.get("co_points"):
        lines.append(f"Co客积分：{metrics['co_points']}")
    if metrics.get("energy"):
        lines.append(f"能量体：{metrics['energy']}")

    if result.get("popups_dismissed"):
        lines.append(f"清障弹窗：{result['popups_dismissed']} 次")

    if result.get("error"):
        lines.append(f"异常：{result['error']}")

    return "\n".join(lines)


def run_dry_run(
    device: DeviceController,
    rules_doc: dict[str, Any],
    *,
    runs_dir: Path,
) -> dict[str, Any]:
    """
    严格零点击 Dry-run：读取当前屏幕 XML 与截屏，对所有已配置规则执行只读匹配，
    将红框高亮预览图与命中详情输出到 `workspace/ui_runs/dry_run_<ts>/`。
    """
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    out_dir = runs_dir / f"dry_run_{ts}"
    out_dir.mkdir(parents=True, exist_ok=True)

    snapshot = device.get_device_snapshot()
    xml_text = device.dump_hierarchy(compressed=False)
    image = device.screenshot()

    all_rules = collect_all_rules(rules_doc)
    matched = match_rules_in_xml(xml_text, all_rules)

    xml_path = out_dir / "hierarchy.xml"
    preview_path = out_dir / "preview.png"
    matched_path = out_dir / "matched_nodes.json"

    xml_path.write_text(xml_text, encoding="utf-8")
    render_dry_run_preview(image, matched, preview_path)

    report = {
        "mode": "dry_run",
        "clicks_performed": 0,
        "snapshot": snapshot,
        "configured_rule_count": len(all_rules),
        "matched_count": len(matched),
        "matched_nodes": [m.to_dict() for m in matched],
        "files": {
            "hierarchy": str(xml_path),
            "preview": str(preview_path),
            "matched_nodes": str(matched_path),
        },
    }
    matched_path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    logger.info(
        "Dry-run 预演完成（零点击）：configured_rules={} matched={} preview={}",
        len(all_rules),
        len(matched),
        preview_path,
    )
    for node in matched:
        logger.info(
            "  [MATCH] rule={} by={} bounds={} text={!r} desc={!r}",
            node.rule_name,
            node.matched_by,
            list(node.bounds),
            node.text,
            node.content_desc,
        )
    return report


class PopupInterceptor:
    """
    通用弹窗免疫拦截器：
    - 白名单保护：全局 `popup_exclude_markers` 与单条规则 `allowed_packages`/`exclude_if_present`
      防止误关微信分享弹窗或签到确认页；
    - 每次命中清理记录结构化日志并截屏存档；
    - 遇到未识别的阻塞弹窗时自动 dump 完整 XML 与截屏至 `workspace/ui_dumps/`。
    """

    def __init__(
        self,
        device: DeviceController,
        config: UIAutoConfig,
        rules_doc: dict[str, Any],
        *,
        sleep_fn: Any = time.sleep,
    ) -> None:
        self.device = device
        self.config = config
        self.popup_rules: list[PopupRule] = parse_popup_rules(rules_doc)
        self.global_excludes: list[SelectorRule] = [
            r
            for r in parse_rule_list(rules_doc.get("popup_exclude_markers"), prefix="global_excl")
            if not r.is_empty()
        ]
        self.sleep = sleep_fn
        self.total_dismissed = 0
        self.events: list[dict[str, Any]] = []

    def _find_matching_popup(self, xml_text: str) -> tuple[PopupRule, MatchedNode] | None:
        if not self.popup_rules:
            return None

        # 全局白名单排除：命中核心业务特征（如分享弹窗、签到页）时绝不触发弹窗清理
        if self.global_excludes and match_rules_in_xml(xml_text, self.global_excludes):
            return None

        fg_pkg = extract_foreground_package(xml_text)
        for popup_rule in self.popup_rules:
            if popup_rule.allowed_packages and fg_pkg not in popup_rule.allowed_packages:
                continue
            if popup_rule.exclude_if_present and match_rules_in_xml(
                xml_text, popup_rule.exclude_if_present
            ):
                continue
            hit = match_rule_in_xml(xml_text, popup_rule.selector)
            if hit is not None:
                return popup_rule, hit
        return None

    def intercept(
        self,
        run_dir: Path,
        *,
        stage: str,
        xml_text: str | None = None,
        max_rounds: int | None = None,
    ) -> list[dict[str, Any]]:
        """执行弹窗检测与清理，返回本次清理事件列表。"""
        if not self.popup_rules:
            return []

        remaining_budget = max(0, self.config.max_popup_dismiss - self.total_dismissed)
        limit = remaining_budget if max_rounds is None else min(remaining_budget, max_rounds)
        if limit <= 0:
            return []

        cleared: list[dict[str, Any]] = []
        current_xml = xml_text
        for _ in range(limit):
            if current_xml is None:
                current_xml = self.device.dump_hierarchy(compressed=False)
            found = self._find_matching_popup(current_xml)
            if found is None:
                break

            popup_rule, hit = found
            self.total_dismissed += 1
            shot_path = run_dir / f"popup_{self.total_dismissed:02d}_{popup_rule.selector.name}.png"
            saved_shot = str(shot_path) if self.device.save_screenshot(shot_path) else ""

            logger.info(
                "弹窗拦截命中: stage={} category={} rule={} matched_by={} center={} screenshot={}",
                stage,
                popup_rule.category,
                popup_rule.selector.name,
                hit.matched_by,
                list(hit.center),
                saved_shot or "(none)",
            )
            self.device.tap_node(hit)
            wait_sec = popup_rule.selector.wait_after_sec or 0.8
            if wait_sec > 0:
                self.sleep(wait_sec)

            event = {
                "seq": self.total_dismissed,
                "stage": stage,
                "category": popup_rule.category,
                "rule": popup_rule.selector.name,
                "node": hit.to_dict(),
                "screenshot": saved_shot,
            }
            cleared.append(event)
            self.events.append(event)
            current_xml = None  # 下一轮重新抓取 XML 确认是否还有叠加弹窗

        return cleared

    def dump_unknown_blocker(self, *, stage: str, step_name: str) -> dict[str, Any]:
        """遇到未识别的阻塞弹窗时自动 dump 完整 XML 与截屏至 workspace/ui_dumps/。"""
        try:
            res = dump_current_ui(
                self.device,
                tag=f"unknown_blocker_{stage}_{step_name}",
                dumps_dir=self.config.dumps_dir,
            )
            logger.warning(
                "检测到未识别阻塞页面/弹窗，已自动导出 XML 与截屏，可直接参考追加 rules.json: {}",
                res["out_dir"],
            )
            return res
        except Exception as exc:
            logger.warning("自动 dump 未知阻塞弹窗失败: {}", exc)
            return {}


class UIWorkflowRunner:
    """领克 App 安卓控件树容错任务状态机。"""

    def __init__(
        self,
        device: DeviceController,
        config: UIAutoConfig,
        rules_doc: dict[str, Any],
        *,
        poll_interval: float = 0.8,
        sleep_fn: Any = time.sleep,
        notify_fn: Any = send_notifications,
    ) -> None:
        self.device = device
        self.config = config
        self.rules_doc = rules_doc
        self.poll_interval = poll_interval
        self.sleep = sleep_fn
        self.notify_fn = notify_fn
        self.popup_interceptor = PopupInterceptor(
            device, config, rules_doc, sleep_fn=sleep_fn
        )
        self._active_run_dir: Path | None = None

    def _archive_failure(self, run_dir: Path, stage: str) -> None:
        try:
            xml_text = self.device.dump_hierarchy(compressed=False)
            (run_dir / f"error_{stage}_hierarchy.xml").write_text(xml_text, encoding="utf-8")
        except Exception as exc:
            logger.debug("归档失败 XML 时出错: {}", exc)
        try:
            self.device.save_screenshot(run_dir / f"error_{stage}_screen.png")
        except Exception as exc:
            logger.debug("归档失败截屏时出错: {}", exc)

    def _wait_for_any_rule_with_xml(
        self, rules: list[SelectorRule], timeout: float
    ) -> tuple[SelectorRule | None, MatchedNode | None, str]:
        active = [r for r in rules if not r.is_empty()]
        if not active:
            return None, None, ""

        deadline = time.monotonic() + max(0.0, timeout)
        while True:
            xml_text = self.device.dump_hierarchy(compressed=False)
            for rule in active:
                hits = match_rules_in_xml(xml_text, [rule])
                if hits:
                    return rule, hits[0], xml_text
            if time.monotonic() >= deadline:
                return None, None, xml_text
            if self.poll_interval > 0:
                self.sleep(self.poll_interval)

    def _wait_for_any_rule(
        self, rules: list[SelectorRule], timeout: float
    ) -> tuple[SelectorRule | None, MatchedNode | None]:
        rule, hit, _ = self._wait_for_any_rule_with_xml(rules, timeout)
        return rule, hit

    def _dismiss_popups(self, stage: str = "general", xml_text: str | None = None) -> int:
        run_dir = self._active_run_dir or self.config.runs_dir
        events = self.popup_interceptor.intercept(run_dir, stage=stage, xml_text=xml_text)
        return len(events)

    def _wait_for_package(self, expected_package: str, timeout: float) -> bool:
        deadline = time.monotonic() + max(0.0, timeout)
        while True:
            xml_text = self.device.dump_hierarchy(compressed=False)
            cur_pkg = extract_foreground_package(xml_text) or str(
                self.device.app_current().get("package") or ""
            )
            if cur_pkg == expected_package:
                return True
            if time.monotonic() >= deadline:
                return False
            if self.poll_interval > 0:
                self.sleep(self.poll_interval)

    def _extract_mine_metrics_from_xml(
        self,
        xml_text: str,
        *,
        screen_size: tuple[int, int] | None = None,
    ) -> dict[str, str]:
        """从给定 XML 控件树只读提取可见屏幕内的 Co客积分与能量体数值（过滤 ViewPager 离屏缓存页）。"""

        def _is_on_screen(node: MatchedNode) -> bool:
            if not screen_size:
                return True
            sw, _ = screen_size
            if sw <= 0:
                return True
            x1, _, x2, _ = node.bounds
            if x2 <= x1:
                return True
            cx, _ = node.center
            return 0 <= cx < sw

        metrics: dict[str, str] = {}
        points_hits = find_matching_nodes_in_xml(
            xml_text, SelectorRule(name="points", resource_id="com.lynkco.customer:id/points_score")
        )
        energy_hits = find_matching_nodes_in_xml(
            xml_text,
            SelectorRule(name="energy", resource_id="com.lynkco.customer:id/energy_body_value"),
        )
        points_hit = next((h for h in points_hits if _is_on_screen(h) and h.text), None)
        energy_hit = next((h for h in energy_hits if _is_on_screen(h) and h.text), None)
        if points_hit and points_hit.text:
            metrics["co_points"] = points_hit.text.strip().replace(",", "")
        if energy_hit and energy_hit.text:
            metrics["energy"] = energy_hit.text.strip().replace(",", "")
        return metrics

    def _read_mine_metrics(self) -> dict[str, str]:
        """在当前页面只读提取 Co客积分与能量体数值（未匹配时返回空 dict）。"""
        xml_text = self.device.dump_hierarchy(compressed=False)
        return self._extract_mine_metrics_from_xml(xml_text)

    def _refresh_settlement_metrics(
        self,
        *,
        baseline: dict[str, str] | None = None,
        expect_reward: bool = True,
        initial_settle_sec: float = 3.0,
        refresh_wait_sec: float = 2.5,
        retry_interval_sec: float = 2.5,
        max_refresh_attempts: int = 3,
    ) -> dict[str, str]:
        """
        结算阶段返回「我的」页并执行下拉刷新，等待领克 App 延迟到账的 Co客积分与能量体更新后读取最终数值。
        仅作非致命结算采集：任意异常均记录日志并回退基线，不影响已完成的签到与分享结果。
        """
        base = dict(baseline or {})
        pages_map = self.rules_doc.get("pages") or {}
        steps_map = self.rules_doc.get("steps") or {}
        my_markers = [
            r
            for r in parse_rule_list((pages_map.get("my") or {}).get("markers"), prefix="page_my")
            if not r.is_empty()
        ]
        home_markers = [
            r
            for r in parse_rule_list((pages_map.get("home") or {}).get("markers"), prefix="page_home")
            if not r.is_empty()
        ]
        open_sign_rules = [
            r for r in parse_rule_list(steps_map.get("open_sign"), prefix="open_sign") if not r.is_empty()
        ]
        tab_my_rule = next(
            (r for r in open_sign_rules if "ly_tab_my" in r.resource_id),
            next((r for r in home_markers if "ly_tab_my" in r.resource_id), None),
        )

        # 未配置「我的」页规则的最小自定义场景，直接只读当前页
        if not my_markers and tab_my_rule is None:
            cur = self._read_mine_metrics()
            return {**base, **cur}

        try:
            screen_size: tuple[int, int] | None = self.device.window_size()
        except Exception:
            screen_size = None

        def _is_on_screen(node: MatchedNode) -> bool:
            if not screen_size:
                return True
            sw, _ = screen_size
            if sw <= 0:
                return True
            x1, _, x2, _ = node.bounds
            if x2 <= x1:
                return True
            cx, _ = node.center
            return 0 <= cx < sw

        def _is_on_my_page(xml_str: str) -> bool:
            for marker in my_markers:
                if any(_is_on_screen(h) for h in find_matching_nodes_in_xml(xml_str, marker)):
                    return True
            return bool(self._extract_mine_metrics_from_xml(xml_str, screen_size=screen_size))

        xml_text = self.device.dump_hierarchy(compressed=False)
        on_my_page = False

        # 主 Tab 栏可见时优先显式点击「我的」Tab，避免 ViewPager 离屏缓存导致在探索页误判已在「我的」页
        for back_attempt in range(4):
            if tab_my_rule is not None:
                tab_hits = find_matching_nodes_in_xml(xml_text, tab_my_rule)
                tab_hit = next((h for h in tab_hits if _is_on_screen(h)), None)
                if tab_hit is not None:
                    self.device.tap_node(tab_hit)
                    self.sleep(1.2)
                    xml_text = self.device.dump_hierarchy(compressed=False)
                    on_my_page = _is_on_my_page(xml_text)
                    break
            if _is_on_my_page(xml_text):
                on_my_page = True
                break
            if any(
                any(_is_on_screen(h) for h in find_matching_nodes_in_xml(xml_text, hm))
                for hm in home_markers
            ):
                # 已在主 Tab 栏但未见「我的」Tab 时，不盲目 press_back 退回桌面
                break
            if back_attempt < 3:
                self._dismiss_popups(stage="settle_metrics", xml_text=xml_text)
                self.device.press_back(reason="结算刷新：退出当前子页返回主 Tab 栏")
                self.sleep(0.8)
                xml_text = self.device.dump_hierarchy(compressed=False)

        if not on_my_page:
            cur = self._extract_mine_metrics_from_xml(xml_text, screen_size=screen_size)
            return {**base, **cur}

        latest = {**base, **self._extract_mine_metrics_from_xml(xml_text, screen_size=screen_size)}
        max_pulls = max(1, max_refresh_attempts) if expect_reward else 1
        if expect_reward and initial_settle_sec > 0:
            self.sleep(initial_settle_sec)

        prev_metrics: dict[str, str] | None = None
        for pull in range(1, max_pulls + 1):
            if pull > 1 and retry_interval_sec > 0:
                self.sleep(retry_interval_sec)
            logger.info("结算刷新：在「我的」页执行第 {}/{} 次下拉刷新", pull, max_pulls)
            self.device.swipe_ratio(
                0.5,
                0.30,
                0.5,
                0.78,
                duration_ms=450,
                reason=f"结算下拉刷新 Co客积分与能量体 ({pull}/{max_pulls})",
            )
            if refresh_wait_sec > 0:
                self.sleep(refresh_wait_sec)
            refreshed_xml = self.device.dump_hierarchy(compressed=False)
            cur = self._extract_mine_metrics_from_xml(refreshed_xml, screen_size=screen_size)
            latest.update(cur)
            logger.info(
                "结算刷新第 {} 次读取：Co客积分={} 能量体={}",
                pull,
                latest.get("co_points", "-"),
                latest.get("energy", "-"),
            )

            if expect_reward:
                base_co = base.get("co_points", "")
                base_en = base.get("energy", "")
                cur_co = latest.get("co_points", "")
                cur_en = latest.get("energy", "")
                co_changed = bool(base_co and cur_co and cur_co != base_co)
                en_changed = bool(base_en and cur_en and cur_en != base_en)
                same_as_prev = prev_metrics is not None and latest == prev_metrics
                all_tracked_changed = (
                    (not base_co or co_changed)
                    and (not base_en or en_changed)
                    and (co_changed or en_changed)
                )
                no_base_stabilized = not base_co and not base_en and bool(cur_co or cur_en)
                if same_as_prev and (all_tracked_changed or no_base_stabilized):
                    logger.info("结算刷新：Co客积分与能量体均已更新并连续两次稳定，提前结束刷新")
                    break
            prev_metrics = dict(latest)

        return latest

    def _execute_step_sequence(
        self,
        step_key: str,
        *,
        allow_back_retry: bool = True,
        dump_on_failure: bool = True,
        _capture_last_xml: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        steps_map = self.rules_doc.get("steps") or {}
        rules = [
            r for r in parse_rule_list(steps_map.get(step_key), prefix=step_key) if not r.is_empty()
        ]
        if not rules:
            raise UIAutoConfigError(
                f"步骤 '{step_key}' 尚未配置真实控件规则，请先用 dump_ui.py 采集并更新 rules.json。"
            )

        executed: list[dict[str, Any]] = []
        for rule in rules:
            # 纯无障碍不可见页面（如微信半屏确认弹窗/聊天页）的受控比例兜底快路径
            if not rule.has_xml_criteria() and rule.has_fallback():
                if rule.required_package:
                    if not self._wait_for_package(rule.required_package, self.config.step_timeout):
                        raise RuntimeError(
                            f"步骤 '{step_key}' 规则 '{rule.name}' 等待前台应用 "
                            f"'{rule.required_package}' 超时，已拒绝执行比例坐标兜底。"
                        )
                if rule.wait_before_sec > 0:
                    self.sleep(rule.wait_before_sec)
                if rule.fallback_action == "ratio_tap" and rule.fallback_ratio is not None:
                    rx, ry = rule.fallback_ratio
                    self.device.tap_ratio(
                        rx, ry, reason=f"step={step_key},rule={rule.name},pkg={rule.required_package}"
                    )
                    executed.append(
                        {
                            "rule": rule.name,
                            "action": "ratio_tap",
                            "required_package": rule.required_package,
                            "ratio": [rx, ry],
                        }
                    )
                elif rule.fallback_action == "back":
                    self.device.press_back(reason=f"step={step_key},rule={rule.name}")
                    executed.append({"rule": rule.name, "action": "back"})
                if rule.wait_after_sec > 0:
                    self.sleep(rule.wait_after_sec)
                continue

            if rule.wait_before_sec > 0:
                self.sleep(rule.wait_before_sec)

            # 步骤前预清理（受白名单保护，不影响签到页/微信分享弹窗）
            self._dismiss_popups(stage=f"pre_{step_key}_{rule.name}")

            first_timeout_dumped = False
            for attempt in range(self.config.max_fallback_retries + 1):
                _, matched_node, matched_xml = self._wait_for_any_rule_with_xml(
                    [rule], timeout=self.config.step_timeout
                )
                if matched_node is not None:
                    if _capture_last_xml is not None:
                        _capture_last_xml.append(matched_xml)
                    self.device.tap_node(matched_node)
                    executed.append(
                        {"rule": rule.name, "action": "tap_node", "node": matched_node.to_dict()}
                    )
                    if rule.wait_after_sec > 0:
                        self.sleep(rule.wait_after_sec)
                    break

                # 超时后优先尝试弹窗清障并立即重查一次，不先消耗 press_back
                cleared_on_timeout = self._dismiss_popups(stage=f"timeout_{step_key}_{rule.name}")
                if cleared_on_timeout > 0:
                    _, retry_node, retry_xml = self._wait_for_any_rule_with_xml(
                        [rule], timeout=self.config.step_timeout
                    )
                    if retry_node is not None:
                        if _capture_last_xml is not None:
                            _capture_last_xml.append(retry_xml)
                        self.device.tap_node(retry_node)
                        executed.append(
                            {
                                "rule": rule.name,
                                "action": "tap_node_after_popup",
                                "node": retry_node.to_dict(),
                            }
                        )
                        if rule.wait_after_sec > 0:
                            self.sleep(rule.wait_after_sec)
                        break

                if rule.fallback_action == "ratio_tap" and rule.fallback_ratio is not None:
                    if rule.required_package and not self._wait_for_package(
                        rule.required_package, 2.0
                    ):
                        raise RuntimeError(
                            f"步骤 '{step_key}' 规则 '{rule.name}' 前台包名不匹配 '{rule.required_package}'"
                        )
                    rx, ry = rule.fallback_ratio
                    self.device.tap_ratio(rx, ry, reason=f"step={step_key},rule={rule.name}")
                    executed.append({"rule": rule.name, "action": "ratio_tap", "ratio": [rx, ry]})
                    if rule.wait_after_sec > 0:
                        self.sleep(rule.wait_after_sec)
                    break
                if rule.fallback_action == "back":
                    self.device.press_back(reason=f"step={step_key},rule={rule.name}")
                    executed.append({"rule": rule.name, "action": "back"})
                    if rule.wait_after_sec > 0:
                        self.sleep(rule.wait_after_sec)
                    break

                if allow_back_retry and attempt < self.config.max_fallback_retries:
                    if not first_timeout_dumped:
                        # 首次超时且未命中已知弹窗时，先保留真实超时页面现场，再触发 press_back
                        self.popup_interceptor.dump_unknown_blocker(
                            stage=f"{step_key}_first_timeout", step_name=rule.name
                        )
                        first_timeout_dumped = True
                    self.device.press_back(
                        reason=f"step={step_key} 未找到节点 {rule.name}，尝试返回恢复 ({attempt + 1})"
                    )
                    if self.poll_interval > 0:
                        self.sleep(max(1.0, self.poll_interval))
                    self._dismiss_popups(stage=f"after_back_{step_key}_{rule.name}")
                    if len(rules) > 1 and rule is not rules[0]:
                        _, prev_hit = self._wait_for_any_rule([rules[0]], timeout=1.0)
                        if prev_hit is not None:
                            self.device.tap_node(prev_hit)
                            if rules[0].wait_after_sec > 0:
                                self.sleep(rules[0].wait_after_sec)
                else:
                    # 最终超时且无已知弹窗规则命中 -> 自动 dump 未知阻塞弹窗现场至 workspace/ui_dumps/
                    if dump_on_failure:
                        self.popup_interceptor.dump_unknown_blocker(
                            stage=step_key, step_name=rule.name
                        )
                    raise RuntimeError(
                        f"步骤 '{step_key}' 等待节点 '{rule.name}' 超时（{self.config.step_timeout}s）"
                    )
        return executed

    def _run_daily_sign(self) -> dict[str, Any]:
        steps_map = self.rules_doc.get("steps") or {}
        pages_map = self.rules_doc.get("pages") or {}
        sign_page_markers = [
            r
            for r in parse_rule_list((pages_map.get("sign") or {}).get("markers"), prefix="page_sign")
            if not r.is_empty()
        ]
        already_rules = [
            r
            for r in parse_rule_list(steps_map.get("already_signed_markers"), prefix="already_signed")
            if not r.is_empty()
        ]
        success_rules = [
            r
            for r in parse_rule_list(steps_map.get("sign_success_markers"), prefix="sign_success")
            if not r.is_empty()
        ]

        open_actions: list[dict[str, Any]] = []
        baseline_metrics: dict[str, str] = {}
        already_on_sign = False
        if sign_page_markers:
            _, on_sign_hit = self._wait_for_any_rule(sign_page_markers, timeout=0.0)
            already_on_sign = on_sign_hit is not None

        if not already_on_sign:
            captured_open_sign_xml: list[str] = []
            open_actions = self._execute_step_sequence(
                "open_sign", _capture_last_xml=captured_open_sign_xml
            )
            for xml_snap in captured_open_sign_xml:
                baseline_metrics.update(self._extract_mine_metrics_from_xml(xml_snap))
            self._dismiss_popups(stage="post_open_sign")

        idempotent_rules = already_rules or success_rules
        do_sign_rules = [
            r for r in parse_rule_list(steps_map.get("do_sign"), prefix="do_sign") if not r.is_empty()
        ]
        if idempotent_rules:
            deadline = time.monotonic() + max(0.0, self.config.step_timeout)
            sign_btn_hit: MatchedNode | None = None
            guide_dismissed = 0
            while True:
                xml_text = self.device.dump_hierarchy(compressed=False)
                if guide_dismissed < 2:
                    guide_hit = match_rule_in_xml(xml_text, _SIGN_GUIDE_DISMISS_RULE)
                    if guide_hit is not None:
                        logger.info(
                            "检测到签到页新手引导遮罩（{}），点击关闭后继续签到检查",
                            guide_hit.text or guide_hit.rule_name,
                        )
                        self.device.tap_node(guide_hit)
                        guide_dismissed += 1
                        if self.poll_interval > 0:
                            self.sleep(max(0.8, self.poll_interval))
                        continue
                already_hits = match_rules_in_xml(xml_text, idempotent_rules)
                if already_hits:
                    return {
                        "status": "already_signed",
                        "detail": f"今日已签到（跳过，命中标记: {already_hits[0].rule_name}）",
                        "actions": open_actions,
                        "metrics_before": baseline_metrics,
                    }
                if do_sign_rules:
                    do_hits = match_rules_in_xml(xml_text, [do_sign_rules[0]])
                    if do_hits:
                        if self.poll_interval > 0:
                            self.sleep(max(1.2, self.poll_interval))
                            recheck_xml = self.device.dump_hierarchy(compressed=False)
                            recheck_already = match_rules_in_xml(recheck_xml, idempotent_rules)
                            if recheck_already:
                                return {
                                    "status": "already_signed",
                                    "detail": f"今日已签到（跳过，命中标记: {recheck_already[0].rule_name}）",
                                    "actions": open_actions,
                                    "metrics_before": baseline_metrics,
                                }
                            recheck_do = match_rules_in_xml(recheck_xml, [do_sign_rules[0]])
                            if recheck_do:
                                sign_btn_hit = recheck_do[0]
                                break
                        else:
                            sign_btn_hit = do_hits[0]
                            break
                if time.monotonic() >= deadline:
                    break
                if self.poll_interval > 0:
                    self.sleep(self.poll_interval)

            if sign_btn_hit is not None:
                rule0 = do_sign_rules[0]
                self.device.tap_node(sign_btn_hit)
                sign_actions: list[dict[str, Any]] = [
                    {"rule": rule0.name, "action": "tap_node", "node": sign_btn_hit.to_dict()}
                ]
                if rule0.wait_after_sec > 0:
                    self.sleep(rule0.wait_after_sec)
            else:
                sign_actions = self._execute_step_sequence("do_sign")
        else:
            sign_actions = self._execute_step_sequence("do_sign")

        verified_by = ""
        if success_rules:
            _, hit_ok = self._wait_for_any_rule(success_rules, timeout=self.config.step_timeout)
            if hit_ok is None:
                raise RuntimeError("已点击签到但未检测到签到成功特征节点")
            verified_by = hit_ok.rule_name

        return {
            "status": "signed",
            "detail": f"签到完成（校验节点: {verified_by or '未配置校验标记'}）",
            "actions": open_actions + sign_actions,
            "metrics_before": baseline_metrics,
        }

    def _return_to_explore_feed(
        self,
        explore_tab_rule: SelectorRule | None,
        post_card_rule: SelectorRule,
        attempt: int,
    ) -> None:
        xml_text = self.device.dump_hierarchy(compressed=False)
        if match_rule_in_xml(xml_text, post_card_rule) is not None:
            return

        for _ in range(2):
            if (
                explore_tab_rule is not None
                and match_rule_in_xml(xml_text, explore_tab_rule) is not None
            ):
                break
            self.device.press_back(
                reason=f"退出不可分享帖子页，返回探索页尝试下一张卡片 ({attempt})"
            )
            if self.poll_interval > 0:
                self.sleep(max(1.0, self.poll_interval))
            self._dismiss_popups(stage=f"return_explore_{attempt}")
            xml_text = self.device.dump_hierarchy(compressed=False)
            if match_rule_in_xml(xml_text, post_card_rule) is not None:
                return

        cur_pkg = extract_foreground_package(xml_text)
        if self.config.app_package and cur_pkg and cur_pkg != self.config.app_package:
            self.device.app_start(self.config.app_package)
            if self.poll_interval > 0:
                self.sleep(min(2.0, self.poll_interval * 2))
            xml_text = self.device.dump_hierarchy(compressed=False)

        if explore_tab_rule is not None and match_rule_in_xml(xml_text, post_card_rule) is None:
            tab_hit = match_rule_in_xml(xml_text, explore_tab_rule)
            if tab_hit is not None:
                self.device.tap_node(tab_hit)
                if explore_tab_rule.wait_after_sec > 0:
                    self.sleep(explore_tab_rule.wait_after_sec)

    def _scroll_and_tap_next_post_card(
        self,
        post_card_rule: SelectorRule,
        tried_fingerprints: set[str],
        attempt: int,
    ) -> dict[str, Any]:
        try:
            _, screen_h = self.device.window_size()
        except Exception:
            screen_h = 0

        pool: list[MatchedNode] = []
        last_xml = ""
        for _ in range(2):
            self.device.swipe_ratio(
                0.5,
                0.78,
                0.5,
                0.24,
                duration_ms=350,
                reason=f"下滑探索流切换下一张帖子卡片 ({attempt})",
            )
            if self.poll_interval > 0:
                self.sleep(max(1.2, self.poll_interval))
            self._dismiss_popups(stage=f"post_scroll_{attempt}")
            last_xml = self.device.dump_hierarchy(compressed=False)
            candidates = find_matching_nodes_in_xml(last_xml, post_card_rule)
            if screen_h > 0:
                safe = [
                    c
                    for c in candidates
                    if int(screen_h * 0.16) <= c.center[1] <= int(screen_h * 0.90)
                    and (c.bounds[3] - c.bounds[1]) >= 80
                ]
                pool = safe or candidates
            else:
                pool = candidates

            for cand in pool:
                fp = _extract_card_fingerprint(
                    last_xml, resource_id=cand.resource_id, bounds=cand.bounds
                )
                if fp not in tried_fingerprints:
                    tried_fingerprints.add(fp)
                    self.device.tap_node(cand)
                    if post_card_rule.wait_after_sec > 0:
                        self.sleep(post_card_rule.wait_after_sec)
                    return {
                        "rule": post_card_rule.name,
                        "action": "tap_next_post_card",
                        "attempt": attempt,
                        "card_fingerprint": fp,
                        "node": cand.to_dict(),
                    }

        if pool:
            cand = pool[-1]
            fp = _extract_card_fingerprint(
                last_xml, resource_id=cand.resource_id, bounds=cand.bounds
            )
            tried_fingerprints.add(fp)
            self.device.tap_node(cand)
            if post_card_rule.wait_after_sec > 0:
                self.sleep(post_card_rule.wait_after_sec)
            return {
                "rule": post_card_rule.name,
                "action": "tap_next_post_card",
                "attempt": attempt,
                "card_fingerprint": fp,
                "node": cand.to_dict(),
            }

        raise RuntimeError("下滑探索流后未找到可点击的候选帖子卡片")

    def _run_post_share(self) -> dict[str, Any]:
        steps_map = self.rules_doc.get("steps") or {}
        pages_map = self.rules_doc.get("pages") or {}
        sign_page_markers = [
            r
            for r in parse_rule_list((pages_map.get("sign") or {}).get("markers"), prefix="page_sign")
            if not r.is_empty()
        ]
        if sign_page_markers:
            _, still_on_sign = self._wait_for_any_rule(sign_page_markers, timeout=0.0)
            if still_on_sign is not None:
                self.device.press_back(reason="离开签到页返回主 Tab 栏以执行分享任务")
                if self.poll_interval > 0:
                    self.sleep(max(1.0, self.poll_interval))

        open_post_rules = [
            r for r in parse_rule_list(steps_map.get("open_post"), prefix="open_post") if not r.is_empty()
        ]
        open_share_rules = [
            r
            for r in parse_rule_list(steps_map.get("open_share"), prefix="open_share")
            if not r.is_empty()
        ]
        if not open_post_rules:
            self._execute_step_sequence("open_post")
        if not open_share_rules:
            self._execute_step_sequence("open_share")

        success_rules = [
            r
            for r in parse_rule_list(steps_map.get("share_success_markers"), prefix="share_success")
            if not r.is_empty()
        ]

        actions: list[dict[str, Any]] = []
        post_card_rule = open_post_rules[-1]
        explore_tab_rule = open_post_rules[0] if len(open_post_rules) > 1 else None
        tried_fingerprints: set[str] = set()
        max_post_attempts = max(1, self.config.max_fallback_retries + 1)

        for card_attempt in range(max_post_attempts):
            if card_attempt == 0:
                captured_open_xml: list[str] = []
                actions.extend(
                    self._execute_step_sequence("open_post", _capture_last_xml=captured_open_xml)
                )
                if actions and isinstance(actions[-1].get("node"), dict) and captured_open_xml:
                    node_info = actions[-1]["node"]
                    raw_bounds = node_info.get("bounds")
                    if isinstance(raw_bounds, list) and len(raw_bounds) == 4:
                        fp = _extract_card_fingerprint(
                            captured_open_xml[-1],
                            resource_id=str(node_info.get("resource_id") or ""),
                            bounds=tuple(int(v) for v in raw_bounds),
                        )
                        tried_fingerprints.add(fp)
            else:
                self._return_to_explore_feed(explore_tab_rule, post_card_rule, card_attempt)
                actions.append(
                    self._scroll_and_tap_next_post_card(
                        post_card_rule, tried_fingerprints, card_attempt
                    )
                )

            try:
                share_open_actions = self._execute_step_sequence(
                    "open_share",
                    allow_back_retry=False,
                    dump_on_failure=False,
                )
                actions.extend(share_open_actions)
                break
            except RuntimeError as exc:
                dump_stage = (
                    "open_share"
                    if card_attempt == max_post_attempts - 1
                    else f"open_share_card_{card_attempt}"
                )
                self.popup_interceptor.dump_unknown_blocker(
                    stage=dump_stage,
                    step_name=open_share_rules[0].name,
                )
                if card_attempt < max_post_attempts - 1:
                    logger.warning(
                        "当前帖子未匹配到分享入口，准备退出并尝试下一张帖子卡片 ({}/{}): {}",
                        card_attempt + 1,
                        max_post_attempts,
                        exc,
                    )
                    continue
                raise

        actions.extend(self._execute_step_sequence("complete_share"))

        if self.config.app_package:
            cur_pkg = self.device.get_foreground_package()
            if cur_pkg != self.config.app_package:
                self.device.app_start(self.config.app_package)
                if self.poll_interval > 0:
                    self.sleep(min(2.0, self.poll_interval * 2))

        verified_by = ""
        if success_rules:
            _, hit_ok = self._wait_for_any_rule(success_rules, timeout=self.config.step_timeout)
            if hit_ok is None:
                raise RuntimeError("已执行分享步骤但未检测到分享完成特征节点")
            verified_by = hit_ok.rule_name

        return {
            "status": "shared",
            "detail": f"分享完成（校验节点: {verified_by or '已完成微信转发与打开'}）",
            "actions": actions,
        }

    def run(self, *, do_share: bool = True, do_notify: bool = True) -> dict[str, Any]:
        run_id = datetime.now().strftime("%Y%m%d_%H%M%S")
        run_dir = self.config.runs_dir / f"run_{run_id}"
        run_dir.mkdir(parents=True, exist_ok=True)
        self._active_run_dir = run_dir

        result: dict[str, Any] = {
            "run_id": run_id,
            "serial": self.config.serial,
            "status": "init",
            "state_history": ["INIT"],
            "unlock": None,
            "locked_after_run": False,
            "popups_dismissed": 0,
            "popup_events": [],
            "sign": None,
            "share": None,
            "metrics_after": {},
            "error": "",
            "run_dir": str(run_dir),
            "notify_result": None,
        }

        current_stage = "INIT"
        unlock_outcome: UnlockOutcome | None = None
        notify_title = "领克App · UI自动化每日任务"
        try:
            # 1. 解锁与锁屏护栏（pin 单次硬限 / swipe / abort）
            current_stage = "UNLOCK_CHECK"
            result["state_history"].append(current_stage)
            unlock_outcome = unlock_device_if_needed(
                self.device, self.config, sleep_fn=self.sleep
            )
            result["unlock"] = {
                "mode": unlock_outcome.mode,
                "attempted": unlock_outcome.attempted,
                "unlocked_by_script": unlock_outcome.unlocked_by_script,
                "detail": unlock_outcome.detail,
            }

            # 2. 校验规则并按真实 XML 前台包名按需启动目标 App
            current_stage = "LAUNCH_APP"
            result["state_history"].append(current_stage)
            if not self.config.app_package:
                raise UIAutoConfigError(
                    "尚未配置目标 App 包名（UI_APP_PACKAGE 或 rules.json 中的 app_package）。"
                    "请先手动打开 App 并运行 `python -m src.ui_auto.dump_ui --tag home` 采集真实节点。"
                )
            cur_pkg = self.device.get_foreground_package()
            if cur_pkg != self.config.app_package:
                self.device.app_start(self.config.app_package)
                if self.poll_interval > 0:
                    self.sleep(min(2.0, self.poll_interval * 2))

            # 3. 清理开屏/广告弹窗
            current_stage = "CLEAR_POPUPS"
            result["state_history"].append(current_stage)
            self._dismiss_popups(stage="clear_popups")

            # 4. 每日签到
            current_stage = "DAILY_SIGN"
            result["state_history"].append(current_stage)
            result["sign"] = self._run_daily_sign()

            # 5. 帖子分享
            if do_share:
                current_stage = "POST_SHARE"
                result["state_history"].append(current_stage)
                result["share"] = self._run_post_share()
            else:
                result["share"] = {"status": "skipped", "detail": "已通过 --no-share 跳过"}

            baseline_metrics = dict((result.get("sign") or {}).get("metrics_before") or {})
            expect_reward = (
                (result.get("sign") or {}).get("status") == "signed"
                or (result.get("share") or {}).get("status") == "shared"
            )
            try:
                result["metrics_after"] = self._refresh_settlement_metrics(
                    baseline=baseline_metrics,
                    expect_reward=expect_reward,
                )
            except Exception as exc:
                logger.warning("结算刷新 Co客积分/能量体异常（不影响主任务结果，保留基线）: {}", exc)
                result["metrics_after"] = baseline_metrics
            result["status"] = "success"
        except DeviceUnlockFailedError as exc:
            result["status"] = "unlock_failed"
            result["error"] = str(exc)
            notify_title = "领克App · 自动解锁失败告警"
            logger.error("{}", exc)
        except DeviceLockedError as exc:
            result["status"] = "aborted_locked"
            result["error"] = str(exc)
            notify_title = "领克App · 设备锁屏中止"
            logger.error("{}", exc)
        except Exception as exc:
            result["status"] = "failed"
            result["error"] = str(exc)
            notify_title = "领克App · UI自动化执行失败"
            logger.error("状态机在阶段 {} 失败: {}", current_stage, exc)
            self._archive_failure(run_dir, current_stage.lower())
        finally:
            result["popups_dismissed"] = self.popup_interceptor.total_dismissed
            result["popup_events"] = list(self.popup_interceptor.events)
            result["state_history"].append("ARCHIVE_AND_NOTIFY")

            if result["status"] == "success":
                self.device.save_screenshot(run_dir / "final_screen.png")
                if should_record_daily_done(result):
                    state_path = self.config.daily_state_file or (
                        self.config.runs_dir.parent / "daily_done.json"
                    )
                    try:
                        record_daily_done(state_path, result)
                        result["daily_done_recorded"] = True
                    except Exception as exc:
                        logger.warning("写入当日防重状态锁失败（不影响任务结果）: {}", exc)
                        result["daily_done_recorded"] = False

            # 若本次由脚本自动解锁，跑完后自动息屏锁屏闭环
            if unlock_outcome is not None and unlock_outcome.unlocked_by_script:
                result["state_history"].append("SLEEP_LOCK")
                result["locked_after_run"] = lock_screen_if_needed(
                    self.device, self.config, unlock_outcome
                )

            if do_notify:
                markdown_body = build_ui_markdown_report(result)
                icon = env_value("LYNKCO_BARK_ICON") or None
                try:
                    result["notify_result"] = self.notify_fn(
                        title=notify_title,
                        markdown_body=markdown_body,
                        icon=icon,
                    )
                except Exception as exc:
                    logger.warning("通知推送异常（不影响任务存档）: {}", exc)
                    result["notify_result"] = {"skipped": True, "error": str(exc)}
            else:
                result["notify_result"] = {"skipped": True}

            (run_dir / "result.json").write_text(
                json.dumps(result, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            self._active_run_dir = None

        return result
