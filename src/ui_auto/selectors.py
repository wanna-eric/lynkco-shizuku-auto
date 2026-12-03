# -*- coding: utf-8 -*-
"""
纯 XML 控件树定位引擎与 Dry-run 高亮标注工具：
- 基于 `lxml.etree` 解析 Android UIAutomator 原生 XML 控件树；
- 匹配优先级：`resource_id` > `description` (`content-desc`) > `text` > `text_regex` > `xpath`；
- 仅在规则显式允许时暴露受控兜底字段（`fallback_action`: `back` / `ratio_tap`）；
- Dry-run 模式下使用 `Pillow` 在截屏副本上绘制红框标注，零真实点击。
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re
from typing import Any, Iterable

from lxml import etree

_BOUNDS_RE = re.compile(r"^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$")


def parse_bounds(bounds_str: str) -> tuple[int, int, int, int] | None:
    """解析 Android bounds 字符串 `"[x1,y1][x2,y2]"`。"""
    if not bounds_str:
        return None
    match = _BOUNDS_RE.match(bounds_str.strip())
    if not match:
        return None
    x1, y1, x2, y2 = (int(match.group(i)) for i in range(1, 5))
    return (x1, y1, x2, y2)


def bounds_center(bounds: tuple[int, int, int, int]) -> tuple[int, int]:
    """计算矩形区域中心点坐标。"""
    x1, y1, x2, y2 = bounds
    return ((x1 + x2) // 2, (y1 + y2) // 2)


@dataclass(frozen=True)
class SelectorRule:
    name: str
    resource_id: str = ""
    description: str = ""
    text: str = ""
    text_regex: str = ""
    xpath: str = ""
    clickable_only: bool = False
    index: int = 0
    required_package: str = ""
    wait_before_sec: float = 0.0
    wait_after_sec: float = 0.0
    fallback_action: str = ""
    fallback_ratio: tuple[float, float] | None = None

    @classmethod
    def from_dict(cls, raw: dict[str, Any], default_name: str = "unnamed") -> "SelectorRule":
        ratio_raw = raw.get("fallback_ratio")
        ratio: tuple[float, float] | None = None
        if isinstance(ratio_raw, (list, tuple)) and len(ratio_raw) == 2:
            rx, ry = float(ratio_raw[0]), float(ratio_raw[1])
            if 0.0 <= rx <= 1.0 and 0.0 <= ry <= 1.0:
                ratio = (rx, ry)

        return cls(
            name=str(raw.get("name") or default_name).strip(),
            resource_id=str(raw.get("resource_id") or "").strip(),
            description=str(raw.get("description") or "").strip(),
            text=str(raw.get("text") or "").strip(),
            text_regex=str(raw.get("text_regex") or "").strip(),
            xpath=str(raw.get("xpath") or "").strip(),
            clickable_only=bool(raw.get("clickable_only", False)),
            index=int(raw.get("index", 0) or 0),
            required_package=str(raw.get("required_package") or "").strip(),
            wait_before_sec=max(0.0, float(raw.get("wait_before_sec", 0.0) or 0.0)),
            wait_after_sec=max(0.0, float(raw.get("wait_after_sec", 0.0) or 0.0)),
            fallback_action=str(raw.get("fallback_action") or "").strip().lower(),
            fallback_ratio=ratio,
        )

    def has_xml_criteria(self) -> bool:
        return bool(
            self.resource_id or self.description or self.text or self.text_regex or self.xpath
        )

    def has_fallback(self) -> bool:
        if self.fallback_action == "back":
            return True
        if self.fallback_action == "ratio_tap" and self.fallback_ratio is not None:
            return True
        return False

    def is_empty(self) -> bool:
        return not self.has_xml_criteria() and not self.has_fallback()


@dataclass(frozen=True)
class MatchedNode:
    rule_name: str
    matched_by: str
    resource_id: str
    text: str
    content_desc: str
    class_name: str
    package: str
    clickable: bool
    bounds: tuple[int, int, int, int]
    center: tuple[int, int]

    def to_dict(self) -> dict[str, Any]:
        return {
            "rule_name": self.rule_name,
            "matched_by": self.matched_by,
            "resource_id": self.resource_id,
            "text": self.text,
            "content_desc": self.content_desc,
            "class_name": self.class_name,
            "package": self.package,
            "clickable": self.clickable,
            "bounds": list(self.bounds),
            "center": list(self.center),
        }


def parse_hierarchy_xml(xml_text: str) -> etree._Element | None:
    """安全解析 UIAutomator XML 文本，非法或空文本返回 None。"""
    if not isinstance(xml_text, str) or not xml_text.strip():
        return None
    try:
        parser = etree.XMLParser(recover=False, resolve_entities=False, no_network=True)
        return etree.fromstring(xml_text.encode("utf-8"), parser=parser)
    except (etree.XMLSyntaxError, ValueError):
        return None


def extract_foreground_package(xml_text: str) -> str:
    """
    从 UIAutomator XML 控件树提取真实前台应用包名（忽略 com.android.systemui），
    规避 Android 17 上 adbutils.app_current() 可能返回滞后包名的问题。
    """
    root = parse_hierarchy_xml(xml_text)
    if root is None:
        return ""
    counts: dict[str, int] = {}
    for node in root.iter("node"):
        pkg = node.attrib.get("package", "").strip()
        if not pkg or pkg == "com.android.systemui":
            continue
        counts[pkg] = counts.get(pkg, 0) + 1
    if not counts:
        return ""
    return max(counts.items(), key=lambda item: item[1])[0]


def _element_to_matched_node(
    elem: etree._Element, rule_name: str, matched_by: str
) -> MatchedNode | None:
    bounds = parse_bounds(elem.attrib.get("bounds", ""))
    if bounds is None:
        return None
    return MatchedNode(
        rule_name=rule_name,
        matched_by=matched_by,
        resource_id=elem.attrib.get("resource-id", ""),
        text=elem.attrib.get("text", ""),
        content_desc=elem.attrib.get("content-desc", ""),
        class_name=elem.attrib.get("class", ""),
        package=elem.attrib.get("package", ""),
        clickable=elem.attrib.get("clickable", "false").lower() == "true",
        bounds=bounds,
        center=bounds_center(bounds),
    )


def _filter_matched_nodes(
    elements: list[etree._Element], rule: SelectorRule, matched_by: str
) -> list[MatchedNode]:
    nodes: list[MatchedNode] = []
    for elem in elements:
        if rule.clickable_only and elem.attrib.get("clickable", "false").lower() != "true":
            continue
        node = _element_to_matched_node(elem, rule.name, matched_by)
        if node is not None:
            nodes.append(node)
    return nodes


def find_matching_nodes_in_tree(root: etree._Element, rule: SelectorRule) -> list[MatchedNode]:
    """在已解析的 XML 树中按严格优先级匹配单条规则，返回首个命中维度下的全部匹配节点。"""
    if not rule.has_xml_criteria():
        return []

    all_nodes = list(root.iter("node"))

    if rule.resource_id:
        hits = [n for n in all_nodes if n.attrib.get("resource-id", "") == rule.resource_id]
        matched = _filter_matched_nodes(hits, rule, "resource_id")
        if matched:
            return matched

    if rule.description:
        hits = [n for n in all_nodes if n.attrib.get("content-desc", "") == rule.description]
        matched = _filter_matched_nodes(hits, rule, "description")
        if matched:
            return matched

    if rule.text:
        hits = [n for n in all_nodes if n.attrib.get("text", "") == rule.text]
        matched = _filter_matched_nodes(hits, rule, "text")
        if matched:
            return matched

    if rule.text_regex:
        compiled = re.compile(rule.text_regex)
        hits = [
            n
            for n in all_nodes
            if compiled.search(n.attrib.get("text", ""))
            or compiled.search(n.attrib.get("content-desc", ""))
        ]
        matched = _filter_matched_nodes(hits, rule, "text_regex")
        if matched:
            return matched

    if rule.xpath:
        try:
            raw_hits = root.xpath(rule.xpath)
        except etree.XPathError:
            raw_hits = []
        elem_hits = [item for item in raw_hits if isinstance(item, etree._Element)]
        matched = _filter_matched_nodes(elem_hits, rule, "xpath")
        if matched:
            return matched

    return []


def find_matching_nodes_in_xml(xml_text: str, rule: SelectorRule) -> list[MatchedNode]:
    """按严格优先级在 XML 控件树文本中匹配规则，返回首个命中维度下的全部匹配节点。"""
    root = parse_hierarchy_xml(xml_text)
    if root is None:
        return []
    return find_matching_nodes_in_tree(root, rule)


def match_rule_in_tree(root: etree._Element, rule: SelectorRule) -> MatchedNode | None:
    """在已解析的 XML 树中按严格优先级匹配单条规则。"""
    matched = find_matching_nodes_in_tree(root, rule)
    if not matched:
        return None
    idx = rule.index if 0 <= rule.index < len(matched) else 0
    return matched[idx]


def match_rule_in_xml(xml_text: str, rule: SelectorRule) -> MatchedNode | None:
    """按严格优先级在 XML 控件树文本中匹配单条规则。"""
    root = parse_hierarchy_xml(xml_text)
    if root is None:
        return None
    return match_rule_in_tree(root, rule)


def match_rules_in_xml(xml_text: str, rules: Iterable[SelectorRule]) -> list[MatchedNode]:
    """批量匹配多条规则，返回所有命中节点（自动跳过占位空规则）。"""
    root = parse_hierarchy_xml(xml_text)
    if root is None:
        return []
    matched: list[MatchedNode] = []
    for rule in rules:
        if rule.is_empty():
            continue
        hit = match_rule_in_tree(root, rule)
        if hit is not None:
            matched.append(hit)
    return matched


def parse_rule_list(raw_items: Any, prefix: str = "rule") -> list[SelectorRule]:
    """将 JSON 中的规则列表转换为 SelectorRule 对象列表（自动过滤非 dict 项）。"""
    if not isinstance(raw_items, list):
        return []
    result: list[SelectorRule] = []
    for idx, item in enumerate(raw_items):
        if isinstance(item, dict):
            result.append(SelectorRule.from_dict(item, default_name=f"{prefix}_{idx}"))
    return result


@dataclass(frozen=True)
class PopupRule:
    """带包名白名单与页面排除护栏的弹窗关闭规则。"""

    selector: SelectorRule
    category: str = "generic"
    enabled: bool = True
    allowed_packages: tuple[str, ...] = ()
    exclude_if_present: tuple[SelectorRule, ...] = ()

    @classmethod
    def from_dict(cls, raw: dict[str, Any], default_name: str = "popup") -> "PopupRule":
        sel = SelectorRule.from_dict(raw, default_name=default_name)
        pkgs_raw = raw.get("allowed_packages")
        allowed: list[str] = []
        if isinstance(pkgs_raw, (list, tuple)):
            allowed = [str(p).strip() for p in pkgs_raw if str(p).strip()]
        excl_raw = raw.get("exclude_if_present")
        excludes = tuple(parse_rule_list(excl_raw, prefix=f"{sel.name}_excl"))
        return cls(
            selector=sel,
            category=str(raw.get("category") or "generic").strip(),
            enabled=bool(raw.get("enabled", True)),
            allowed_packages=tuple(allowed),
            exclude_if_present=excludes,
        )

    def is_active(self) -> bool:
        return self.enabled and not self.selector.is_empty()


def parse_popup_rules(rules_doc: dict[str, Any]) -> list[PopupRule]:
    """合并解析 `popup_dismiss_rules` 与向后兼容的 `popups` 列表。"""
    items: list[PopupRule] = []
    for field_name, prefix in (("popup_dismiss_rules", "popup_dismiss"), ("popups", "popup")):
        raw_list = rules_doc.get(field_name)
        if not isinstance(raw_list, list):
            continue
        for idx, item in enumerate(raw_list):
            if isinstance(item, dict):
                rule = PopupRule.from_dict(item, default_name=f"{prefix}_{idx}")
                if rule.is_active():
                    items.append(rule)
    return items


def collect_all_rules(rules_doc: dict[str, Any]) -> list[SelectorRule]:
    """汇总 rules.json 中所有非空规则（popups / popup_dismiss_rules / pages / steps），供 Dry-run 全量扫描。"""
    collected: list[SelectorRule] = []
    collected.extend(rule.selector for rule in parse_popup_rules(rules_doc))

    pages = rules_doc.get("pages") or {}
    if isinstance(pages, dict):
        for page_name, page_def in pages.items():
            if isinstance(page_def, dict):
                collected.extend(
                    parse_rule_list(page_def.get("markers"), prefix=f"page_{page_name}")
                )

    steps = rules_doc.get("steps") or {}
    if isinstance(steps, dict):
        for step_name, step_rules in steps.items():
            collected.extend(parse_rule_list(step_rules, prefix=f"step_{step_name}"))

    return [r for r in collected if not r.is_empty()]


def extract_nodes_summary(xml_text: str) -> list[dict[str, Any]]:
    """
    从完整 XML 控件树中提取所有可交互或带关键标识（resource-id / text / content-desc）的节点，
    供 `dump_ui.py` 输出易读的 `nodes_summary.json`。
    """
    root = parse_hierarchy_xml(xml_text)
    if root is None:
        return []

    summary: list[dict[str, Any]] = []
    for idx, node in enumerate(root.iter("node")):
        res_id = node.attrib.get("resource-id", "").strip()
        text = node.attrib.get("text", "").strip()
        desc = node.attrib.get("content-desc", "").strip()
        clickable = node.attrib.get("clickable", "false").lower() == "true"
        if not (clickable or res_id or text or desc):
            continue
        bounds = parse_bounds(node.attrib.get("bounds", ""))
        if bounds is None:
            continue
        summary.append(
            {
                "index": idx,
                "resource_id": res_id,
                "text": text,
                "content_desc": desc,
                "class_name": node.attrib.get("class", ""),
                "package": node.attrib.get("package", ""),
                "clickable": clickable,
                "enabled": node.attrib.get("enabled", "true").lower() == "true",
                "bounds": list(bounds),
                "center": list(bounds_center(bounds)),
            }
        )
    return summary


def render_dry_run_preview(
    image: Any,
    matched_nodes: Iterable[MatchedNode],
    output_path: Path | str,
) -> Path:
    """在截屏副本上绘制命中节点的红框与标签，保存为 PNG 预览图（仅 Dry-run 延迟导入 Pillow）。"""
    try:
        from PIL import ImageDraw
    except ImportError as exc:
        raise RuntimeError(
            "Dry-run 预览图绘制需要安装 Pillow（PC 端 `pip install pillow`，Termux 端 `pkg install python-pillow`）。"
        ) from exc

    target = Path(output_path)
    target.parent.mkdir(parents=True, exist_ok=True)

    annotated = image.convert("RGB").copy()
    draw = ImageDraw.Draw(annotated)
    for node in matched_nodes:
        x1, y1, x2, y2 = node.bounds
        draw.rectangle([x1, y1, x2, y2], outline=(220, 38, 38), width=4)
        label = f"{node.rule_name} ({node.matched_by})"
        text_y = max(0, y1 - 18)
        draw.text((x1 + 4, text_y), label, fill=(220, 38, 38))

    annotated.save(target, format="PNG")
    return target
