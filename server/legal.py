# -*- coding: utf-8 -*-
"""合规声明版本号与结构化四项条款定义。"""
from __future__ import annotations

import copy
from typing import Any

LEGAL_VERSION = "2026-12-17-v1"

LEGAL_SECTIONS: list[dict[str, Any]] = [
    {
        "id": "risk_warning",
        "title": "一、风险提示（单设备互斥登录预警）",
        "level": "danger",
        "required": True,
        "summary": "领克官方存在单设备互斥登录机制，托管端与官方 App 会相互顶下线。",
        "items": [
            "领克官方账号接口采用单设备互斥登录策略：在本站通过滑块短信或迁移凭据完成托管后，手机端领克官方 App 可能会被顶下线；反之在手机官方 App 重新登录也会使本站已保存登录态立即失效。",
            "若您日常高频使用官方 App 遥控车辆，强烈建议改用本地 Android Shizuku 控屏版，避免被顶号影响日常用车。",
            "本服务依赖第三方非公开业务接口，可能随时因官方策略调整、风控拦截或版本变更而中断或失效。",
        ],
    },
    {
        "id": "disclaimer",
        "title": "二、免责声明",
        "level": "warning",
        "required": True,
        "summary": "本项目仅作个人技术学习与研究用途，与官方无任何关联且不作可用性担保。",
        "items": [
            "本项目与领克汽车及浙江吉利控股集团无任何隶属、授权或官方合作关系。",
            "因使用本服务产生的账号风控、积分变化、登录态失效、网络超时或通知延迟等后果由用户自行承担，维护者不对服务连续性或结果作任何明示或默示保证。",
            "严禁将本服务用于商业收费、恶意批量注册、高频撞库或任何违反法律法规及平台规则的行为。",
        ],
    },
    {
        "id": "privacy_and_crypto",
        "title": "三、用户协议与隐私加密承诺",
        "level": "info",
        "required": True,
        "summary": "不存储完整明文手机号，全量高敏字段采用 AES-256-GCM 强加密并支持一键物理销毁。",
        "items": [
            "不存储完整明文手机号：数据库仅保存经 HKDF 派生密钥计算的不可逆 HMAC 盲索引（用于登录检索）及脱敏展示标签（如 138****5678）。",
            "字段级强加密：全部高敏凭据（token、refreshToken、deviceId、通知密钥与 Webhook）均使用绑定表名/记录 ID/列名的 AES-256-GCM（独立随机 Nonce + AAD）加密存储；站内管理密码使用 scrypt 单向加盐哈希。",
            "管理员后台仅展示脱敏运行统计与健康状态，绝不展示或回传任何用户的完整手机号、Token 或推送密钥明文。",
            "一键物理销毁：您可随时在个人面板通过二次密码验证导出自有迁移凭据或执行一键物理销毁，服务端将在同一原子事务中先覆写清空密文及密码哈希，再彻底删除账号记录与全部运行日志。",
            "当合规声明版本更新时，既有后台每日定时任务仍照常执行不中断，仅在您下次访问操作面板时提示重新确认新版条款。",
        ],
    },
    {
        "id": "open_source",
        "title": "四、开源声明",
        "level": "info",
        "required": True,
        "summary": "服务端代码完全开源，支持 Docker 一键私有化部署且无第三方统计追踪。",
        "items": [
            "本服务端基于开源代码构建，支持在个人服务器或 NAS 上通过 Docker 容器一键独立自部署。",
            "所有加密运算与每日任务调度均在实例本地完成，不向任何第三方广告或统计分析平台传输数据。",
        ],
    },
]


def get_legal_document() -> dict[str, Any]:
    """返回合规版本号与深拷贝的四项声明条款。"""
    return {
        "version": LEGAL_VERSION,
        "sections": copy.deepcopy(LEGAL_SECTIONS),
    }
